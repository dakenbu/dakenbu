import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPEN_WEEKLY_ENABLED, CHALLENGE_IDS, type ChallengeId } from "../../shared/challenges";
import { prepareKanaPack } from "../../shared/kana-input-engine";
import { CHALLENGE_REVISIONS, CHALLENGE_WORDS } from "../../shared/physics-words";
import { getJstWeekKey } from "../../shared/scoring";
import { firstAt, typingQueue } from "../../shared/typing-queue";
import type {
  InputMethod, OpenRankingResponse, OpenReceipt, OpenScoreSubmitResponse, OpenSession, OpenSubmission,
} from "../../shared/types";
import { createWordEngine } from "../../shared/word-typing";
import { validRanking, validReceipt, validStart } from "../../client/lib/open-result";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import { sha256Base64Url } from "../lib/crypto";
import type { AppBindings, OpenRankingUpdate } from "../lib/env";
import { clearRateLimits } from "../lib/rate-limit";
import { pruneOpenSessions } from "./open";

const origin = "https://dakenbu.example";
const monday = Date.parse("2026-12-21T00:00:00+09:00");
const quantum = CHALLENGE_WORDS.quantum;
const methods = ["roman", "kana"] as const;
let db: ReturnType<typeof createTestD1>;
let env: AppBindings;
let now: number;
const config = vi.hoisted(() => ({ weekly: undefined as boolean | undefined }));
vi.mock("../../shared/challenges", async original => {
  const actual = await original<typeof import("../../shared/challenges")>();
  return { ...actual, get OPEN_WEEKLY_ENABLED() { return config.weekly ?? actual.OPEN_WEEKLY_ENABLED; } };
});
afterEach(() => { config.weekly = undefined; });

const notices = vi.fn(async (_update: OpenRankingUpdate) => {});
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

beforeEach(() => {
  clearRateLimits();
  db = createTestD1();
  env = {
    DB: db.d1, APP_URL: origin, onOpenRankingUpdate: notices,
    SESSION_SECRET: "x".repeat(32), WEBHOOK_ENCRYPTION_KEY: "y".repeat(32),
  } as unknown as AppBindings;
  now = monday;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  db.sqlite.close();
  notices.mockClear();
  vi.restoreAllMocks();
});

async function request(path: string, data?: unknown, topic: ChallengeId = "quantum") {
  return worker.fetch(new Request(`${origin}/api/open/${topic}/${path}`, {
    headers: { Origin: origin, "Content-Type": "application/json" },
    method: data ? "POST" : "GET",
    body: data ? JSON.stringify(data) : undefined,
  }), env, ctx);
}

async function ok<T>(promise: Promise<Response>) {
  const res = await promise;
  const body = await res.json() as T;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

async function board(topic: ChallengeId = "quantum") {
  const data = await ok<OpenRankingResponse>(request("ranking", undefined, topic));
  expect(validRanking(data, topic)).toBe(true);
  return data;
}

function begin(method: InputMethod, topic: ChallengeId = "quantum", first = 0) {
  return { method, revision: CHALLENGE_REVISIONS[topic][method], firstWordId: CHALLENGE_WORDS[topic][first].id };
}

// Exercise the two real guides against the order returned by the Worker.
async function play(method: InputMethod, keys: number, misses = 0, topic: ChallengeId = "quantum", first = 0) {
  const start = begin(method, topic, first);
  const session = await ok<OpenSession>(request("v2/sessions", start, topic));
  expect(validStart(session, start)).toBe(true);
  now += 63_000;
  const data: OpenSubmission = {
    method, sessionId: session.sessionId, submissionId: "a".repeat(32), shareOnX: true,
    nickname: "打鍵組", durationMs: 60_000, correctKeys: keys, missKeys: misses, completedWords: 0, wordLogs: [],
  };
  const words = firstAt(CHALLENGE_WORDS[topic], first);
  const kana = prepareKanaPack(words);
  if (!kana.ok) throw new Error("invalid pack");
  const pack = new Map(words.map((word, i) => [word, kana.prompts[i]]));
  let remaining = keys;
  for (const { word } of typingQueue(words, "timed", undefined, session.seed)) {
    const count = method === "kana"
      ? pack.get(word)!.createEngine().getDisplayState().remaining.length
      : createWordEngine(word).getDisplayState().remainingRomaji.length;
    const correctKeys = Math.min(count, remaining);
    remaining -= correctKeys;
    const completed = count === correctKeys;
    data.wordLogs.push({ wordId: word.id, completedAtMs: 60_000 - remaining, correctKeys, completed, missKeys: remaining ? 0 : misses });
    if (completed) data.completedWords++;
    if (!remaining) break;
  }
  return data;
}

async function save(data: OpenSubmission, topic: ChallengeId = "quantum") {
  const response = await ok<OpenReceipt>(request("v2/scores", data, topic));
  expect(response).not.toHaveProperty("ranking");
  expect(response.result).not.toHaveProperty("weeklyRank");
  expect(response.result).not.toHaveProperty("allTimeRank");
  expect(validReceipt(response, topic, data)).toBe(true);
  return response;
}

async function expectRejected(data: OpenSubmission, error: string) {
  const response = await request("v2/scores", data);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error });
}

