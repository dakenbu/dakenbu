import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHALLENGE_IDS } from "../../shared/challenges";
import worker from "../index";
import type { AppBindings } from "../lib/env";
import { createTestD1 } from "../db/d1.test-helper";
import { clearRateLimits } from "../lib/rate-limit";
import { pruneVisits } from "./traffic";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
const origin = "https://dakenbu.example";
const DAY = 86_400_000;
const midnight = Date.parse("2026-12-14T00:00:00+09:00");

let db: ReturnType<typeof createTestD1>;
beforeEach(() => {
  clearRateLimits();
  db = createTestD1();
  vi.spyOn(Date, "now").mockReturnValue(midnight);
});
afterEach(() => {
  db.sqlite.close();
  vi.restoreAllMocks();
});

const view = { event: "view", device: "mobile", source: "x" };

function send(payload: unknown, headers: Record<string, string> = {}, method = "POST") {
  const request = new Request(origin + "/api/visits", {
    method, body: method === "POST" ? JSON.stringify(payload) : undefined,
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
  });
  return worker.fetch(request, { DB: db.d1, APP_URL: origin } as unknown as AppBindings);
}

async function openPage() {
  const response = await send(view);
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  const data = await response.json() as { id: string };
  expect(Object.keys(data)).toEqual(["id"]);
  expect(data.id).toMatch(/^[0-9a-f-]{36}$/);
  return data.id;
}

function summary() {
  return db.sqlite.prepare("SELECT device,source,stage FROM home_visits").all();
}

it("preserves visits and campaign attribution when adding support for more courses", () => {
  const sql = new DatabaseSync(":memory:");
  try {
    for (const file of ["0000_init", "0003_home_visits", "0008_visit_page", "0009_visit_campaigns"]) {
      sql.exec(readFileSync(`drizzle/${file}.sql`, "utf8"));
    }
    sql.exec(`
      INSERT INTO visit_campaigns VALUES ('abcdefghijklmnop','physics',0,100);
      INSERT INTO home_visits VALUES ('v',1,'mobile','x',2,'physics','abcdefghijklmnop');
    `);
    sql.exec(readFileSync("drizzle/0010_course_pages.sql", "utf8"));
    expect(sql.prepare("SELECT * FROM home_visits").get()).toEqual({
      id: "v", created_at: 1, device: "mobile", source: "x", stage: 2, page: "physics", campaign: "abcdefghijklmnop",
    });
    expect(sql.prepare("SELECT * FROM visit_campaigns").get()).toMatchObject({ page: "physics", expires_at: 100 });
    sql.exec("INSERT INTO visit_campaigns VALUES ('abcdefghijklmnox','new-course',0,100)");
    sql.exec("INSERT INTO home_visits VALUES ('v2',2,'desktop','x',0,'new-course',NULL)");
    expect(() => sql.exec("UPDATE home_visits SET page='../bad'")).toThrow();
  } finally {
    sql.close();
  }
});

