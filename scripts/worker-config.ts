import { readFileSync } from "node:fs";
import { parse, type ParseError } from "jsonc-parser";
import { loadEnv } from "vite";

const errors: ParseError[] = [];
export const config = parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), errors, {
  allowTrailingComma: true,
});
if (errors.length) throw new Error("Invalid wrangler.jsonc");

// Miniflare also uses the D1 ID to choose the local SQLite file.
export function databaseConfig(mode = "production") {
  const [db] = config.d1_databases;
  const id = loadEnv(mode, process.cwd(), "D1_DATABASE_ID").D1_DATABASE_ID?.trim();
  return { ...db, database_id: id || db.database_id };
}