it.each(CHALLENGE_IDS)("starts and scores both methods independently on %s", async topic => {
  expect((await board(topic)).weeklyRanking).toEqual([]);
  for (const method of methods) {
    const data = await play(method, 1080, 0, topic, 37);
    const accepted = await save(data, topic);
    expect(accepted.result).toMatchObject({ score: 10800, keysPerSec: 18, method, topic });
    const tooFast = await play(method, 1081, 0, topic, 91);
    expect((await request("v2/scores", tooFast, topic)).status).toBe(400);
  }
  const ranking = await board(topic);
  expect(ranking.weeklyRanking.map(row => row.method)).toEqual(["roman", "kana"]);
  expect(ranking.weeklyTotalKeys).toBe(2160);
  expect(JSON.stringify(ranking)).not.toMatch(/playerToken|sessionId|submissionId|wordLogs/);
  expect((await board(topic === "quantum" ? "physics" : "quantum")).allTimeTotalPlayers).toBe(0);
});

it("checks the revision before looking up a retired first word and rejects mixed session formats", async () => {
  const start = begin("kana");
  expect(new Set(Object.values(CHALLENGE_REVISIONS).flatMap(Object.values)).size).toBe(CHALLENGE_IDS.length * methods.length);
  const stale = await request("v2/sessions", { ...start, firstWordId: "retired", revision: "old" });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "revision_mismatch" });
  for (const patch of [{ method: "other" }, { method: null }, { firstWordId: "retired" }, { revision: "" }]) {
    expect((await request("v2/sessions", { ...start, ...patch })).status).toBe(400);
  }
  expect((await request("sessions", { method: "roman" })).status).toBe(400);
  const old = await ok<OpenSession>(request("sessions", {}));
  const data = await play("roman", 50);
  const { method: _, ...legacy } = data;
  for (const sessionId of [data.sessionId, old.sessionId]) {
    expect((await request("scores", { ...data, sessionId })).status).toBe(400);
  }
  expect((await request("scores", legacy)).status).toBe(400);
  expect((await request("v2/scores", { ...data, sessionId: old.sessionId })).status).toBe(400);
  expect((await request("v2/scores", data, "physics")).status).toBe(400);
  expect((await request("v2/scores", legacy)).status).toBe(400);
  db.sqlite.exec("UPDATE open_play_sessions SET seed = NULL WHERE revision IS NOT NULL");
  expect((await request("v2/scores", data)).status).toBe(400);
  expect((await request("scores", legacy)).status).toBe(400);
  expect((await board()).weeklyTotalPlays).toBe(0);
});

