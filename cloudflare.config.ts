import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports as workerExports, triggers } from "cf/config";
import { customDomains, loadSiteConfig } from "./scripts/site-config.ts";
import { config, databaseConfig, extraDatabase } from "./scripts/worker-config.ts";

const overrides = new URL("./src/worker/private/worker.json", import.meta.url);
const local = existsSync(overrides) ? JSON.parse(readFileSync(overrides, "utf8")) : {};
const assets = { ...config.assets, ...local.assets };
const runWorkerFirst =
  Array.isArray(config.assets?.run_worker_first) && Array.isArray(local.assets?.run_worker_first)
    ? [...new Set([...config.assets.run_worker_first, ...local.assets.run_worker_first])]
    : assets.run_worker_first;
const crons = [...new Set<string>([...config.triggers.crons, ...(local.triggers?.crons ?? [])])];

export default defineConfig(({ mode }) => {
  const { appUrl, emailFrom, organizerReviewUrl, acceptPhraseReveal } = loadSiteConfig(mode);
  const db = databaseConfig(mode);
  const extra = local.database ? extraDatabase(mode ?? "production", local.database) : undefined;
  return {
    worker: {
      name: config.name,
      entrypoint: local.main ?? config.main,
      exports: {
        RoomLive: workerExports.durableObject({ storage: "sqlite" }),
        TemporaryLive: workerExports.durableObject({ storage: "sqlite" }),
        TemporaryQuota: workerExports.durableObject({ storage: "sqlite" }),
        TemporaryDirectory: workerExports.durableObject({ storage: "sqlite" }),
        TournamentLive: workerExports.durableObject({ storage: "sqlite" }),
        TournamentLedger: workerExports.durableObject({ storage: "sqlite" }),
        Karuta: workerExports.durableObject({ storage: "sqlite" }),
      },
      compatibilityDate: config.compatibility_date,
      observability: { ...config.observability, ...local.observability },
      domains: customDomains(appUrl),
      triggers: crons.map(schedule => triggers.scheduled({ schedule })),
      assets: {
        notFoundHandling: assets.not_found_handling,
        runWorkerFirst,
      },
      env: {
        ASSETS: bindings.assets(),
        // Without an explicit ID, Wrangler's local migrations use the binding
        // name. The Vite plugin otherwise opens a different SQLite database.
        DB: bindings.d1({
          id: db.database_id || (mode === "development" ? db.binding : undefined),
          name: db.database_name,
        }),
        ...(extra && { [extra.binding]: bindings.d1({
          id: extra.database_id || (mode === "development" ? extra.binding : undefined),
          name: extra.database_name,
        }) }),
        EMAIL: bindings.sendEmail(),
        APP_URL: bindings.text(appUrl?.origin ?? (mode === "development" ? "http://localhost:5173" : "")),
        EMAIL_FROM: bindings.text(emailFrom),
        ORGANIZER_REVIEW_URL: bindings.text(organizerReviewUrl),
        LIVE_PHRASE_REVEAL: bindings.text(acceptPhraseReveal ? "1" : ""),
      },
    },
  };
});
