import { DurableObject } from "cloudflare:workers";
import { ROOM_ALPHABET, ROOM_CODE_LENGTH } from "../../shared/temporary-entry";
import type { AppBindings } from "../lib/env";
import type { DirectoryCommand } from "./protocol";

const COOL_OFF = 60 * 60_000;
const WINDOW = 60_000;
const BYTE_LIMIT = 256 - 256 % ROOM_ALPHABET.length;

// One directory, separate from both quota leases and playing rooms. Neither
// passphrases nor player credentials are ever written to its storage.
export class TemporaryDirectory extends DurableObject<AppBindings> {
  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS numbers (
      code TEXT PRIMARY KEY, room TEXT, assignment TEXT UNIQUE, deadline INTEGER NOT NULL
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS by_deadline ON numbers(deadline)");
    sql.exec(`CREATE TABLE IF NOT EXISTS attempts (
      scope TEXT PRIMARY KEY, window INTEGER NOT NULL, count INTEGER NOT NULL, retry INTEGER NOT NULL
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS by_window ON attempts(window)");
  }

  private prune(now: number) {
    const { sql } = this.ctx.storage;
    // A missed early release can only extend the quarantine, never shorten it.
    sql.exec("UPDATE numbers SET room=NULL, assignment=NULL, deadline=deadline+? WHERE room IS NOT NULL AND deadline<=?",
      COOL_OFF, now);
    sql.exec("DELETE FROM numbers WHERE deadline<=?", now);
    sql.exec("DELETE FROM attempts WHERE window<=?", now - WINDOW);
  }

  private schedule() {
    const { storage } = this.ctx;
    const { next } = storage.sql.exec<{ next: number | null }>(
      "SELECT min(d) AS next FROM (SELECT min(deadline) d FROM numbers UNION ALL SELECT min(window)+? FROM attempts)",
      WINDOW).one();
    if (next !== null) this.ctx.waitUntil(storage.setAlarm(next));
  }

  alarm() {
    this.prune(Date.now());
    this.schedule();
  }

  async fetch(request: Request) {
    const cmd = await request.json<DirectoryCommand>();
    const now = Date.now();
    this.prune(now);
    const response = this.handle(cmd, now);
    this.schedule();
    return response;
  }

  private handle(cmd: DirectoryCommand, now: number) {
    const { sql } = this.ctx.storage;
    if (cmd.op === "assign") {
      if (cmd.expiresAt <= now) return new Response(null, { status: 409 });
      // The primary key, not the random draw, guarantees uniqueness. Try
      // independent candidates even if another room is still being created.
      const bytes = new Uint8Array(ROOM_CODE_LENGTH);
      for (let n = 0; n < 32; n++) {
        // Reject the partial final group, giving every printed character
        // the same chance. Rejected draws and collisions share the bound.
        crypto.getRandomValues(bytes);
        if (bytes.some(b => b >= BYTE_LIMIT)) continue;
        const code = Array.from(bytes, b => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join("");
        const inserted = sql.exec(`INSERT INTO numbers VALUES (?, ?, ?, ?)
          ON CONFLICT(code) DO NOTHING RETURNING code`, code, cmd.id, cmd.assignment, cmd.expiresAt).toArray();
        if (inserted.length) return Response.json({ code });
      }
      return new Response(null, { status: 503 });
    }
    if (cmd.op === "release") {
      sql.exec("UPDATE numbers SET room=NULL, assignment=NULL, deadline=? WHERE assignment=?", now + COOL_OFF, cmd.assignment);
      return Response.json({ ok: true });
    }
    if (cmd.op === "accepted") {
      // A delayed success cannot erase failures in a later window.
      sql.exec("UPDATE attempts SET count=max(0,count-1) WHERE scope IN (?,?) AND window=?",
        cmd.bucket, cmd.device, cmd.window);
      return Response.json({ ok: true });
    }

    // Charge in-flight attempts too. A classroom can use the same network
    // concurrently. Back off per device and per (network, target), never
    // lock all the rooms on a campus or all the networks entering one room.
    const window = now - now % WINDOW;
    const scopes = [[cmd.device, 5], [cmd.bucket, 32]] as const;
    const prior = scopes.map(([key, threshold]) => {
      const row = sql.exec<{ count: number; retry: number }>("SELECT count,retry FROM attempts WHERE scope=?", key).toArray()[0];
      return { key, threshold, count: row?.count ?? 0, retry: row?.retry ?? 0 };
    });
    const retry = Math.min(window + WINDOW, Math.max(...prior.map(p => p.count >= p.threshold ? p.retry : 0)));
    if (retry > now) {
      const seconds = Math.ceil((retry - now) / 1000);
      return Response.json({ error: `${seconds}秒後にもう一度お試しください。` },
        { status: 429, headers: { "Retry-After": String(seconds) } });
    }
    for (const { key, count, threshold } of prior) {
      const delay = count + 1 < threshold ? 0 : 1000 * 2 ** Math.min(4, count + 1 - threshold);
      sql.exec("INSERT OR REPLACE INTO attempts VALUES (?, ?, ?, ?)", key, window, count + 1, now + delay);
    }
    const match = cmd.code && sql.exec("SELECT room AS id,assignment FROM numbers WHERE code=? AND room IS NOT NULL",
      cmd.code).toArray()[0];
    return Response.json({ window, ...match });
  }
}