it.each(methods)("checks %s totals, method, order and impossible completion counts", async method => {
  const keys = method === "roman" ? 14 : 7;
  const data = await play(method, keys, 0, "quantum", quantum.findIndex(w => w.display === "量子もつれ"));
  const other = method === "roman" ? "kana" : "roman";
  const [log] = data.wordLogs;
  expect(log.completed).toBe(true);
  const wrong = method === "roman" ? 7 : 14;
  for (const patch of [{ method: "latin" }, { submissionId: undefined }, { submissionId: "x" }, { durationMs: -1 }]) {
    expect((await request("v2/scores", { ...data, ...patch })).status).toBe(400);
  }
  await expectRejected({ ...data, method: other }, "開始時の入力方式と一致しません");
  await expectRejected({ ...data, correctKeys: wrong, wordLogs: [{ ...log, correctKeys: wrong }] },
    "打鍵数に異常値が検出されました");
  await expectRejected({ ...data, wordLogs: [{ ...log, wordId: quantum[0].id }] }, "出題順が一致しません");
  await expectRejected({ ...data, wordLogs: [{ ...log, completedAtMs: 66_000 }] }, "60秒間の記録だけを登録できます");
  for (const patch of [{ correctKeys: 1 }, { missKeys: 1 }, { completedWords: 0 }]) {
    await expectRejected({ ...data, ...patch }, "打鍵記録の合計が一致しません");
  }
  expect((await save(data)).result.score).toBe(keys * 10);
  const equal = await play(method, 12, 0, "quantum", quantum.findIndex(w => w.display === "純粋状態"));
  await expectRejected({ ...equal, method: other }, "開始時の入力方式と一致しません");
  expect((await save(equal)).result).toMatchObject({ method, score: 120, completedWords: 1 });
});

it.each(methods)("rejects an unfinished first word and an empty final word in a scored %s run", async method => {
  const data = await play(method, 100);
  const [first, second] = data.wordLogs;
  expect(first.completed).toBe(true);
  expect(first.correctKeys).toBeGreaterThan(1);
  expect(second.completed).toBe(true);
  const partial = { ...first, correctKeys: 1, completed: false };
  const empty = { ...second, correctKeys: 0, completed: false };
  await expectRejected({
    ...data, correctKeys: 1 + second.correctKeys, completedWords: 1, wordLogs: [partial, second],
  }, "プレイログの形式が不正です");
  await expectRejected({
    ...data, correctKeys: first.correctKeys, completedWords: 1, wordLogs: [first, empty],
  }, "プレイログの形式が不正です");
  await expectRejected({
    ...data, correctKeys: 0, completedWords: 0, wordLogs: [{ ...partial, correctKeys: 0 }],
  }, "プレイログの形式が不正です");
  await expectRejected({
    ...data, correctKeys: 0, missKeys: 1, completedWords: 0,
    wordLogs: [{ ...partial, correctKeys: 0, missKeys: 1 }],
  }, "0点の記録は登録できません");
  expect((await board()).weeklyTotalPlays).toBe(0);
  const correctKeys = first.correctKeys + second.correctKeys;
  const accepted = await save({ ...data, correctKeys, completedWords: 2, wordLogs: [first, second] });
  expect(accepted.result).toMatchObject({ correctKeys, completedWords: 2, score: correctKeys * 10 });
});

it("accepts a partial kana before dakuten and a final miss-only word", async () => {
  const partial = await play("kana", 2);
  expect((await save(partial)).result).toMatchObject({ completedWords: 0, correctKeys: 2 });
  const data = await play("kana", 9, 1);
  const last = data.wordLogs.at(-1)!;
  expect(last).toMatchObject({ correctKeys: 1, completed: false });
  last.correctKeys = 0;
  data.correctKeys--;
  expect((await save(data)).result).toMatchObject({ completedWords: 1, missKeys: 1, correctKeys: 8 });
});

it.each([359999, 360000, 360001])("closes only the expired unused session at +%i ms", async age => {
  const data = await play("kana", 30);
  now = monday + age;
  if (age > 360000) {
    db.sqlite.exec("UPDATE open_play_sessions SET revision = 'old'");
    const res = await request("v2/scores", data);
    expect(await res.json()).toMatchObject({ code: "session_expired" });
    expect(db.sqlite.prepare("SELECT id FROM open_play_sessions").get()).toBeUndefined();
    expect((await board()).weeklyTotalPlays).toBe(0);
  } else {
    expect((await save(data)).result.method).toBe("kana");
  }
});

