import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { signSessionToken } from "../lib/crypto";
import type { AppBindings } from "../lib/env";
import { clearRateLimits } from "../lib/rate-limit";
import { isolatedD1, origin } from "../tournament/d1-fixture";
import { tournamentRoutes } from "./tournaments";

const app = new Hono<{ Bindings: AppBindings }>().route("/api/tournaments", tournamentRoutes);
const defaultSite = "https://typing.example.org";
const site = defaultSite + ":8443";
const review = site + "/sample-review?panel=applications";
const apply = { op: "apply", expectedUserId: "applicant", previous: null, purpose: "学内の交流戦" };
const secret = crypto.randomUUID();
const send = vi.fn(async () => ({ messageId: "mock" }));
const pending: Promise<unknown>[] = [];
let fixture: Awaited<ReturnType<typeof isolatedD1>>;
let cookie: string;
let env: AppBindings;
let ctx: ExecutionContext | undefined;

beforeAll(async () => {
  fixture = await isolatedD1();
  const exp = Math.max(Date.now(), origin) + 3_600_000;
  cookie = "dakenbu_session=" + await signSessionToken({ uid: apply.expectedUserId, exp }, secret);
}, 30_000);
afterAll(async () => { await fixture?.dispose(); });
afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  clearRateLimits();
  send.mockReset();
  pending.length = 0;
  ctx = { waitUntil(p: Promise<unknown>) { pending.push(p); } } as ExecutionContext;
  env = {
    DB: fixture.db, SESSION_SECRET: secret, APP_URL: site, ORGANIZER_REVIEW_URL: review, EMAIL: { send },
  } as AppBindings;
  await fixture.reset();
  await env.DB.prepare("INSERT INTO users(id,email,name,created_at) VALUES(?1,?2,?3,?4)")
    .bind(apply.expectedUserId, "applicant@example.org", "申請者", origin).run();
});

function request(body?: unknown, target = site) {
  return app.request(target + "/api/tournaments/organizer?ref=ignored", {
    headers: { Cookie: cookie, Origin: target, "Content-Type": "application/json" },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  }, env, ctx);
}

it("sends only the fixed notice once per accepted application, including reapplication", async () => {
  const race = await Promise.all([request(apply), request(apply)]);
  expect(race.map(res => res.status).sort()).toEqual([200, 409]);
  expect(send).toHaveBeenCalledOnce();
  const { applicationId } = await (await request()).json() as { applicationId: string };
  expect((await request(apply)).status).toBe(409);
  expect((await request({ op: "withdraw", expectedUserId: apply.expectedUserId, applicationId })).status).toBe(200);
  expect(pending).toHaveLength(1);
  await Promise.all(pending);
  const message = {
    from: { name: "打鍵部", email: "noreply@typing.example.org" },
    to: "tournament@typing.example.org",
    subject: "【打鍵部】大会運営の申請が届きました",
    text: "大会運営の申請が届きました。\n\n" + review,
  };
  expect(send.mock.calls).toEqual([[message]]);

  env.EMAIL_FROM = "notices@example.org";
  const reapply = { ...apply, previous: applicationId };
  expect((await request(reapply)).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
  expect((await request(reapply)).status).toBe(409);
  await Promise.all(pending);
  expect(send.mock.calls).toEqual([[message], [{ ...message, from: { name: "打鍵部", email: env.EMAIL_FROM } }]]);
});

it.each([
  site + "/審査?panel=applications",
  site + "/大会\u3000審査",
  ...["\u3000", "\u00a0", "\u200d", "\ue000", "\u{10fffd}"].map(char => site + "/審査" + char),
  site + "/" + encodeURIComponent("審査") + "?panel=applications",
  review + "#top%23detail",
  site + "/sample-review@dept?panel=applications#top",
  site + "/審査?panel=申請",
  defaultSite + ":443/sample-review",
])("sends the fixed review link once for %s", async url => {
  const link = new URL(url);
  env.APP_URL = link.origin;
  env.ORGANIZER_REVIEW_URL = url;
  expect((await request(apply, link.origin)).status).toBe(200);
  await Promise.all(pending);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: "大会運営の申請が届きました。\n\n" + link.href,
  }));
});

