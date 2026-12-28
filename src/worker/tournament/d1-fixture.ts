import { migrateTestDatabase } from "../db/migrate.test-helper";
import { Miniflare } from "miniflare";
import { NOW } from "./sql";

export const origin = 1_800_000_000_123;

export async function approvedOrganizer(db: D1Database, userId: string) {
  await db.prepare(`INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
    VALUES(?1,?2,'approved',?3,?3)`).bind(userId, crypto.randomUUID(), origin).run();
}

export async function isolatedD1() {
  const mf = new Miniflare({
    host: "127.0.0.1", port: 0, enableDevRegistry: false, telemetry: { enabled: false }, logRequests: false,
    workers: [{ config: {
      name: "records-check", compatibilityDate: "2026-06-01",
      manifest: { mainModule: "index.js", modulesRoot: process.cwd(), modules: {
        "index.js": { type: "esm", contents: "export default { fetch(){return new Response('ok')} }" },
      } },
      env: { DB: { type: "d1", id: "tournament-test" } },
    } }],
  });
  try {
    const real = await mf.getD1Database("DB") as unknown as D1Database;
    await migrateTestDatabase(real);
    // Only replace the clock expression. SQL selection, transitions, uniqueness,
    // FK enforcement, and batch commit/rollback still run in local D1.
    await real.prepare("CREATE TABLE test_clock (at INTEGER NOT NULL)").run();
    await real.prepare("INSERT INTO test_clock VALUES(?1)").bind(origin).run();
    const db = {
      prepare: (sql: string) => real.prepare(sql.replaceAll(NOW, "(SELECT at FROM test_clock)")),
      batch: (statements: D1PreparedStatement[]) => real.batch(statements),
    } as D1Database;
    // Advance D1 between the write(s) and the final read, in the same
    // transaction. Drop the clock statement from the caller's result set.
    const tickBeforeRead = {
      prepare: db.prepare,
      batch: async (statements: D1PreparedStatement[]) => {
        const result = await real.batch([
          ...statements.slice(0, -1), real.prepare("UPDATE test_clock SET at=at+1"), statements.at(-1)!,
        ]);
        result.splice(-2, 1);
        return result;
      },
    } as D1Database;
    const clock = (at: number) => real.prepare("UPDATE test_clock SET at=?1").bind(at).run();
    const reset = async () => {
      const tables = ["tournaments", "tournament_erasures", "tournament_recovery_outbox", "room_live_logins", "users"];
      await db.batch([
        ...tables.map(name => db.prepare("DELETE FROM " + name)),
        db.prepare("UPDATE tournament_recovery_cursor SET seq=0"),
        db.prepare("UPDATE test_clock SET at=?1").bind(origin),
      ]);
    };
    return { db, real, tickBeforeRead, reset, clock, dispose: () => mf.dispose() };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