it("stops an uncommitted out-of-date session and keeps existing sessions usable during a pause", async () => {
  const stale = await play("roman", 30);
  db.sqlite.exec("UPDATE open_play_sessions SET revision = 'old'");
  const ready = await play("kana", 21);
  env.OPEN_V2_PAUSED = "1";
  expect((await request("v2/sessions", begin("roman"))).status).toBe(503);
  expect((await request("sessions", {})).status).toBe(200);
  expect(await (await request("v2/scores", stale)).json()).toMatchObject({ code: "revision_mismatch" });
  expect(db.sqlite.prepare("SELECT id FROM open_play_sessions WHERE id = ?").get(stale.sessionId)).toBeUndefined();
  expect(await save(ready)).toEqual(await save(ready));
  expect((await board()).weeklyTotalPlays).toBe(1);
});

it("recovers the exact first registration through +66 minutes, even after a revision change", async () => {
  const data = await play("kana", 300);
  const [a, b] = await Promise.all([save(data), save(data)]);
  expect(a).toEqual(b);
  expect(notices).toHaveBeenCalledOnce();
  expect(notices.mock.calls[0][0]).toEqual({
    topic: "quantum", nickname: data.nickname, scoreId: a.result.id, updatedAt: now, weekly: OPEN_WEEKLY_ENABLED, allTime: true,
  });
  db.sqlite.exec("UPDATE open_play_sessions SET revision = 'old', first_word_id = 'retired'");
  const other = await play("roman", 250);
  const c = await save({ ...other, playerToken: a.playerToken, nickname: "改名後" });
  expect(c.playerId).toBe(a.playerId);
  expect(c.weeklyBest).toEqual({ score: 3000, rank: 1, method: "kana", isThisScore: false });
  for (const patch of [
    { method: "roman" }, { playerToken: a.playerToken }, { nickname: "別名" }, { shareOnX: false },
    { submissionId: "b".repeat(32) }, { completedWords: 0 }, { durationMs: 60001 }, { wordLogs: [] },
  ]) expect((await request("v2/scores", { ...data, ...patch })).status).toBe(400);
  for (const age of [3959999, 3960000]) {
    now = monday + age;
    await pruneOpenSessions(db.d1, now);
    expect(await save(data)).toEqual({
      ...a, result: { ...a.result, personalBestDiff: 500 },
    });
  }
  now++;
  const sessions = db.sqlite.prepare("SELECT id, consumed FROM open_play_sessions ORDER BY started_at");
  const unavailable = async () => {
    const response = await request("v2/scores", data);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "result_unavailable" });
  };
  await unavailable();
  expect(sessions.all()).toEqual([{ id: data.sessionId, consumed: 1 }, { id: other.sessionId, consumed: 1 }]);
  await pruneOpenSessions(db.d1, now);
  expect(sessions.all()).toEqual([{ id: other.sessionId, consumed: 1 }]);
  await unavailable();
  expect(await board()).toMatchObject({
    weeklyTotalPlays: 2, weeklyTotalKeys: 550, weeklyTotalPlayers: 1, allTimeTotalPlayers: 1,
    weeklyRanking: [{ nickname: "改名後", method: "kana", score: 3000, memberId: a.playerId }],
  });
  expect(notices).toHaveBeenCalledOnce();
});

it("limits paused-form consent to all-time even after weekly notices resume", async () => {
  now = monday - 128000;
  config.weekly = false;
  const data = { ...await play("roman", 300), shareWeeklyOnX: false };
  const a = await save(data);
  config.weekly = true;
  expect((await save(data)).result.id).toBe(a.result.id);
  const next = await play("kana", 200);
  now = monday;
  const b = await save({ ...next, playerToken: a.playerToken, shareWeeklyOnX: false });
  expect(b.weeklyBest.isThisScore).toBe(true);
  expect(b.allTimeBest.isThisScore).toBe(false);
  expect(notices).toHaveBeenCalledOnce();
  expect(notices.mock.calls[0][0]).toMatchObject({ weekly: false, allTime: true, scoreId: a.result.id });
  for (const scope of [{ shareWeeklyOnX: false }, { shareWeeklyOnX: true }, {}]) {
    const entry = await save({ ...await play("kana", 100), ...scope });
    expect(notices).toHaveBeenLastCalledWith(expect.objectContaining({
      weekly: scope.shareWeeklyOnX !== false, allTime: true, scoreId: entry.result.id,
    }));
  }
});

