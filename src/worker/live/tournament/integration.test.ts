import { fixedRelayLog } from "../../../shared/fixed-relay-live";
import { matchStartDeadline } from "../../../shared/tournament/settings";
import { wordKeystrokeRanges } from "../../../shared/word-typing";
import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { migrateTestDatabase } from "../../db/migrate.test-helper";
import { NOW } from "../../tournament/sql";
import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import { matchExample, scopeExample } from "../../../shared/tournament/examples";
import type { Control, LiveDown, LiveReply, Seat } from "../../../shared/tournament/live";
import { sha256Base64Url, signSessionToken } from "../../lib/crypto";
import { retireLiveLogin } from "../logins";
import { getSessionSecret, type AppBindings } from "../../lib/env";

const origin = "http://localhost";
const url = origin + "/api/tournaments/live";
const key = getSessionSecret({ APP_URL: origin } as AppBindings);
const id = () => crypto.randomUUID();
let mf: Miniflare;
let options: (revision?: number) => MiniflareOptions;
let db: D1Database;
const cookie = async (uid: string) => "dakenbu_session=" + await signSessionToken({
  uid, exp: Date.now() + 3600000, sid: id(),
}, key);
let owner: string, user: string;

beforeAll(async () => {
  const { outputFiles } = await build({ bundle: true, external: ["cloudflare:workers"], write: false, format: "esm",
    stdin: { resolveDir: process.cwd(), contents: [
      'import { Hono } from "hono";',
      'import { tournamentLiveRoutes } from "./src/worker/routes/tournament-live";',
      'export { TournamentLive } from "./src/worker/live/tournament";',
      'export { TemporaryQuota } from "./src/worker/live/quota";',
      'export { TemporaryDirectory } from "./src/worker/live/directory";',
      'const app = new Hono().route("/api/tournaments/live",tournamentLiveRoutes);',
      'export default {fetch(req,env,ctx){',
      '  if(new URL(req.url).pathname.startsWith("/internal/"))return req.clone().json().then(data=>',
      '    ctx.exports.TournamentLive.getByName(data.tournamentId).fetch("https://tournament.internal/"+',
      '      new URL(req.url).pathname.split("/").pop(),{method:"POST",body:JSON.stringify(data)}));',
      '  return app.fetch(req,{...env,APP_URL:"http://localhost"},ctx);',
      '}};',
    ].join("\n") } });
  const storage = { type: "durable-object", storage: "sqlite" } as const;
  options = (revision = 1) => ({ host: "127.0.0.1", port: 0, enableDevRegistry: false, telemetry: { enabled: false }, logRequests: false,
    workers: [{ config: { name: "arena-test", compatibilityDate: "2026-06-01",
      exports: { TournamentLive: storage, TemporaryQuota: storage, TemporaryDirectory: storage },
      manifest: { mainModule: "index.js", modulesRoot: process.cwd(), modules: {
        "index.js": { type: "esm", contents: outputFiles[0].text + "\n// revision " + revision },
      } }, env: { DB: { type: "d1", id: "isolated-arena" } },
    } }],
  });
  mf = new Miniflare(options());
  db = await mf.getD1Database("DB") as unknown as D1Database;
  await migrateTestDatabase(db);
  for (const uid of ["owner", "user", "second", "third"]) {
    await db.prepare("INSERT INTO users(id,email,name,created_at) VALUES(?,?,?,?)")
      .bind(uid, uid + "@example.invalid", uid, Date.now()).run();
  }
  await db.prepare(`INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
    VALUES('owner',?,'approved',0,0)`).bind(id()).run();
  owner = await cookie("owner");
  user = await cookie("user");
}, 20000);

afterAll(() => mf?.dispose());

async function post(command: object, login = "", from = origin) {
  const res = await mf.dispatchFetch(url, { method: "POST", body: JSON.stringify(command),
    headers: { Origin: from, Cookie: login, "Content-Type": "application/json" } });
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  return await res.json() as LiveReply;
}

// Each authorization samples D1 independently, possibly in the same millisecond.
// Validate that sample before comparing the entire stable seat response.
async function postSeatOperation(command: object, login = "") {
  const d1Now = () => db.prepare(`SELECT ${NOW} AS ms`).first<number>("ms");
  const before = await d1Now();
  const reply = await post(command, login);
  if (reply.status !== "seated") return reply; // One concurrent return is denied.
  const after = await d1Now();
  const { checkedAt, ...seat } = reply;
  expect(Number.isSafeInteger(checkedAt)).toBe(true);
  expect(checkedAt).toBeGreaterThanOrEqual(before!);
  expect(checkedAt).toBeLessThanOrEqual(after!);
  expect(Number.isSafeInteger(seat.expiresAt)).toBe(true);
  expect(checkedAt).toBeLessThan(seat.expiresAt);
  return seat;
}

function internal(path: "notice" | "status", request: object) {
  return mf.dispatchFetch(origin + "/internal/" + path, { method: "POST", body: JSON.stringify(request) });
}

