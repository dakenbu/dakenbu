import { spawnSync } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config, databaseConfig } from "./worker-config.ts";

const [, , target, ...args] = process.argv;
if (target !== "--local" && target !== "--remote") throw new Error("Expected --local or --remote");
const db = databaseConfig(target === "--local" ? "development" : "production");

// Wrangler reads JSONC directly. Pass just the D1 settings and resolve migrations relative to this file.
mkdirSync(".wrangler", { recursive: true });
const configPath = `.wrangler/d1-${process.pid}.json`;
const settings = { name: config.name, d1_databases: [{ ...db, migrations_dir: `../${db.migrations_dir}` }] };
writeFileSync(configPath, JSON.stringify(settings), { flag: "wx", mode: 0o600 });
try {
  const wrangler = fileURLToPath(new URL("./bin/wrangler.js", import.meta.resolve("wrangler/package.json")));
  const persist = target === "--local" ? ["--persist-to", ".wrangler/state"] : [];
  const result = spawnSync(process.execPath, [
    wrangler, "d1", "migrations", "apply", db.binding, target, "--config", configPath, ...persist, ...args,
  ], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  unlinkSync(configPath);
}