it("uses the first saved time across Monday for both starts and retries", async () => {
  now = monday - 128000;
  const sunday = await play("roman", 300);
  const a = await save(sunday);
  const next = await play("kana", 300);
  now = monday;
  const b = await save({ ...next, playerToken: a.playerToken });
  expect(b.result).toMatchObject({ weekKey: "2026-W52", isPersonalBest: false });
  expect(b.weeklyBest).toMatchObject({ method: "kana", isThisScore: true });
  expect(b.allTimeBest).toMatchObject({ method: "roman", isThisScore: false });
  expect((await save(sunday)).result).toMatchObject({
    weekKey: "2026-W51", serverWeekKey: "2026-W52", isPersonalBest: false,
  });
  expect(await board()).toMatchObject({
    weeklyRanking: [{ method: "kana", score: 3000, achievedAt: monday }],
    allTimeRanking: [{ method: "roman", score: 3000 }], weeklyTotalKeys: 300, weeklyTotalPlays: 1,
    allTimeTotalKeys: 600, allTimeTotalPlayers: 1,
  });
  expect(notices).toHaveBeenCalledTimes(OPEN_WEEKLY_ENABLED ? 2 : 1);
  if (OPEN_WEEKLY_ENABLED) expect(notices.mock.calls[1][0]).toMatchObject({ weekly: true, allTime: false });
});

it("selects the earliest tied row with all its metrics, then replaces it on improvement", async () => {
  const first = await play("roman", 100);
  const second = await play("kana", 102, 1);
  const a = await save(first);
  const b = await save({ ...second, playerToken: a.playerToken, nickname: "改名" });
  expect(db.sqlite.prepare("SELECT method, created_at FROM open_scores ORDER BY rowid").all()).toEqual([
    { method: "roman", created_at: now }, { method: "kana", created_at: now },
  ]);
  expect(b.result).toMatchObject({ score: 1000, keysPerSec: 1.7, accuracy: 99, isPersonalBest: false });
  expect(b.weeklyBest).toEqual({ score: 1000, rank: 1, method: "roman", isThisScore: false });
  expect((await save(first)).result.isPersonalBest).toBe(false);
  expect((await board()).weeklyRanking[0]).toMatchObject({
    score: 1000, keysPerSec: 1.67, accuracy: 100, method: "roman", nickname: "改名",
  });
  expect(notices).toHaveBeenCalledOnce();
  const c = await save({ ...await play("kana", 101), playerToken: a.playerToken, shareOnX: false });
  expect(c.result).toMatchObject({ isPersonalBest: true, personalBestDiff: 10 });
  expect(c.weeklyBest).toMatchObject({ method: "kana", isThisScore: true });
  expect((await save(first)).weeklyBest).toMatchObject({ method: "kana", isThisScore: false });
  await save({ ...await play("roman", 500), nickname: "@name" });
  expect(notices).toHaveBeenCalledOnce();
  expect((await board()).weeklyTotalPlayers).toBe(2);
});

it.each([20, 21, 50, 51])("numbers all players, returns 50 and announces 20 (rank %i)", async rank => {
  for (let i = rank - 2; i >= 0; i--) {
    const id = "m" + String(i).padStart(3, "0");
    db.sqlite.prepare("INSERT INTO open_players VALUES (?,?,?,0,0)").run(id, "key-" + id, "打鍵組");
    db.sqlite.prepare(`INSERT INTO open_scores (id, player_id, topic, score, keys_per_sec, accuracy,
        correct_keys, miss_keys, completed_words, week_key, created_at)
      VALUES (?,?,'quantum',2000,3.33,100,200,0,5,?,?)`).run(id, id, getJstWeekKey(new Date(now)), now);
  }
  const a = await save(await play("kana", 150));
  expect(a.weeklyBest.rank).toBe(rank);
  expect(a.allTimeBest.rank).toBe(rank);
  const snapshot = await board();
  expect(snapshot.weeklyRanking).toHaveLength(Math.min(50, rank));
  expect(snapshot.allTimeRanking).toHaveLength(Math.min(50, rank));
  expect(snapshot.allTimeTotalPlayers).toBe(rank);
  expect(snapshot.allTimeRanking.some(entry => entry.memberId === a.playerId)).toBe(rank <= 50);
  expect(snapshot.allTimeRanking[0].memberId).toBe("m000");
  expect(snapshot.weeklyTotalPlayers).toBe(rank);
  expect(snapshot.weeklyRanking.some(entry => entry.memberId === a.playerId)).toBe(rank <= 50);
  expect(notices).toHaveBeenCalledTimes(rank <= 20 ? 1 : 0);
});

