import { DurableObject } from "cloudflare:workers";
import { TEMP_LIFETIME } from "../../shared/room-live";
import type { AppBindings } from "../lib/env";
import { TEMP_LEASE_TTL } from "./protocol";

const WINDOW = 10 * 60_000;
const LIMIT = 100;
const PER_NETWORK = 20;
const RESERVATION = 30_000;

// active=2 reserves a slot until creation is confirmed, 1 is an open room,
// 0 counts only against the network window. Existing leases remain valid.
// Only opaque leases and a short-lived, keyed network bucket. This object
// never receives an invite ID, a host credential, a name or a result.
export class TemporaryQuota extends DurableObject<AppBindings> {
  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS leases (
      id TEXT PRIMARY KEY, bucket TEXT, created INTEGER NOT NULL, active INTEGER NOT NULL, valid_until INTEGER
    )`);
    if (!sql.exec("PRAGMA table_info(leases)").toArray().some(row => row.name === "valid_until")) {
      sql.exec("ALTER TABLE leases ADD COLUMN valid_until INTEGER");
      sql.exec(`UPDATE leases SET valid_until = CASE WHEN active=2 THEN created+?
        ELSE min(created+?, ?) END WHERE active<>0`, RESERVATION, TEMP_LIFETIME, Date.now() + TEMP_LEASE_TTL);
      this.schedule();
    }
  }

  private prune(now: number) {
    const { sql } = this.ctx.storage;
    sql.exec("UPDATE leases SET active=0, valid_until=NULL WHERE valid_until <= ?", now);
    sql.exec("DELETE FROM leases WHERE created <= ? OR (active=0 AND created <= ?)", now - TEMP_LIFETIME, now - WINDOW);
    sql.exec("UPDATE leases SET bucket=NULL WHERE bucket IS NOT NULL AND created <= ?", now - WINDOW);
  }

  private schedule() {
    const { storage } = this.ctx;
    const { next } = storage.sql.exec<{ next: number | null }>(
      `SELECT min(CASE WHEN bucket IS NULL THEN valid_until WHEN active=0 THEN created+?
        ELSE min(created+?, valid_until) END) AS next FROM leases`, WINDOW, WINDOW).one();
    if (next !== null) this.ctx.waitUntil(storage.setAlarm(next));
  }

  alarm() {
    this.prune(Date.now());
    this.schedule();
  }

  async fetch(request: Request) {
    const { id, bucket, confirm, renew } = await request.json<{ id: string; bucket?: string; confirm?: boolean; renew?: boolean }>();
    const { sql } = this.ctx.storage;
    const now = Date.now();
    this.prune(now);
    if (confirm || renew) {
      // No await between pruning and activation. Never resurrect an expired
      // or released reservation, even if a late confirmation is retried.
      const rows = sql.exec<{ valid_until: number }>(`UPDATE leases SET active=1,
        valid_until=CASE WHEN active=2 OR ? THEN min(created+?, ?) ELSE valid_until END
        WHERE id=? AND (active=1 OR (active=2 AND ?)) RETURNING valid_until`,
        renew ? 1 : 0, TEMP_LIFETIME, now + TEMP_LEASE_TTL, id, confirm ? 1 : 0).toArray();
      if (!rows.length) return Response.json({ ok: false }, { status: 409 });
      this.schedule();
      return Response.json({ ok: true, validUntil: rows[0].valid_until });
    }
    if (!bucket) {
      sql.exec("UPDATE leases SET active=0, valid_until=NULL WHERE id=?", id);
      this.prune(now);
      return Response.json({ ok: true });
    }
    const recent = sql.exec<{ count: number; oldest: number }>(
      "SELECT count(*) AS count, min(created) AS oldest FROM leases WHERE bucket=?", bucket).one();
    if (recent.count >= PER_NETWORK) {
      const seconds = Math.ceil((recent.oldest + WINDOW - now) / 1000);
      return Response.json({ error: `作成回数の上限に達しました。${seconds}秒後にもう一度お試しください。` },
        { status: 429, headers: { "Retry-After": String(seconds) } });
    }
    if (sql.exec<{ count: number }>("SELECT count(*) AS count FROM leases WHERE active<>0").one().count >= LIMIT) {
      return Response.json({ error: "一時ルームが混み合っています。しばらくしてからお試しください。" }, { status: 429 });
    }
    sql.exec("INSERT INTO leases (id, bucket, created, active, valid_until) VALUES (?, ?, ?, 2, ?)", id, bucket, now, now + RESERVATION);
    this.schedule();
    return Response.json({ ok: true, expiresAt: now + TEMP_LIFETIME });
  }
}
