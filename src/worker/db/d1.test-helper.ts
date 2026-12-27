import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const migrations = readdirSync("drizzle").filter(file => file.endsWith(".sql")).sort()
  .map(file => readFileSync(`drizzle/${file}`, "utf8"));

// Exercise the Worker routes against the same schema as a fresh local database.
export function createTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  // Keep the public registration statement on the test's controllable clock.
  sqlite.function("unixepoch", precision => {
    if (precision !== "subsec") throw new Error("Expected subsecond clock");
    return Date.now() / 1000;
  });
  for (const migration of migrations) sqlite.exec(migration);
  // SQLite's changes() repeats the last write count after a SELECT. The delta
  // gives each statement in a batch its own count, including reads and RETURNING.
  const total = sqlite.prepare("SELECT total_changes() AS n");
  const changeCount = () => Number(total.get()?.n);

  function prepare(sql: string) {
    function bind(...args: SQLInputValue[]) {
      const execute = () => {
        const before = changeCount();
        const results = sqlite.prepare(sql).all(...args);
        return { success: true, results, meta: { changes: changeCount() - before } };
      };
      return {
        bind,
        execute,
        async run() { return execute(); },
        async all() { return execute(); },
        async first(column?: string) {
          const row = sqlite.prepare(sql).get(...args);
          return row && column ? row[column] : row ?? null;
        },
        async raw({ columnNames = false } = {}) {
          const statement = sqlite.prepare(sql);
          statement.setReturnArrays(true);
          const rows = statement.all(...args);
          return columnNames ? [statement.columns().map(column => column.name), ...rows] : rows;
        },
      };
    }
    return bind();
  }

  const d1 = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      // Execute in order without yielding while the SQLite transaction is open.
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { sqlite, d1 };
}
