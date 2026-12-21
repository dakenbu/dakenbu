import { createRequire } from "node:module";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

// Exercise the actual SQLite statements with a small adapter for DO cursors.
export function sqliteFixture() {
  const database = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...args: unknown[]) {
      const rows = database.prepare(query).all(...args);
      return { toArray: () => rows, one: () => {
        if (rows.length !== 1) throw new Error("expected a single row");
        return rows[0];
      } };
    },
  } as unknown as SqlStorage;
  return { database, sql };
}