describe("anonymous demo measurement", () => {
  // Reuse the same source and clock in two tests. Each must have its full allowance.
  it.each([1, 2])("allows 30 views from one source per minute and rejects the 31st (run %i)", async () => {
    const start = midnight + 30_000;
    vi.mocked(Date.now).mockReturnValue(start);
    for (let i = 0; i < 30; i++) await openPage();
    const blocked = await send(view);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect(summary()).toHaveLength(30);

    async function checkOtherSource(elapsedMs: number, status: 201 | 429, total: number, retryAfter: string | null = null) {
      vi.mocked(Date.now).mockReturnValue(start + elapsedMs);
      const response = await send(view, { "CF-Connecting-IP": "192.0.2.8" });
      expect(response.status).toBe(status);
      expect(response.headers.get("Retry-After")).toBe(retryAfter);
      expect(summary()).toHaveLength(total);
    }

    // Stagger the second source's views so only its first slot reopens at 60 seconds.
    await checkOtherSource(0, 201, 31);
    for (let i = 1; i <= 29; i++) await checkOtherSource(10_000, 201, 31 + i);
    await checkOtherSource(10_000, 429, 60, "50");
    await checkOtherSource(30_000, 429, 60, "30"); // Next clock minute.
    await checkOtherSource(59_999, 429, 60, "1");
    await checkOtherSource(60_000, 201, 61);
    await checkOtherSource(60_001, 429, 61, "10");
    await checkOtherSource(69_999, 429, 61, "1");
    await checkOtherSource(70_000, 201, 62);
  });

  it.each(CHALLENGE_IDS)("records campaigns and completions for %s", async page => {
    const campaign = "abcdefghijklmnop";
    db.sqlite.prepare("INSERT INTO visit_campaigns VALUES (?, ?, ?, ?)").run(campaign, page, midnight, midnight + DAY);
    const res = await send({ ...view, page, campaign });
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    await send({ event: "finish", id });
    expect(db.sqlite.prepare("SELECT page, campaign, stage FROM home_visits").get()).toEqual({ page, campaign, stage: 2 });
  });

  it("attributes only matching, active links, without leaking the registry or bypassing opt-outs", async () => {
    const campaign = "abcdefghijklmnop";
    db.sqlite.prepare("INSERT INTO visit_campaigns VALUES (?, 'quantum', ?, ?)").run(campaign, midnight, midnight + DAY);
    const payload = { ...view, campaign, source: "direct", page: "quantum" };
    for (const header of [{ DNT: "1" }, { "Sec-GPC": "1" }] as Record<string, string>[]) {
      expect((await send(payload, header)).status).toBe(204);
    }
    expect((await send({ ...payload, campaign: "https://other.example" })).status).toBe(400);
    for (const [index, data] of [payload, { ...payload, page: "physics" }, { ...payload, campaign: "a".repeat(16) }, payload].entries()) {
      if (index === 3) vi.mocked(Date.now).mockReturnValue(midnight + DAY);
      const res = await send(data);
      expect(res.status).toBe(201);
      const event = await res.json() as { id: string };
      expect(Object.keys(event)).toEqual(["id"]);
      expect((await send({ event: "finish", id: event.id, campaign })).status).toBe(400);
      await send({ event: "finish", id: event.id });
    }
    expect(db.sqlite.prepare("SELECT campaign FROM home_visits WHERE stage = 2 AND source = 'direct' ORDER BY rowid").all())
      .toEqual([campaign, null, null, null].map(campaign => ({ campaign })));
    await pruneVisits(db.d1, midnight + 31 * DAY + 1);
    expect(summary()).toHaveLength(0);
    expect(db.sqlite.prepare("SELECT code FROM visit_campaigns").all()).toHaveLength(0);
  });

  it("keeps legacy visits on home and binds each visit to its original page", async () => {
    await openPage();
    for (const page of ["quantum", "physics"]) {
      const response = await send({ ...view, page });
      expect(response.status).toBe(201);
      const { id } = await response.json() as { id: string };
      expect((await send({ event: "finish", id, page: "home" })).status).toBe(400);
      await send({ event: "start", id });
    }
    expect((await send({ ...view, page: "/open/often?secret=1" })).status).toBe(400);
    expect(db.sqlite.prepare("SELECT page,stage FROM home_visits ORDER BY rowid").all()).toEqual([
      { page: "home", stage: 0 }, { page: "quantum", stage: 1 }, { page: "physics", stage: 1 },
    ]);
  });

  it("only advances the current page, merging retries and out-of-order delivery", async () => {
    const id = await openPage();
    const other = await openPage();
    expect(other).not.toBe(id);
    for (const event of ["start", "start", "finish", "finish", "start"]) {
      const r = await send({ event, id });
      expect(r.status).toBe(204);
      expect(await r.text()).toBe("");
    }
    expect((await send({ id: crypto.randomUUID(), event: "finish" })).status).toBe(204);
    expect(summary()).toEqual([
      { device: "mobile", source: "x", stage: 2 },
      { device: "mobile", source: "x", stage: 0 },
    ]);
    vi.mocked(Date.now).mockReturnValue(midnight + 30 * 60_000 + 1);
    await send({ event: "start", id: other });
    expect(summary()[1].stage).toBe(0);
  });

  it("refuses reads, other origins, extraneous identifiers and oversized or malformed requests", async () => {
    expect((await send(null, {}, "GET")).status).toBe(404);
    expect((await send(null, {}, "DELETE")).status).toBe(404);
    expect((await send(view, { Origin: "https://unrelated.example" })).status).toBe(403);
    expect((await send(view, { Origin: "null" })).status).toBe(403);
    expect((await send(view, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await send(view, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await send({ ...view, name: "x".repeat(512) })).status).toBe(413);
    for (const payload of [
      { ...view, id: crypto.randomUUID() }, { ...view, device: "unknown" },
      { ...view, source: "https://example.org/private" }, { ...view, userId: "a" },
      { ...view, email: "private@example.org" }, { ...view, created_at: 123 },
      { event: "signup", id: crypto.randomUUID() }, { event: "finish", id: "123" }, null,
    ]) expect((await send(payload)).status).toBe(400);
    expect(summary()).toEqual([]);
  });

  it("ignores browser opt-outs and common link previews", async () => {
    for (const [key, value] of [["DNT", "1"], ["Sec-GPC", "1"], ["User-Agent", "Twitterbot/1.0"]]) {
      expect((await send(view, { [key]: value })).status).toBe(204);
    }
    expect(summary()).toEqual([]);
  });

  it("prunes visits older than 30 days", async () => {
    vi.mocked(Date.now).mockReturnValue(midnight - 1);
    const older = await openPage();
    vi.mocked(Date.now).mockReturnValue(midnight);
    const boundary = await openPage();
    const visits = db.sqlite.prepare("SELECT id, created_at FROM home_visits ORDER BY created_at");
    expect(visits.all()).toEqual([{ id: older, created_at: midnight - 1 }, { id: boundary, created_at: midnight }]);
    await pruneVisits(db.d1, midnight + 30 * DAY);
    expect(visits.all()).toEqual([{ id: boundary, created_at: midnight }]);
  });
});
