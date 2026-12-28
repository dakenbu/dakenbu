// Run the built module with Workers' runtime imports and real static-asset
// routing. Never copy production database IDs, domain names or secrets.
import { Miniflare } from "miniflare";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
export { migrateTestDatabase } from "../src/worker/db/migrate.test-helper.ts";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";

const build = ".cloudflare/output/v1/workers/default";
export const assets = resolve(build, "assets");
export const config = JSON.parse(readFileSync(`${build}/worker.config.json`, "utf8"));
export const name = "dakenbu-local";
export const sessionSecret = randomBytes(32).toString("hex");

export function assertLiveHeaders(headers, op) {
  assert.equal(headers.get("cache-control"), "no-store", op);
  assert.equal(headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'", op);
  assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin", op);
  assert.equal(headers.get("x-content-type-options"), "nosniff", op);
  assert.equal(headers.get("x-frame-options"), "DENY", op);
}

// Check what crossed the Worker boundary, including responses that
// came directly from a Durable Object. Keep only the response headers.
export function liveHeaderChecks() {
  const seen = [];
  return {
    watch(page) {
      page.on("response", response => {
        const match = new URL(response.url()).pathname.match(/^\/api\/(?:live\/[^/]+|r\/[^/]+\/live)\/(ticket|status|history|scores|start|close|leave|pack|remove|confirm|practice|decline)$/);
        if (match && response.ok()) seen.push([match[1], response.headers()]);
      });
    },
    verify(...additional) {
      const operations = new Set(seen.map(([op]) => op));
      for (const op of ["close", "history", "scores", "ticket", "start", ...additional]) assert.ok(operations.has(op), op);
      for (const [op, headers] of seen) assertLiveHeaders(new Headers(headers), op);
      console.log("Verified no-store and common headers on", [...operations].sort().join(", "));
    },
  };
}

export function localWorker() {
  return new Miniflare({
    host: "127.0.0.1", port: 0, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: config.compatibilityDate, exports: config.exports,
      manifest: {
        mainModule: "index.js", modulesRoot: resolve(build, "bundle"),
        modules: { "index.js": { type: "esm", contents: readFileSync(`${build}/bundle/index.js`, "utf8") } },
      },
      env: {
        DB: { type: "d1", id: "local-test" }, ASSETS: { type: "assets" },
        LIVE_PHRASE_REVEAL: { type: "text", value: config.env.LIVE_PHRASE_REVEAL?.value === "1" ? "1" : "" },
        APP_URL: { type: "text", value: "http://127.0.0.1" }, SESSION_SECRET: { type: "text", value: sessionSecret },
      },
      assets: { ...config.assets, hasUserWorker: true, directory: assets },
    } }],
  });
}
