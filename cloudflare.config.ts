import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, triggers } from "cf/config";
import { parse, type ParseError } from "jsonc-parser";

// Wrangler remains the source of truth for migrations, type generation and deployment.
const errors: ParseError[] = [];
const config = parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8"), errors, { allowTrailingComma: true });
if (errors.length) throw new Error("Invalid wrangler.jsonc");

const overrides = new URL("./src/worker/private/worker.json", import.meta.url);
const local = existsSync(overrides) ? JSON.parse(readFileSync(overrides, "utf8")) : {};
const assets = { ...config.assets, ...local.assets };
const runWorkerFirst =
  Array.isArray(config.assets?.run_worker_first) && Array.isArray(local.assets?.run_worker_first)
    ? [...new Set([...config.assets.run_worker_first, ...local.assets.run_worker_first])]
    : assets.run_worker_first;
const [db] = config.d1_databases;

export default defineConfig({
  worker: {
    name: config.name,
    entrypoint: local.main ?? config.main,
    compatibilityDate: config.compatibility_date,
    observability: config.observability,
    domains: config.routes.map(({ pattern }: { pattern: string }) => pattern),
    triggers: config.triggers.crons.map((schedule: string) => triggers.scheduled({ schedule })),
    assets: {
      notFoundHandling: assets.not_found_handling,
      runWorkerFirst,
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: db.database_id, name: db.database_name }),
      EMAIL: bindings.sendEmail(),
      APP_URL: bindings.text(config.vars.APP_URL),
    },
  },
});
