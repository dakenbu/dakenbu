import { afterEach, expect, it, vi } from "vitest";
import { extraDatabase, config } from "./worker-config.ts";
import { loadSiteConfig } from "./site-config.ts";

const valid = { binding: "EXTRA_DB", database_name: "separate-test" };
const id = "0000000a-0000-4000-a000-000000000001";
afterEach(() => vi.unstubAllEnvs());

it("loads the optional organizer review link with its fixed panel selection", () => {
  const url = "https://typing.example.org/sample-review?panel=applications";
  vi.stubEnv("ORGANIZER_REVIEW_URL", "  " + url + "  ");
  expect(loadSiteConfig("test").organizerReviewUrl).toBe(url);
  const path = "https://typing.example.org/大会\u3000審査\u3000";
  vi.stubEnv("ORGANIZER_REVIEW_URL", "  " + path + "  ");
  expect(loadSiteConfig("test").organizerReviewUrl).toBe(path);
  vi.stubEnv("ORGANIZER_REVIEW_URL", "\u3000" + url);
  expect(loadSiteConfig("test").organizerReviewUrl).toBe("\u3000" + url);
  vi.stubEnv("ORGANIZER_REVIEW_URL", "");
  expect(loadSiteConfig("test").organizerReviewUrl).toBe("");
});

it.each([["", false, false], ["invalid", false, false], ["server", true, false], ["1", true, true]])(
  "gates the temporary-room creation UI behind a supported server (%s)", (phase, accept, offer) => {
    vi.stubEnv("LIVE_PHRASE_REVEAL", phase);
    const site = loadSiteConfig("test");
    expect([site.acceptPhraseReveal, site.offerPhraseReveal]).toEqual([accept, offer]);
  });

it("selects a separate optional D1 binding without requiring a remote ID in a local build", () => {
  vi.stubEnv("EXTRA_DB_ID", "");
  expect(extraDatabase("development", valid)).toEqual({ ...valid, database_id: undefined });
  expect(extraDatabase("production", valid)).toBeUndefined();
  vi.stubEnv("D1_DATABASE_ID", id);
  expect(extraDatabase("production", valid)).toBeUndefined();
  vi.stubEnv("EXTRA_DB_ID", id.slice(0, -1) + "2");
  expect(extraDatabase("production", valid).database_id).toBe(id.slice(0, -1) + "2");
});

it("refuses invalid, zero and aliased database identifiers", () => {
  vi.stubEnv("D1_DATABASE_ID", id);
  for (const bad of ["invalid", "00000000-0000-0000-0000-000000000000", id, id.toUpperCase()]) {
    vi.stubEnv("EXTRA_DB_ID", bad);
    expect(() => extraDatabase("production", valid)).toThrow("distinct database ID");
  }
  vi.stubEnv("EXTRA_DB_ID", id);
  for (const host of ["", "invalid", "00000000-0000-0000-0000-000000000000"]) {
    vi.stubEnv("D1_DATABASE_ID", host);
    expect(() => extraDatabase("production", valid)).toThrow("distinct database ID");
  }
  for (const spec of [{ binding: "DB" }, { binding: "ASSETS" }, { binding: "extra_db" },
    { database_name: config.d1_databases[0].database_name }, { database_name: "../extra" }]) {
    expect(() => extraDatabase("development", { ...valid, ...spec })).toThrow("Invalid additional D1 binding");
  }
});