it("shares start and score limits with the old endpoint", async () => {
  for (let i = 0; i < 30; i++) {
    const res = i % 2 ? await request("sessions", {}) : await request("v2/sessions", begin(methods[(i / 2) % 2]));
    expect(res.status).toBe(200);
  }
  expect((await request("v2/sessions", begin("kana"))).status).toBe(429);
  for (let i = 0; i < 20; i++) {
    expect((await request(i % 2 ? "v2/scores" : "scores", {})).status).toBe(400);
  }
  expect((await request("v2/scores", {})).status).toBe(429);
});

it("migrates historical records in place and accepts a v1 session from before the migration", async () => {
  db.sqlite.exec("DROP TABLE open_scores; DROP TABLE open_play_sessions; DROP TABLE open_players;");
  db.sqlite.exec(readFileSync("drizzle/0005_open_rankings.sql", "utf8"));
  db.sqlite.exec(`INSERT INTO open_players VALUES ('old','old-player','以前',1,2);
    INSERT INTO open_scores VALUES ('win','quantum','old',100,0.17,100,10,0,1,'2026-W51',50);
    INSERT INTO open_play_sessions VALUES ('running','quantum',${now},${now + 360000},0);`);
  const row = () => db.sqlite.prepare("SELECT rowid, * FROM open_scores WHERE id = 'win'").get();
  const previous = row();
  db.sqlite.exec(readFileSync("drizzle/0016_open_input_method.sql", "utf8"));
  expect(row()).toEqual({ ...previous, method: "roman" });
  expect(() => db.sqlite.exec("UPDATE open_scores SET method = 'type'")).toThrow();
  expect((await board()).allTimeRanking[0]).toMatchObject({ method: "roman", score: 100 });
  now += 63000;
  const legacy = {
    sessionId: "running", nickname: "以前", playerToken: "old-player", submissionId: "b".repeat(32),
    durationMs: 60000, correctKeys: 1, missKeys: 0, completedWords: 0,
    wordLogs: [{ wordId: quantum[0].id, completedAtMs: 60000, completed: false, correctKeys: 1, missKeys: 0 }],
  };
  const send = () => ok<{ playerId: string; ranking: OpenRankingResponse }>(request("scores", legacy));
  env.OPEN_V2_PAUSED = "1";
  expect((await send()).ranking.weeklyRanking[0].method).toBe("roman");
  now = monday + 3960000;
  expect((await send()).playerId).toBe("old");
  expect((await board()).weeklyTotalPlays).toBe(1);
  expect(notices).not.toHaveBeenCalled();
});

it("recovers a competing commit that wins immediately before conditional expiry", async () => {
  const data = await play("kana", 10);
  // The retry read "unused". Another Worker commits on the deadline
  // before this request attempts to close the now-expired session.
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let saved: OpenReceipt | undefined;
  now = monday + 360000;
  vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, payload) => {
    saved = await save(data);
    now++;
    return digest(algorithm, payload);
  });
  const recovered = await save(data);
  expect(recovered).toEqual(saved);
  expect((await board()).weeklyTotalPlays).toBe(1);
  expect(notices).toHaveBeenCalledOnce();
});

