import { DurableObject } from "cloudflare:workers";
import { TEMP_LIFETIME } from "../../shared/room-live";
import type { AppBindings } from "../lib/env";
import { TEMP_LEASE_TTL, type TournamentQuotaCommand } from "./protocol";

const WINDOW = 10 * 60_000;
const LIMIT = 100;
const PER_NETWORK = 20;
const MISSING_RECEIPTS_PER_NETWORK = 100;
const RESERVATION = 30_000;

// active=2 reserves a slot until creation is confirmed, 1 is an open room,
// 0 never occupies a slot. Only a completed creation leaves an ended
// receipt past the network window, until the original recovery deadline.
// Only opaque leases and a short-lived, keyed network bucket. This object
// never receives an invite ID, a host credential, a name or a result.
export class TemporaryQuota extends DurableObject<AppBindings> {
  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS leases (
      id TEXT PRIMARY KEY, bucket TEXT, created INTEGER NOT NULL, active INTEGER NOT NULL, valid_until INTEGER,
      ended INTEGER NOT NULL DEFAULT 0, ceiling INTEGER
    )`);
    const columns = sql.exec("PRAGMA table_info(leases)").toArray().map(row => row.name);
    if (!columns.includes("ceiling")) sql.exec("ALTER TABLE leases ADD COLUMN ceiling INTEGER");
    if (!columns.includes("ended")) sql.exec("ALTER TABLE leases ADD COLUMN ended INTEGER NOT NULL DEFAULT 0");
    if (!columns.includes("valid_until")) {
      sql.exec("ALTER TABLE leases ADD COLUMN valid_until INTEGER");
      sql.exec(`UPDATE leases SET valid_until = CASE WHEN active=2 THEN created+?
        ELSE min(created+?, ?) END WHERE active<>0`, RESERVATION, TEMP_LIFETIME, Date.now() + TEMP_LEASE_TTL);
      this.schedule();
    }
  }

  private prune(now: number) {
    const { sql } = this.ctx.storage;
    sql.exec("UPDATE leases SET ended=(active=1 AND ceiling IS NULL), active=0, valid_until=NULL WHERE valid_until <= ?", now);
    sql.exec(`DELETE FROM leases WHERE coalesce(ceiling, created+?) <= ?
      OR (active=0 AND ended=0 AND created <= ?)`, TEMP_LIFETIME, now, now - WINDOW);
    sql.exec("UPDATE leases SET bucket=NULL WHERE bucket IS NOT NULL AND created <= ?", now - WINDOW);
  }

  private schedule() {
    const { storage } = this.ctx;
    const { next } = storage.sql.exec<{ next: number | null }>(
      `SELECT min(CASE WHEN bucket IS NULL THEN coalesce(valid_until, ceiling, created+?)
        WHEN active=0 THEN created+? ELSE min(created+?, valid_until) END) AS next FROM leases`,
      TEMP_LIFETIME, WINDOW, WINDOW).one();
    if (next !== null) this.ctx.waitUntil(storage.setAlarm(next));
  }

  alarm() {
    this.prune(Date.now());
    this.schedule();
  }

  private tournament(id: string, action: TournamentQuotaCommand, now: number) {
    const { sql } = this.ctx.storage;
    // The ceiling uses this object's clock. An ordinary room has a NULL
    // ceiling and keeps the exact lifetime and recovery rules it had before.
    const where = " WHERE id=? AND ceiling IS NOT NULL";
    switch (action.tournament) {
      case "confirm":
        sql.exec("UPDATE leases SET active=1,valid_until=min(ceiling,?)" + where + " AND active=2",
          now + TEMP_LEASE_TTL, id);
        break;
      case "renew":
        sql.exec("UPDATE leases SET valid_until=min(ceiling,?)" + where + " AND active=1",
          now + TEMP_LEASE_TTL, id);
        break;
      case "cap": {
        // D1 reports a duration, never an absolute timestamp on this clock.
        // Transport lag may over-reserve briefly. It cannot steal playing
        // time, nor extend the room's own D1 deadline.
        const upper = now + Math.min(TEMP_LIFETIME, Math.max(0, action.remainingMs));
        sql.exec("UPDATE leases SET ceiling=min(ceiling,?),valid_until=min(valid_until,?)" + where + " AND active=1",
          upper, upper, id);
        break;
      }
      case "release":
        // If cancellation overtook a timed-out reserve, fence its opaque key
        // for the network window without touching any ordinary-room lease.
        if (action.pendingReservation) {
          sql.exec("INSERT OR IGNORE INTO leases(id,created,active,ceiling) VALUES(?,?,0,?)", id, now, now + WINDOW);
        }
        sql.exec("UPDATE leases SET active=0,ended=0,valid_until=NULL" + where + " AND active<>0", id);
        break;
    }
    this.prune(now);
    const row = sql.exec<{ active: number; valid_until: number }>(
      "SELECT active,valid_until FROM leases" + where, id).toArray()[0];
    this.schedule();
    return Response.json({ state: row?.active === 1 ? "held" : row?.active === 2 ? "reserved" : "expired",
      remainingMs: row?.active ? row.valid_until - now : 0 });
  }

  async fetch(request: Request) {
    const command = await request.json<{ id: string } & (TournamentQuotaCommand | {
      tournament?: never; bucket?: string; confirm?: boolean; renew?: boolean; resolve?: boolean; cancel?: boolean;
    })>();
    const { id } = command;
    const { sql } = this.ctx.storage;
    const now = Date.now();
    this.prune(now);
    if (command.tournament && command.tournament !== "reserve") return this.tournament(id, command, now);
    const { bucket } = command;
    const { confirm, renew, resolve, cancel } = command.tournament ? {} : command;
    if (confirm || renew) {
      // No await between pruning and activation. Never resurrect an expired
      // or released reservation, even if a late confirmation is retried.
      const rows = sql.exec<{ valid_until: number }>(`UPDATE leases SET active=1,
        valid_until=CASE WHEN active=2 OR ? THEN min(created+?, ?) ELSE valid_until END
        WHERE id=? AND ceiling IS NULL AND (active=1 OR (active=2 AND ?)) RETURNING valid_until`,
        renew ? 1 : 0, TEMP_LIFETIME, now + TEMP_LEASE_TTL, id, confirm ? 1 : 0).toArray();
      if (!rows.length) return Response.json({ ok: false }, { status: 409 });
      this.schedule();
      return Response.json({ ok: true, validUntil: rows[0].valid_until });
    }
    if (!bucket) {
      // An abandoned creation returns its slot too, but it did not open
      // a room. Duplicate cancellation cannot erase an earlier closure.
      sql.exec("UPDATE leases SET ended=(active=1 AND ?), active=0, valid_until=NULL WHERE id=? AND ceiling IS NULL AND active<>0",
        cancel ? 0 : 1, id);
      this.prune(now);
      return Response.json({ ok: true });
    }
    const existing = sql.exec<{ created: number; active: number; ended: number }>(
      "SELECT created,active,ended FROM leases WHERE id=?", id).toArray()[0];
    if (existing) {
      if (command.tournament) return this.tournament(id, command, now);
      if (!resolve) return Response.json({ error: "作成結果を確認してください。", code: "recover" }, { status: 409 });
      if (existing.active === 2) return Response.json({ pending: true }, { status: 202 });
      if (existing.ended) return Response.json({ ended: true });
      return Response.json(existing.active ? { expiresAt: existing.created + TEMP_LIFETIME } : { absent: true });
    }
    // A lost request might never have reached us. Bound the number of
    // such cancellation records separately from actual room creation.
    // Checking an existing receipt above is always allowed.
    const counter = resolve ? "absent:" + bucket : bucket;
    const recent = sql.exec<{ count: number; oldest: number }>(
      "SELECT count(*) AS count, min(created) AS oldest FROM leases WHERE bucket=?", counter).one();
    if (recent.count >= (resolve ? MISSING_RECEIPTS_PER_NETWORK : PER_NETWORK)) {
      const seconds = Math.ceil((recent.oldest + WINDOW - now) / 1000);
      const reason = resolve ? "作成結果の確認が混み合っています。" : "作成回数の上限に達しました。";
      return Response.json({ error: `${reason}${seconds}秒後にもう一度お試しください。` },
        { status: 429, headers: { "Retry-After": String(seconds) } });
    }
    if (resolve) {
      // A status request can overtake the original POST. Fence it off before
      // telling the tab it is safe to start a different creation.
      sql.exec("INSERT INTO leases (id, bucket, created, active) VALUES (?, ?, ?, 0)", id, counter, now);
      this.schedule();
      return Response.json({ absent: true });
    }
    if (sql.exec<{ count: number }>("SELECT count(*) AS count FROM leases WHERE active<>0").one().count >= LIMIT) {
      return Response.json({ error: "一時ルームが混み合っています。しばらくしてからお試しください。" }, { status: 429 });
    }
    sql.exec("INSERT INTO leases (id, bucket, created, active, valid_until, ceiling) VALUES (?, ?, ?, 2, ?, ?)",
      id, bucket, now, now + RESERVATION, command.tournament ? now + RESERVATION + TEMP_LIFETIME : null);
    if (command.tournament) return this.tournament(id, command, now);
    this.schedule();
    return Response.json({ ok: true, expiresAt: now + TEMP_LIFETIME });
  }
}