it("does not send on invalid input, account mismatch, stale state, rate limit or loss of access", async () => {
  expect((await request({ ...apply, purpose: "" })).status).toBe(400);
  expect((await request({ ...apply, expectedUserId: "other" })).status).toBe(409);
  const stale = { ...apply, previous: crypto.randomUUID() };
  for (let i = 0; i < 12; i++) expect((await request(stale)).status).toBe(409);
  expect((await request(apply)).status).toBe(429);
  clearRateLimits();
  await env.DB.prepare("DELETE FROM users").run();
  expect((await request(apply)).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  [undefined, site, site],
  ["invalid", site, site],
  ["/sample-review", site, site],
  ["https:typing.example.org:8443/sample-review", site, site],
  ["https:/typing.example.org:8443/sample-review", site, site],
  ...[">", "<", '"', "{", "}", "|", "^", "`", "\t", "\n", "\0", " ", "\\"].map(char => [review + char, site, site] as const),
  ...["\u0080", "\u009f", "\ufdd0", "\uffff", "\ud800"].map(char => [site + "/審査" + char, site, site] as const),
  ["\u3000" + review, site, site],
  ["https://typ\u3000ing.example.org:8443/sample-review", site, site],
  [site + "/sample-\nreview", site, site],
  [site + "/sample-review%ZZ?panel=applications", site, site],
  [site + "/sample-review%", site, site],
  [site + "/sample-review?panel=%2", site, site],
  [review + "#top#detail", site, site],
  ["https://@typing.example.org/sample-review", defaultSite, defaultSite],
  ["https://:@typing.example.org/sample-review", defaultSite, defaultSite],
  ["https://%74yping.example.org/sample-review", defaultSite, defaultSite],
  ["blob:" + review, site, site],
  ["https://user:pass@typing.example.org:8443/sample-review", site, site],
  ["https://other.example.org/sample-review", site, site],
  ["https://typing.example.org/sample-review", site, site],
  ["http://typing.example.org/sample-review", "http://typing.example.org", "http://typing.example.org"],
  [review, "", site],
  [review, "invalid", site],
  [review, "https://user@typing.example.org:8443", site],
  [review, site + "/path", site],
  [review, "https://other.example.org", site],
  [review, site, "https://other.example.org"],
] as const)("skips mail but accepts the application for review %j, app %s and request %s", async (url, appUrl, target) => {
  env.ORGANIZER_REVIEW_URL = url;
  env.APP_URL = appUrl;
  expect((await request(apply, target)).status).toBe(200);
  expect(await env.DB.prepare("SELECT status FROM tournament_organizers WHERE user_id=?1")
    .bind(apply.expectedUserId).first("status")).toBe("pending");
  expect(send).not.toHaveBeenCalled();
});

it.each(["no binding", "throw", "reject", "no context", "waitUntil throws", "slow"])(
  "preserves the response, permissions, lookup and withdrawal when mail fails or waits (%s)", async mode => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("private delivery detail");
    let finish: (() => void) | undefined;
    if (mode === "no binding") delete env.EMAIL;
    if (mode === "throw") send.mockImplementationOnce(() => { throw failure; });
    if (mode === "reject") send.mockRejectedValueOnce(failure);
    if (mode === "no context") ctx = undefined;
    if (mode === "waitUntil throws") ctx!.waitUntil = () => { throw failure; };
    if (mode === "slow") send.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ messageId: "later" });
    }));

    const response = await request(apply);
    expect(response.status).toBe(200);
    const access = await response.json() as { applicationId: string };
    expect(access).toMatchObject({ status: "pending", userId: apply.expectedUserId });
    expect(await (await request()).json()).toEqual(access);
    expect((await app.request(site + "/api/tournaments", { headers: { Cookie: cookie } }, env, ctx)).status).toBe(403);
    const withdrawal = await request({
      op: "withdraw", expectedUserId: apply.expectedUserId, applicationId: access.applicationId,
    });
    expect(await withdrawal.json()).toMatchObject({ status: "withdrawn" });
    finish?.();
    await Promise.all(pending);
    if (mode === "slow") expect(pending).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(mode === "no binding" || mode === "no context" ? 0 : 1);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