it("accepts the same 60-second log at 55 seconds only on v1", async () => {
  const old = await ok<OpenSession>(request("sessions", {}));
  const data = await play("roman", 1);
  const { method: _, ...legacy } = data;
  const submitLegacy = () => request("scores", { ...legacy, sessionId: old.sessionId });
  now = monday + 54_999;
  const early = await submitLegacy();
  expect(early.status).toBe(400);
  expect(await early.json()).toMatchObject({ error: "経過時間が不整合のためスコアを拒否しました" });
  now++;
  expect((await ok<OpenScoreSubmitResponse>(submitLegacy())).result).toMatchObject({ correctKeys: 1, score: 10 });
  await expectRejected(data, "60秒間の記録だけを登録できます");
  now = monday + 60_000;
  expect((await save(data)).result).toMatchObject({ correctKeys: 1, score: 10 });
});

it.each(methods)("rejects incomplete times for %s on v2", async method => {
  const data = await play(method, 1);
  for (const durationMs of [5000, 59999, 60001]) {
    const wordLogs = [{ ...data.wordLogs[0], completedAtMs: durationMs }];
    await expectRejected({ ...data, durationMs, wordLogs }, "60秒間の記録だけを登録できます");
  }
  const wordLogs = [{ ...data.wordLogs[0], completedAtMs: 60001 }];
  await expectRejected({ ...data, wordLogs }, "60秒間の記録だけを登録できます");
  now = monday + 59999;
  await expectRejected(data, "60秒間の記録だけを登録できます");
  now++;
  expect((await save(data)).result.correctKeys).toBe(1);
});

it("rechecks the registration clock after the asynchronous submission lookup", async () => {
  const data = await play("kana", 100);
  now = monday + 360000;
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, payload) => {
    const value = await digest(algorithm, payload);
    now++;
    return value;
  });
  expect(await (await request("v2/scores", data)).json()).toMatchObject({ code: "session_expired" });
  expect((await board()).weeklyTotalPlays).toBe(0);
  expect(notices).not.toHaveBeenCalled();
});

it("enforces the shared 3000-miss boundary including a low but positive score", async () => {
  const data = await play("kana", 100, 3000);
  expect((await request("v2/scores", { ...data, missKeys: 3001 })).status).toBe(400);
  expect((await save(data)).result).toMatchObject({ score: 1, missKeys: 3000 });
});

it("uses the DB clock for a Sunday request that is first saved on Monday", async () => {
  now = monday - 63001;
  const data = await play("kana", 15);
  const batch = db.d1.batch.bind(db.d1);
  vi.spyOn(db.d1, "batch").mockImplementationOnce(statements => {
    now++;
    return batch(statements);
  });
  const saved = await save(data);
  expect(saved.result.weekKey).toBe("2026-W52");
  expect((await board()).weeklyRanking[0].achievedAt).toBe(monday);
  expect(notices.mock.calls[0][0].updatedAt).toBe(monday);
  expect(await save(data)).toEqual(saved);
});

it("closes an expired queued write without creating a player", async () => {
  const data = await play("kana", 20);
  now = monday + 360000;
  const batch = db.d1.batch.bind(db.d1);
  vi.spyOn(db.d1, "batch").mockImplementationOnce(statements => {
    now++;
    return batch(statements);
  });
  expect(await (await request("v2/scores", data)).json()).toMatchObject({ code: "session_expired" });
  expect(db.sqlite.prepare("SELECT * FROM open_players").get()).toBeUndefined();
  expect(db.sqlite.prepare("SELECT * FROM open_play_sessions").get()).toBeUndefined();
  expect((await board()).weeklyTotalPlays).toBe(0);
  expect(notices).not.toHaveBeenCalled();
});

it("uses the same week and snapshot when a ranking read waits until Monday", async () => {
  now = monday - 63001;
  const data = await play("kana", 20);
  const batch = db.d1.batch.bind(db.d1);
  vi.spyOn(db.d1, "batch").mockImplementationOnce(async statements => {
    now++;
    await save(data);
    return batch(statements);
  });
  const snapshot = await board();
  expect(snapshot).toMatchObject({
    weekKey: "2026-W52", weeklyTotalPlayers: 1, weeklyTotalPlays: 1, weeklyTotalKeys: 20, allTimeTotalPlayers: 1,
  });
  expect(snapshot.weeklyRanking).toEqual(snapshot.allTimeRanking);
  expect(snapshot.weeklyRanking[0].achievedAt).toBe(monday);
});