async function prepare(required: boolean, passcode?: string, scope = { tournamentId: id() as string, matchId: id() as string, generation: 1 }) {
  const { tournamentId, matchId } = scope;
  await db.batch([
    db.prepare("INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,created_at,expires_at) VALUES(?,'owner',?,'冬の交流戦','打鍵部',?,?,?)")
      .bind(tournamentId, id(), Number(required), Date.now(), Date.now() + 86400000),
    db.prepare("INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count) VALUES(?,?,1,?,3600000,4)")
      .bind(matchId, tournamentId, JSON.stringify({ ...matchExample, passcodeRequired: !!passcode })),
  ]);
  const controlProof = id();
  const operationId = id();
  const open = { action: "open", tournamentId, matchId, generation: 0, tournamentVersion: 1, matchVersion: 1,
    operationId, controlProof, passcode, confirmed: true };
  const control: Control = { ...scope, role: "director", controlProof, controlGeneration: 1 };
  return { scope, open, control };
}

async function connect(auth: Control | Seat, login: string) {
  const ticket = await post({ ...auth, action: "ticket" }, login);
  if (ticket.status !== "ticket") throw new Error("ticket " + ticket.status);
  const res = await mf.dispatchFetch(url + "/" + auth.tournamentId + "/socket", {
    headers: { Origin: origin, Cookie: login, Upgrade: "websocket" },
  });
  const ws = res.webSocket!;
  const frames: LiveDown[] = [];
  ws.addEventListener("message", event => { frames.push(JSON.parse(String(event.data))); });
  ws.accept();
  ws.send(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
  const view = () => {
    const latest = frames.filter(frame => frame.type === "state").at(-1);
    if (!latest) throw new Error("state unavailable");
    return latest.view;
  };
  await expect.poll(() => frames.some(frame => frame.type === "state")).toBe(true);
  return { ws, frames, view };
}

it("requires same-origin requests and a current, connected director and never serializes a control proof", async () => {
  const { scope, open, control } = await prepare(true, "試験用合言葉", scopeExample);
  expect(await post(open, owner, "https://wrong.invalid")).toMatchObject({ status: "denied" });
  expect(await post(open, user)).toMatchObject({ status: "denied" });
  expect(await post(open, owner)).toEqual({ ...scope, status: "opened", controlGeneration: 1 });
  const lookup = { action: "open-status", generation: open.generation, tournamentId: scope.tournamentId, matchId: scope.matchId,
    operationId: open.operationId, controlProof: open.controlProof };
  expect(await post(lookup, owner)).toEqual({ ...scope, status: "opened", controlGeneration: 1 });
  expect(await post({ ...lookup, controlProof: id() }, owner)).toMatchObject({ status: "denied" });
  expect(await post({ ...control, action: "self", screenProof: id() }, owner)).toEqual({ status: "pending", retryMs: 1000 });
  const director = await connect(control, owner);
  const view = director.view();
  expect(view.invite).toBeTruthy();
  expect(JSON.stringify(view)).not.toContain(open.controlProof);
  expect(JSON.stringify(view)).not.toContain(open.passcode);
  director.ws.send(JSON.stringify({ type: "ping", sent: 7 }));
  await expect.poll(() => director.frames.some(frame => frame.type === "pong" && frame.sent === 7)).toBe(true);
  expect(await (await internal("status", scope)).json()).toEqual({ state: "active" });
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
  await expect.poll(() => director.frames.some(frame => frame.type === "closed")).toBe(true);
  expect(await db.prepare("SELECT outcome FROM tournament_matches WHERE id=?").bind(scope.matchId).first("outcome")).toBe("cancelled");
});

async function admit(control: Control, invite: string, login: string, team: "blue" | "white", passcode?: string) {
  const screenProof = id();
  const issue = login === owner ? { ...control, action: "self", screenProof } : { action: "invite", invite, screenProof };
  const entry = await post(issue, login);
  if (entry.status !== "admitted") throw new Error("admission " + entry.status);
  const { tournamentId, matchId, generation, receipt } = entry;
  const proof = { tournamentId, matchId, generation, receipt, screenProof };
  expect(await post({ ...proof, action: "info" }, login)).toMatchObject({ status: "info" });
  return { ...proof, action: "apply", name: "葵", team, accepted: true, noticeVersion: TOURNAMENT_NOTICE_VERSION, passcode,
    affiliation: "非公開の所属", returnProof: id(), operationId: id() };
}

function seat(data: LiveReply, proof: { returnProof: string; screenProof: string }): Seat {
  if (data.status !== "seated") throw new Error("seat " + data.status);
  const { tournamentId, matchId, generation, seatNumber, seatVersion } = data;
  return { role: "player", tournamentId, matchId, generation, seatNumber, seatVersion,
    returnProof: proof.returnProof, screenProof: proof.screenProof };
}

it("rejects old and unknown notice versions and accepts the current version", async () => {
  const { control, open } = await prepare(true);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const attempt = await admit(control, director.view().invite!, user, "blue");
  for (const noticeVersion of [1, TOURNAMENT_NOTICE_VERSION + 1]) {
    expect(await post({ ...attempt, noticeVersion }, user)).toMatchObject({ status: "denied", reason: "changed" });
  }
  expect(await postSeatOperation(attempt, user)).toMatchObject({ status: "seated", seatNumber: 1 });
  director.ws.close();
});

it("separates required login, invitation, consent, proof rotation and the single-use exchange", async () => {
  const passcode = "あいう";
  const { scope, control, open } = await prepare(true, passcode);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const invite = director.view().invite!;
  const screenProof = id();
  const invitation = { action: "invite", invite, screenProof };
  expect(await post(invitation, owner)).toEqual({ status: "denied", reason: "owner" });
  const check = await post(invitation);
  if (check.status !== "login") throw new Error("login required");
  const exchange = { action: "exchange", exchange: check.exchange, operationId: id(), screenProof };
  expect(await post({ ...exchange, screenProof: id() }, user)).toMatchObject({ status: "denied" });
  expect(await post(exchange)).toMatchObject({ reason: "login-required" });
  expect(await post(exchange, owner)).toMatchObject({ reason: "owner" });
  const admitted = await post(exchange, user);
  if (admitted.status !== "admitted") throw new Error("missing receipt");
  expect(await post(exchange, user)).toMatchObject({ reason: "consumed" });
  const lookup = { ...exchange, action: "exchange-status" };
  expect(await post(lookup, user)).toEqual(admitted);
  expect(await post({ ...lookup, operationId: id() }, user)).toMatchObject({ status: "denied" });
  expect(await post({ ...lookup, screenProof: id() }, user)).toMatchObject({ status: "denied" });
  expect(await post(lookup, await cookie("user"))).toMatchObject({ status: "denied" });
  expect(await post(lookup, await cookie("second"))).toMatchObject({ status: "denied" });
  const proof = { ...scope, receipt: admitted.receipt, screenProof };
  const attempt = { ...proof, action: "apply", name: "葵", team: "blue", accepted: true, noticeVersion: TOURNAMENT_NOTICE_VERSION, passcode,
    affiliation: "非公開の所属", returnProof: id(), operationId: id() };
  expect(await post(attempt, user)).toMatchObject({ reason: "changed" });
  const info = { ...proof, action: "info" };
  expect(await post({ ...info, screenProof: id() }, user)).toMatchObject({ status: "denied" });
  const details = await post(info, user);
  expect(details).toMatchObject({ status: "info", info: { noticeVersion: TOURNAMENT_NOTICE_VERSION, tournament: { loginRequired: true } } });
  expect(JSON.stringify(details)).not.toMatch(/roster|ownerId|invite|あいう/);
  expect(await post({ ...attempt, accepted: false }, user)).toMatchObject({ status: "denied" });
  expect(await post({ ...attempt, passcode: "違います" }, user)).toMatchObject({ reason: "wrong-passcode" });
  const data = await postSeatOperation(attempt, user);
  const player = seat(data, attempt);
  expect(await post(lookup, user)).toEqual({ status: "denied", reason: "expired" });
  expect(await postSeatOperation({ ...proof, action: "apply-status", operationId: attempt.operationId,
    returnProof: attempt.returnProof }, user)).toStrictEqual(data);
  expect(await post(attempt, user)).toMatchObject({ reason: "consumed" });
  const duplicate = await admit(control, invite, user, "white", passcode);
  expect(await post(duplicate, user)).toMatchObject({ reason: "conflict" });
  const active = await connect(player, user);
  expect(JSON.stringify(active.view())).not.toMatch(/非公開の所属|affiliation|invite|ownerId|proof/i);
  expect(director.view().roster[0].affiliation).toBe("非公開の所属");
  const restore = { ...scope, action: "return", returnProof: player.returnProof, screenProof: id(),
    nextReturnProof: id(), operationId: id() };
  expect(await post(restore, user)).toMatchObject({ status: "pending" });
  active.ws.close();
  const next = await cookie("user");
  expect(await post(restore, owner)).toMatchObject({ reason: "wrong-user" });
  expect(await post(restore)).toMatchObject({ reason: "login-required" });
  const resumed = await postSeatOperation(restore, next);
  expect(resumed).toMatchObject({ status: "seated", seatNumber: 1, seatVersion: 2 });
  expect(await postSeatOperation({ ...restore, action: "return-status" }, next)).toStrictEqual(resumed);
  expect(await post({ ...restore, screenProof: id() }, next)).toMatchObject({ status: "denied" });
  expect(await post({ ...player, action: "ticket" }, user)).toMatchObject({ status: "denied" });
  const current = seat(resumed, { screenProof: restore.screenProof, returnProof: restore.nextReturnProof });
  const fresh = await connect(current, next);
  fresh.ws.send(JSON.stringify({ type:"sync", syncId:7 }));
  await expect.poll(() => fresh.frames.some(m => m.type === "state" && m.syncId === 7)).toBe(true);
  expect(director.frames.some(m => m.type === "state" && m.syncId !== undefined)).toBe(false);
  await db.prepare("UPDATE room_live_logins SET user_id=NULL WHERE user_id='user'").run();
  fresh.ws.send(JSON.stringify({ type: "sync" }));
  await expect.poll(() => fresh.frames.at(-1)?.type).toBe("signed-out");
  expect(await post({ ...current, action: "ticket" }, next)).toMatchObject({ reason: "login-required" });
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
});

it("preserves guest privacy, invalidates old direction and keeps the organizer's original player socket", async () => {
  const { scope, control, open } = await prepare(false);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const host = await connect(control, owner);
  const invite = host.view().invite!;
  const deferred = await admit(control, invite, owner, "blue");
  const players: { auth: Seat; socket: Awaited<ReturnType<typeof connect>>; login: string }[] = [];
  for (let i = 0; i < 4; i++) {
    const login = i === 0 ? owner : i === 1 ? await cookie("second") : "";
    const application = await admit(control, invite, login, i < 2 ? "blue" : "white");
    const data = await post(application, login);
    expect(data).toMatchObject({ loginRequired: i === 0 });
    const auth = seat(data, application);
    const socket = await connect(auth, login);
    players.push({ auth, socket, login });
  }
  const registrations = await db.prepare("SELECT count(*) FROM tournament_connections WHERE tournament_id=?")
    .bind(scope.tournamentId).first("count(*)");
  expect(registrations).toBe(1);
  await expect.poll(() => host.view().roster.filter(p => p.connected).length).toBe(4);
  const revision = host.view().revision;
  expect(new Set(host.view().roster.map(p => p.name)).size).toBe(4);
  expect(await post({ ...control, action: "confirm", revision: revision - 1 }, owner)).toMatchObject({ reason: "changed" });
  expect(await post({ ...control, action: "confirm", revision }, owner)).toEqual({ status: "ok" });
  for (const { auth, login } of players) {
    expect(await post({ ...auth, action: "confirm", revision }, login)).toMatchObject({ status: "denied" });
    expect(await post({ ...auth, action: "confirm", revision, inputProof: id() }, login)).toEqual({ status: "ok" });
  }
  await expect.poll(() => host.view().canStart).toBe(true);
  const newOwner = await cookie("owner");
  const takeover = { ...scope, action: "takeover", operationId: id(), controlProof: id(), controlGeneration: 1 };
  const entered = await post(takeover, newOwner);
  expect(entered).toMatchObject({ controlGeneration: 2 });
  expect(await post({ ...takeover, action: "takeover-status" }, newOwner)).toEqual(entered);
  await expect.poll(() => host.frames.at(-1)?.type).toBe("replaced");
  expect(await post(deferred, owner)).toMatchObject({ reason: "replaced" });
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toMatchObject({ reason: "replaced" });
  const director = { ...control, controlGeneration: 2, controlProof: takeover.controlProof };
  const active = await connect(director, newOwner);
  expect(active.view().hostConfirmed).toBe(false);
  expect(active.view().roster[0]).toMatchObject({ organizer: true, connected: true, confirmed: true });
  expect(players[0].socket.view().role).toBe("player");
  expect(await post({ ...director, action: "remove", revision, seatNumber: 1 }, newOwner)).toEqual({ status: "ok" });
  await expect.poll(() => active.view().revision).toBe(revision + 1);
  expect(active.view().roster.every(p => !p.confirmed)).toBe(true);
  expect(await post({ ...players[0].auth, action: "ticket" }, owner)).toMatchObject({ reason: "replaced" });
  await db.prepare("DELETE FROM tournaments WHERE id=?").bind(scope.tournamentId).run();
  const erase = { ...scope, kind: "erase", eraseBy: Date.now() + 86400000 };
  expect((await internal("notice", erase)).status).toBe(204);
  expect((await internal("notice", erase)).status).toBe(204);
  await expect.poll(() => players[1].socket.frames.at(-1)?.type).toBe("closed");
  expect(await post({ action: "invite", invite, screenProof: id() })).toEqual({ status: "closed" });
});

it("does not recreate an evicted room or leave it open after a recovery probe", async () => {
  const { scope, open } = await prepare(false);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  // A worker replacement drops the live timers and object state, keeping D1.
  await mf.setOptions(options(2));
  db = await mf.getD1Database("DB") as unknown as D1Database;
  expect(await post(open, owner)).toMatchObject({ status: "denied" });
  expect(await (await internal("status", scope)).json()).toEqual({ state: "missing" });
  expect(await db.prepare("SELECT outcome,reason FROM tournament_matches WHERE id=?").bind(scope.matchId).first())
    .toEqual({ outcome: "cancelled", reason: "lost" });
});

it("rejects an extra director role on an otherwise valid player invitation", async () => {
  const { scope, open, control } = await prepare(false);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const invitation = { action: "invite", invite: director.view().invite!, screenProof: id() };
  const extraRole = { ...invitation, role: "director" };
  const participant = await cookie("second");
  expect(await post(extraRole, participant)).toEqual({ status: "denied", reason: "invalid" });
  expect(await post(invitation, participant)).toMatchObject({ ...scope, status: "admitted", receipt: expect.any(String) });
  expect(await post(extraRole, owner)).toEqual({ status: "denied", reason: "invalid" });
  expect(await post(invitation, owner)).toEqual({ status: "denied", reason: "owner" });
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
});

it("serializes simultaneous openings, opposite takeover attempts, and duplicated-tab returns", async () => {
  const { scope, open, control } = await prepare(false);
  const rival = { ...open, operationId: id(), controlProof: id() };
  const attempts = await Promise.all([post(open, owner), post(rival, owner)]);
  expect(attempts.map(x => x.status).sort()).toEqual(["denied", "opened"]);
  const winner = attempts[0].status === "opened" ? open : rival;
  const holder = { ...control, controlProof: winner.controlProof };
  expect(await post({ ...winner, matchVersion: 2 }, owner)).toMatchObject({ reason: "conflict" });
  expect(await post({ ...winner, passcode: "別の合言葉" }, owner)).toMatchObject({ reason: "conflict" });
  const director = await connect(holder, owner);
  const invite = director.view().invite!;
  expect(await post({ ...holder, action: "practice", revision: 1 }, owner)).toMatchObject({ status: "denied" });
  const registration = await admit(holder, invite, "", "blue");
  expect(await postSeatOperation(registration)).toMatchObject({ status: "seated" });
  const returns = [0, 1].map(() => ({ ...scope, action: "return", returnProof: registration.returnProof,
    screenProof: id(), nextReturnProof: id(), operationId: id() }));
  const outcomes = await Promise.all(returns.map(request => postSeatOperation(request)));
  expect(outcomes.map(reply => reply.status).sort()).toEqual(["denied", "seated"]);
  const index = outcomes.findIndex(reply => reply.status === "seated");
  const restore = returns[index];
  expect(await postSeatOperation({ ...restore, action: "return-status" })).toStrictEqual(outcomes[index]);
  const role = seat(outcomes[index], { screenProof: restore.screenProof, returnProof: restore.nextReturnProof });
  const playing = await connect(role, "");
  const replacements = [0, 1].map(() => ({ ...scope, action: "takeover", controlGeneration: 1,
    operationId: id(), controlProof: id() }));
  expect(await post({ ...replacements[0], action: "takeover-status" }, owner)).toMatchObject({ status: "denied" });
  const handoffs = await Promise.all(replacements.map(request => post(request, owner)));
  expect(handoffs.map(reply => reply.status).sort()).toEqual(["denied", "opened"]);
  const takeover = replacements[handoffs.findIndex(reply => reply.status === "opened")];
  const current = { ...holder, controlGeneration: 2, controlProof: takeover.controlProof };
  const active = await connect(current, owner);
  expect(active.view().roster).toHaveLength(1);
  expect(playing.view().role).toBe("player");
  expect(await post({ ...current, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
});

it("rejects delayed requests after early opening, exchange, application, return and handoff status checks", async () => {
  const { scope, open, control } = await prepare(true);
  const login = await cookie("second");
  const query = { ...scope, action: "open-status", generation: open.generation, operationId: open.operationId,
    controlProof: open.controlProof };
  expect(await post({ ...query, generation: undefined }, owner)).toMatchObject({ reason: "invalid" });
  expect(await post(query, owner)).toMatchObject({ reason: "changed" });
  expect(await post(open, owner)).toMatchObject({ status: "denied" });
  const fresh = { ...open, operationId: id() };
  expect(await post({ ...query, operationId: fresh.operationId }, login)).toMatchObject({ status: "denied" });
  expect(await post(fresh, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const invite = director.view().invite!;
  const screenProof = id();
  const response = await post({ action: "invite", invite, screenProof });
  if (response.status !== "login") throw new Error("login step missing");
  const exchange = { action: "exchange", operationId: id(), screenProof, exchange: response.exchange };
  expect(await post({ ...exchange, action: "exchange-status" })).toMatchObject({ reason: "login-required" });
  expect(await post({ ...exchange, action: "exchange-status" }, login)).toMatchObject({ reason: "expired" });
  expect(await post(exchange, login)).toMatchObject({ reason: "expired" });
  const apply = await admit(control, invite, login, "blue");
  const check = { ...scope, action: "apply-status", operationId: apply.operationId,
    receipt: apply.receipt, screenProof: apply.screenProof, returnProof: apply.returnProof };
  expect(await post(check, await cookie("third"))).toMatchObject({ reason: "wrong-user" });
  expect(await post(check, login)).toMatchObject({ reason: "expired" });
  expect(await post(apply, login)).toMatchObject({ reason: "expired" });
  const accepted = await admit(control, invite, login, "blue");
  const seated = await post(accepted, login);
  expect(seated).toMatchObject({ status: "seated", seatNumber: 1 });
  const restore = { ...scope, action: "return", returnProof: accepted.returnProof, nextReturnProof: id(),
    screenProof: id(), operationId: id() };
  expect(await post({ ...restore, action: "return-status" }, login)).toMatchObject({ reason: "uncommitted" });
  expect(await post(restore, login)).toMatchObject({ reason: "uncommitted" });
  expect(await post({ ...restore, operationId: id(), nextReturnProof: id() }, login))
    .toMatchObject({ status: "seated", seatNumber: 1, seatVersion: 2 });
  const takeover = { ...scope, action: "takeover", controlGeneration: 1, operationId: id(), controlProof: id() };
  expect(await post({ ...takeover, action: "takeover-status" }, owner)).toMatchObject({ reason: "changed" });
  expect(await post(takeover, owner)).toMatchObject({ status: "denied" });
  expect(await post({ ...control, action: "close", operationId: id() }, owner)).toMatchObject({ reason: "invalid" });
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
});

it.each(["return", "return-status"])("fences a missing application and rotation when %s overtakes them", async action => {
  const login = await cookie("user");
  const { scope, open, control } = await prepare(true);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const invite = director.view().invite!;
  const lookup = (returnProof: string) => ({ ...scope, action, returnProof,
    screenProof: id(), nextReturnProof: id(), operationId: id() });
  const late = await admit(control, invite, login, "blue");
  expect(await post(lookup(late.returnProof), login)).toMatchObject({ reason: "invalid" });
  expect(await post(late, login)).toMatchObject({ status: "denied" });

  // The first valid application must still get seat 1. Its first rotation
  // is in transit when the next document looks up the new proof.
  const apply = await admit(control, invite, login, "blue");
  expect(await postSeatOperation(apply, login)).toMatchObject({ status: "seated", seatNumber: 1, seatVersion: 1 });
  const delayed = { ...lookup(apply.returnProof), action: "return" };
  expect(await post(lookup(delayed.nextReturnProof), login)).toMatchObject({ reason: "invalid" });
  expect(await post(delayed, login)).toMatchObject({ status: "denied" });
  const fallback = { ...lookup(apply.returnProof), action: "return" };
  const response = await postSeatOperation(fallback, login);
  expect(response).toMatchObject({ status: "seated", seatNumber: 1, seatVersion: 2 });
  expect(await post(delayed, login)).toMatchObject({ status: "denied" });
  expect(await postSeatOperation({ ...fallback, action: "return-status" }, login)).toStrictEqual(response);
  const player = await connect(seat(response, { screenProof: fallback.screenProof,
    returnProof: fallback.nextReturnProof }), login);
  expect(player.view().roster).toHaveLength(1);
  expect(await post({ ...control, action: "close", operationId: id(), phase: "lobby" }, owner))
    .toEqual({ status: "closed" });
});

it("offers the normal one-time login exchange for revoked and deleted-account cookies on a required invite", async () => {
  const { open, control } = await prepare(true);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const invite = director.view().invite!;
  const stale = await cookie("third");
  expect(await post({ action: "invite", invite, screenProof: id() }, stale)).toMatchObject({ status: "admitted" });
  await db.prepare("UPDATE room_live_logins SET user_id=NULL WHERE user_id='third'").run();
  const deleted = await cookie(id()); // This signed subject no longer exists in users.
  for (const token of [stale, deleted]) {
    const screenProof = id();
    const check = await post({ action: "invite", invite, screenProof }, token);
    if (check.status !== "login") throw new Error("expected fresh login");
    const exchange = { action: "exchange", exchange: check.exchange, operationId: id(), screenProof };
    expect(await post(exchange, token)).toMatchObject({ reason: "login-required" });
    const fresh = await cookie("third");
    expect(await post(exchange, fresh)).toMatchObject({ status: "admitted" });
    expect(await post(exchange, fresh)).toMatchObject({ reason: "consumed" });
  }
  expect(director.view().roster).toHaveLength(0);
  expect(await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).toEqual({ status: "closed" });
});

it("waits for the same WebSocket director to reconnect without leaking an entry notice or running a close", async () => {
  const { scope, open, control } = await prepare(false);
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const host = await connect(control, owner);
  const application = await admit(control, host.view().invite!, owner, "blue");
  const info = { ...scope, action: "info", receipt: application.receipt, screenProof: application.screenProof };
  const close = { ...control, action: "close", phase: "lobby", operationId: id() };
  const check = { ...close, action: "operation-status", operation: "close" };
  host.ws.close();
  await expect.poll(async () => (await post({ ...control, action: "ticket" }, owner)).status).toBe("ticket");
  for (const command of [info, application, close, check]) {
    expect(await post(command, owner)).toEqual({ status: "pending", retryMs: 1000 });
  }
  expect(await post(check, await cookie("second"))).toMatchObject({ status: "denied" });
  const back = await connect(control, owner);
  expect(back.view().roster).toHaveLength(0);
  expect(await post(info, owner)).toMatchObject({ status: "info" });
  expect(await post(check, owner)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await post(close, owner)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await post({ ...close, operationId: id() }, owner)).toEqual({ status: "closed" });
});

// Use a second owner browser. Losing logout's response leaves the original
// cookie in that browser even though D1 has retired the corresponding login.
async function ownerBrowser() {
  const expires = Date.now() + 3600000;
  const token = await signSessionToken({ uid: "owner", exp: expires, sid: id() }, key);
  const login = { key: await sha256Base64Url(token.split(".")[0]), expires };
  return { cookie: "dakenbu_session=" + token, logout: () => retireLiveLogin(db, login) };
}

async function checkUnavailable(commands: object[], login: string) {
  // Interrupt only the owner login registration, leaving the room, guest
  // authorization and websocket polling operational in the local D1.
  await db.prepare(`CREATE TRIGGER unavailable_owner BEFORE INSERT ON room_live_logins
    WHEN NEW.user_id='owner' BEGIN SELECT RAISE(ABORT,'test unavailable'); END`).run();
  try {
    for (const command of commands) {
      const response = await post(command, login);
      expect(response.status).toBe("pending");
      expect(Object.keys(response).sort()).toEqual(["retryMs", "status"]);
    }
  } finally {
    await db.prepare("DROP TRIGGER unavailable_owner").run();
  }
}

it("checks the owner's live login on each guest receipt use without weakening a dual-role seat", async () => {
  const { scope, control, open } = await prepare(false);
  expect((await post(open, owner)).status).toBe("opened");
  const host = await connect(control, owner);
  const invite = host.view().invite!;
  const second = await ownerBrowser();
  const invitation = { action: "invite", invite, screenProof: id() };
  expect(await post(invitation, second.cookie)).toMatchObject({ reason: "owner" });
  await second.logout();
  const issued = await post(invitation, second.cookie);
  if (issued.status !== "admitted") throw new Error("guest receipt missing");
  const proof = { ...scope, screenProof: invitation.screenProof, receipt: issued.receipt };
  const info = { ...proof, action: "info" };
  const check = { ...proof, action: "apply-status", operationId: id(), returnProof: id() };
  const apply = { ...check, action: "apply", name: "新規", team: "blue", accepted: true, noticeVersion: TOURNAMENT_NOTICE_VERSION };
  for (const command of [{ ...invitation, screenProof: id() }, info, apply, check]) {
    expect(await post(command, owner)).toMatchObject({ status: "denied", reason: "owner" });
  }
  await checkUnavailable([{ ...invitation, screenProof: id() }, info, apply, check], second.cookie);
  expect((await post(info, second.cookie)).status).toBe("info");
  const guest = await postSeatOperation(apply, second.cookie);
  expect(guest).toMatchObject({ status: "seated", seatNumber: 1, loginRequired: false });
  expect(await post(check, owner)).toMatchObject({ reason: "owner" });
  await checkUnavailable([check], owner);
  expect(await postSeatOperation(check, second.cookie)).toStrictEqual(guest);
  const guestConnection = await connect(seat(guest, apply), second.cookie);
  expect(guestConnection.view().roster[0].organizer).toBe(false);

  const dual = await admit(control, invite, owner, "white");
  const dualCheck = { ...scope, action: "apply-status", operationId: dual.operationId, returnProof: dual.returnProof,
    receipt: dual.receipt, screenProof: dual.screenProof };
  expect(await post(dual, second.cookie)).toMatchObject({ reason: "login-required" });
  const chosen = await postSeatOperation(dual, owner);
  expect(chosen).toMatchObject({ status: "seated", seatNumber: 2, loginRequired: true });
  expect(await post(dualCheck, second.cookie)).toMatchObject({ reason: "login-required" });
  expect(await postSeatOperation(dualCheck, owner)).toStrictEqual(chosen);
  await expect.poll(() => host.view().roster.map(player => player.organizer)).toEqual([false, true]);
  expect((await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).status).toBe("closed");
});

it("never consumes or discloses a required login exchange to an active, retired or unverified owner", async () => {
  const { scope, control, open } = await prepare(true);
  expect((await post(open, owner)).status).toBe("opened");
  const director = await connect(control, owner);
  const second = await ownerBrowser();
  const invitation = { action: "invite", invite: director.view().invite!, screenProof: id() };
  expect(await post(invitation, second.cookie)).toMatchObject({ reason: "owner" });
  await second.logout();
  const challenge = await post(invitation, second.cookie);
  if (challenge.status !== "login") throw new Error("fresh login required");
  const exchange = { action: "exchange", exchange: challenge.exchange, screenProof: invitation.screenProof, operationId: id() };
  const query = { ...exchange, action: "exchange-status" };
  const checkOwner = async () => {
    for (const command of [exchange, query]) {
      expect(await post(command, owner)).toMatchObject({ status: "denied", reason: "owner" });
      expect(await post(command, second.cookie)).toMatchObject({ status: "denied", reason: "login-required" });
    }
    await checkUnavailable([{ ...invitation, screenProof: id() }, exchange, query], second.cookie);
  };
  await checkOwner();
  const login = await cookie("second");
  const issued = await post(exchange, login);
  if (issued.status !== "admitted") throw new Error("login exchange did not survive");
  await checkOwner();
  expect(await post(query, login)).toEqual(issued);
  const proof = { ...scope, receipt: issued.receipt, screenProof: invitation.screenProof };
  const check = { ...proof, action: "apply-status", returnProof: id(), operationId: id() };
  const info = { ...proof, action: "info" };
  const apply = { ...check, action: "apply", name: "選手", team: "blue", accepted: true, noticeVersion: TOURNAMENT_NOTICE_VERSION };
  for (const command of [info, check, apply]) {
    expect(await post(command, second.cookie)).toMatchObject({ status: "denied", reason: "login-required" });
  }
  expect((await post(info, login)).status).toBe("info");
  expect(await post(apply, login)).toMatchObject({ status: "seated", loginRequired: true });
  expect(await post(check, second.cookie)).toMatchObject({ reason: "login-required" });
  expect((await post({ ...control, action: "close", phase: "lobby", operationId: id() }, owner)).status).toBe("closed");
});

it.each([true, false])("runs a 20-word relay through tournament sockets with a competing director (finish=%s)", async finish => {
  const { scope, control, open } = await prepare(false);
  const config = { mode: "relay", teamSize: 2, wordsPerLeg: 20, signupMinutes: 60 } as const;
  await db.prepare("UPDATE tournament_matches SET settings_json=?,signup_ms=? WHERE id=?")
    .bind(JSON.stringify({ ...matchExample, config }), matchStartDeadline(0, config), scope.matchId).run();
  expect(await post(open, owner)).toMatchObject({ status: "opened" });
  const director = await connect(control, owner);
  const players: (Awaited<ReturnType<typeof connect>> & { auth: Seat; login: string })[] = [];
  for (let i = 0; i < 4; i++) {
    const login = i === 0 ? owner : "";
    const entry = { ...await admit(control, director.view().invite!, login, i % 2 ? "white" : "blue"),
      leg: i < 2 ? 1 : 2 };
    const auth = seat(await post(entry, login), entry);
    players.push({ ...await connect(auth, login), auth, login });
  }
  await expect.poll(() => director.view().roster.filter(p => p.connected).length).toBe(4);
  if (finish) {
    const { ws, frames } = players[0];
    for (let sent = 1; sent <= 3; sent++) {
      ws.send(JSON.stringify({ type: "ping", sent }));
      const probe = () => frames.flatMap(frame => frame.type === "pong" && frame.sent === sent ? [frame.fixedProbe] : [])[0];
      await expect.poll(probe).toBeDefined();
      await new Promise(resolve => setTimeout(resolve, 25));
      ws.send(JSON.stringify({ type: "fixed-echo", probe: probe() }));
    }
  }
  const revision = director.view().revision;
  for (const { auth, login } of players) {
    expect(await post({ ...auth, action: "confirm", revision, inputProof: id() }, login)).toEqual({ status: "ok" });
  }
  expect(await post({ ...control, action: "confirm", revision }, owner)).toEqual({ status: "ok" });
  expect(await post({ ...control, action: "start", revision, operationId: id() }, owner)).toEqual({ status: "ok" });
  await expect.poll(() => players[0].view().fixedRelay?.me?.turn?.words.length).toBe(20);
  await expect.poll(() => director.view().fixedRelay?.id).toBe(players[0].view().fixedRelay!.id);
  expect(director.view().fixedRelay?.watch).toBeUndefined();
  const race = players[0].view().fixedRelay!;
  const send = (i: number, body: object) => players[i].ws.send(JSON.stringify({
    id: race.id, leg: i < 2 ? 1 : 2, ...body,
  }));
  send(1, { type: "fixed-withdraw", reason: "unable" });
  if (!finish) send(0, { type: "fixed-withdraw", reason: "withdrawn" });
  else for (const i of [0, 2]) {
    await expect.poll(() => players[i].view().fixedRelay?.me?.turn?.words.length).toBe(20);
    const turn = players[i].view().fixedRelay!.me!.turn!;
    const logs = turn.words.map(word => fixedRelayLog(race.config.packId, {
      wordId: word.id, completed: true, correctKeys: wordKeystrokeRanges(word)[0].min,
    }));
    for (const { ws } of [director, ...players]) ws.send(JSON.stringify({ type: "ping", sent: Date.now() }));
    await new Promise(resolve => setTimeout(resolve, Math.max(0, turn.startsAt - Date.now() + 100)));
    send(i, { type: "fixed-start" });
    const submission = id();
    send(i, { type: "fixed-receipt", submission });
    await expect.poll(() => players[i].frames.some(f => f.type === "fixed-missing" && f.submission === submission)).toBe(true);
    send(i, { type: "fixed-submit", submission, logs });
    await expect.poll(() => players[i].frames.some(f => f.type === "fixed-receipt" &&
      f.receipt.id === submission && f.receipt.accepted)).toBe(true);
  }
  await expect.poll(() => director.view().phase).toBe("published");
  expect(director.view().result).not.toHaveProperty("players");
  expect(director.view().fixedRelay!.result!.standings[1]).toMatchObject({ status: "dnf", leg: 1, reason: "unable" });
  expect(await post({ ...control, action: "close", phase: "published", operationId: id() }, owner)).toEqual({ status: "closed" });
  const saved = await db.prepare("SELECT outcome,result_json FROM tournament_matches WHERE id=?")
    .bind(scope.matchId).first<{ outcome: string; result_json: string | null }>();
  expect(saved!.outcome).toBe(finish ? "completed" : "void");
  if (finish) {
    const result = JSON.parse(saved!.result_json!);
    expect(result.players).toHaveLength(4);
    expect(result.players[0].correctionMs).toBeGreaterThan(0);
    expect(result.players[0].correctionMs).toBeLessThanOrEqual(100);
    expect(result.players[2].correctionMs).toBe(0);
    expect(result.players[2].cumulativeMs).toBe(result.standings[0].timeMs);
    expect(saved!.result_json).not.toContain("arrivedAt");
  } else expect(saved!.result_json).toBeNull();
}, 20000);
