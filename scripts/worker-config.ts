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

// Optional deployments can add an independent D1 database without
// committing any resource identifiers or changing the host's migrations.
export function extraDatabase(mode: string, spec: { binding: string; database_name: string }) {
  const host = databaseConfig(mode);
  const { binding, database_name } = spec;
  if (!/^[A-Z][A-Z0-9_]*_DB$/.test(binding) || !/^[a-z0-9-]+$/.test(database_name) ||
      binding === host.binding || database_name === host.database_name) throw new Error("Invalid additional D1 binding");
  const key = binding + "_ID";
  const id = loadEnv(mode, process.cwd(), key)[key]?.trim() || undefined;
  // Never ask a release build to resolve or create an optional database by
  // name. Local development can still open the two isolated SQLite files.
  if (!id && mode !== "development") return undefined;
  const valid = (value?: string) => !!value && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) &&
    /[1-9a-f]/i.test(value);
  if (id && (!valid(id) || (mode !== "development" && !valid(host.database_id)) ||
      id.toLowerCase() === host.database_id?.toLowerCase())) {
    throw new Error("Use a distinct database ID for " + binding);
  }
  return { binding, database_name, database_id: id };
}