it("initializes missing public tables and assigns a new identity to an unknown token", async () => {
  db.sqlite.exec("DROP TABLE open_scores; DROP TABLE open_play_sessions; DROP TABLE open_players;");
  expect((await board()).weeklyTotalPlayers).toBe(0);
  const first = await save(await play("roman", 30));
  const other = await save({ ...await play("kana", 40), playerToken: "unknown-token" });
  expect(other.playerToken).not.toBe("unknown-token");
  expect(other.playerId).not.toBe(first.playerId);
  expect((await board()).weeklyRanking.map(r => r.method)).toEqual(["kana", "roman"]);
});

it("recovers a score committed by the old Worker before migration without regrading or announcing", async () => {
  // Pre-v2 normalized body, in the field order used by the old /scores handler.
  const old = {
    nickname: "旧部員", shareOnX: true, sessionId: "v1", submissionId: "e".repeat(32),
    durationMs: 60000, correctKeys: 10, missKeys: 0, completedWords: 1,
    wordLogs: [{ wordId: "retired", completedAtMs: 1000, correctKeys: 10, missKeys: 0, completed: true }],
  };
  const id = await sha256Base64Url(JSON.stringify(["open", "quantum", old]));
  db.sqlite.exec("DROP TABLE open_scores; DROP TABLE open_play_sessions; DROP TABLE open_players;");
  db.sqlite.exec(readFileSync("drizzle/0005_open_rankings.sql", "utf8"));
  db.sqlite.exec("INSERT INTO open_players VALUES ('p','v1-token','新しい名前',1,2)");
  db.sqlite.prepare("INSERT INTO open_play_sessions VALUES ('v1','quantum',?,?,1)").run(now, now + 360000);
  db.sqlite.prepare("INSERT INTO open_scores VALUES (?,'quantum','p',100,0.17,100,10,0,1,'2026-W52',?)")
    .run(id, now + 63000);
  db.sqlite.exec(readFileSync("drizzle/0016_open_input_method.sql", "utf8"));
  now += 3960000;
  expect(await ok(request("scores", old))).toMatchObject({
    playerId: "p", playerToken: "v1-token", result: { id, score: 100 },
    ranking: { weeklyTotalPlays: 1, weeklyRanking: [{ method: "roman", nickname: "新しい名前" }] },
  });
  expect(notices).not.toHaveBeenCalled();
});

it("creates just one player and respects the winning publication choice for competing submissions", async () => {
  const first = await play("kana", 100);
  const second = { ...first, nickname: "番付のみ", shareOnX: false, submissionId: "f".repeat(32) };
  const requests = [first, second];
  const responses = await Promise.all(requests.map(body => request("v2/scores", body)));
  expect(responses.map(r => r.status).sort()).toEqual([200, 400]);
  const winner = requests[responses.findIndex(r => r.ok)];
  expect(db.sqlite.prepare("SELECT nickname FROM open_players").all()).toEqual([{ nickname: winner.nickname }]);
  expect((await board()).weeklyTotalPlays).toBe(1);
  expect(notices).toHaveBeenCalledTimes(winner.shareOnX ? 1 : 0);
});

it.each([-1, 1])("uses the D1 week for both the receipt and the table when clocks differ by %i ms", async offset => {
  // The two clocks straddle Monday midnight without advancing during the request.
  now = monday - 63000 - (offset > 0 ? 1 : 0);
  const data = await play("kana", 20);
  db.sqlite.function("unixepoch", _precision => (now + offset) / 1000);
  const week = offset > 0 ? "2026-W52" : "2026-W51";
  expect((await board()).weekKey).toBe(week);
  const saved = await save(data);
  expect(saved.result).toMatchObject({ weekKey: week, serverWeekKey: week });
  expect(await save(data)).toEqual(saved);
  const snapshot = await board();
  expect(snapshot).toMatchObject({ weekKey: week, weeklyTotalPlayers: 1, weeklyTotalPlays: 1, allTimeTotalPlayers: 1 });
  expect(snapshot.weeklyRanking).toEqual(snapshot.allTimeRanking);
  expect(snapshot.weeklyRanking[0].achievedAt).toBe(now + offset);
});
