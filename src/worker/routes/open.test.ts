import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_WEEKLY_ENABLED, CHALLENGE_IDS, type ChallengeId } from "../../shared/challenges";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import { getJstWeekKey } from "../../shared/scoring";
import { JapaneseTypingEngine, estimateKeystrokeBounds } from "../../shared/typing-engine";
import type { OpenRankingResponse, OpenScoreSubmitResponse } from "../../shared/types";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import type { AppBindings } from "../lib/env";
import { clearRateLimits } from "../lib/rate-limit";
import { pruneOpenSessions } from "./open";

const origin = "https://dakenbu.example";
const BASE_TIME = Date.parse("2026-12-14T10:00:00+09:00");

let db: ReturnType<typeof createTestD1>;
let env: AppBindings;
let execCtx: ExecutionContext;
let currentNow: number;

function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", origin);
  if (!headers.has("Content-Type") && init.method && init.method !== "GET") {
    headers.set("Content-Type", "application/json");
  }
  const req = new Request(`${origin}${path}`, { ...init, headers });
  return worker.fetch(req, env, execCtx);
}

function buildValidWordLogs(topic: ChallengeId, count: number, missPerWord = 0) {
  const words = CHALLENGE_WORDS[topic].slice(0, count);
  let totalCorrect = 0;
  let totalMiss = 0;
  const wordLogs = words.map((w, idx) => {
    const bounds = estimateKeystrokeBounds(w.reading);
    totalCorrect += bounds.min;
    totalMiss += missPerWord;
    return {
      wordId: w.id,
      completedAtMs: Math.min(59_500, (idx + 1) * 2000),
      correctKeys: bounds.min,
      missKeys: missPerWord,
      completed: true,
    };
  });
  return { wordLogs, totalCorrect, totalMiss, completedWords: words.length };
}

beforeEach(() => {
  clearRateLimits();
  db = createTestD1();
  env = {
    DB: db.d1,
    APP_URL: origin,
    SESSION_SECRET: "test-session-secret-0123456789abcdef",
    WEBHOOK_ENCRYPTION_KEY: "test-webhook-encryption-key-0123456789",
  } as unknown as AppBindings;
  execCtx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  currentNow = BASE_TIME;
  vi.spyOn(Date, "now").mockImplementation(() => currentNow);
});

afterEach(() => {
  db.sqlite.close();
  vi.restoreAllMocks();
});

describe("Open challenge public rankings (/api/open/*)", () => {
  it.each(CHALLENGE_IDS)("validates and ranks %s independently", async topic => {
    const path = `/api/open/${topic}`;
    const start = await apiFetch(path + "/sessions", { method: "POST", body: "{}" });
    expect(start.status).toBe(200);
    const { sessionId } = await start.json() as { sessionId: string };
    currentNow += 60_500;
    const run = buildValidWordLogs(topic, 1);
    const posted = await apiFetch(path + "/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "テスト", sessionId, durationMs: 60_000, correctKeys: run.totalCorrect,
        missKeys: 0, completedWords: run.completedWords, wordLogs: run.wordLogs,
      }),
    });
    expect(posted.status).toBe(200);
    for (const id of CHALLENGE_IDS) {
      const response = await apiFetch(`/api/open/${id}/ranking`);
      expect(await response.json()).toMatchObject({ topic: id, allTimeTotalPlayers: id === topic ? 1 : 0 });
    }
  });

  it.each([
    ["磁場を反転する", "じじょうをはんてんする"],
    ["電場はどちら向き", "でんじょうはどちらむき"],
    ["昨日の図が出ない", "さくじつのずがでない"],
  ])("keeps ranked key counts within the original reading of %s", async (display, unwanted) => {
    const word = CHALLENGE_WORDS.physics.find(item => item.display === display)!;
    const { sessionId } = await (await apiFetch("/api/open/physics/sessions", {
      method: "POST", body: "{}",
    })).json() as { sessionId: string };
    currentNow += 60_000;
    const submit = (correctKeys: number) => apiFetch("/api/open/physics/scores", {
      method: "POST", body: JSON.stringify({
        sessionId, nickname: "テスト", durationMs: 60_000, correctKeys, missKeys: 0, completedWords: 1,
        wordLogs: [{ wordId: word.id, completedAtMs: 3000, correctKeys, missKeys: 0, completed: true }],
      }),
    });
    const original = estimateKeystrokeBounds(word.reading);
    const alternate = estimateKeystrokeBounds(unwanted);
    expect(alternate.max).toBeGreaterThan(original.max);
    expect((await submit(alternate.max)).status).toBe(400);
    expect((await submit(original.max)).status).toBe(200);
  });

  it("checks the gap between cho and tilyo only when a prompt is complete", async () => {
    const word = CHALLENGE_WORDS.physics.find(item => item.display === "チョークが折れた")!;
    const { sessionId } = await (await apiFetch("/api/open/physics/sessions", {
      method: "POST", body: "{}",
    })).json() as { sessionId: string };
    currentNow += 60_000;
    const submit = (completed: boolean) => apiFetch("/api/open/physics/scores", {
      method: "POST", body: JSON.stringify({
        sessionId, nickname: "テスト", durationMs: 60_000, correctKeys: 27, missKeys: 0,
        completedWords: completed ? 2 : 1,
        wordLogs: [
          { wordId: word.id, completedAtMs: 3000, correctKeys: 13, missKeys: 0, completed: true },
          { wordId: word.id, completedAtMs: 60_000, correctKeys: 14, missKeys: 0, completed },
        ],
      }),
    });
    expect((await submit(true)).status).toBe(400);
    expect((await submit(false)).status).toBe(200);
  });

  it("returns 404 for unknown topics", async () => {
    const r1 = await apiFetch("/api/open/unknown/ranking");
    expect(r1.status).toBe(404);

    const r2 = await apiFetch("/api/open/unknown/sessions", { method: "POST", body: "{}" });
    expect(r2.status).toBe(404);
  });

  it("enforces session limits across isolate restarts", async () => {
    for (let i = 0; i < 30; i++) {
      const res = await apiFetch("/api/open/quantum/sessions", {
        method: "POST", body: "{}",
      });
      expect(res.status).toBe(200);
    }
    clearRateLimits();
    const blocked = await apiFetch("/api/open/quantum/sessions", {
      method: "POST", body: "{}",
    });
    expect(blocked.status).toBe(429);
    const count = db.sqlite.prepare("SELECT COUNT(*) AS count FROM open_play_sessions")
      .get() as { count: number };
    expect(count.count).toBe(30);
  });

  it("returns the top 50 and accurate counts after many repeat plays", async () => {
    const weekKey = getJstWeekKey(new Date(BASE_TIME));
    const player = db.sqlite.prepare(`INSERT INTO open_players
      (id, player_token, nickname, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`);
    const score = db.sqlite.prepare(`INSERT INTO open_scores
      (id, topic, player_id, score, keys_per_sec, accuracy, correct_keys,
       miss_keys, completed_words, week_key, created_at)
      VALUES (?, 'quantum', ?, ?, 1, 1, 10, 0, 1, ?, ?)`);
    for (let i = 0; i < 55; i++) {
      const id = `player-${i}`;
      player.run(id, `token-${i}`, `選手${i}`, BASE_TIME, BASE_TIME);
      score.run(`score-${i}-a`, id, i + 1, weekKey, BASE_TIME);
      score.run(`score-${i}-b`, id, i, weekKey, BASE_TIME + 1);
    }
    const res = await apiFetch("/api/open/quantum/ranking");
    expect(res.status).toBe(200);
    const ranking = await res.json() as OpenRankingResponse;
    expect(ranking.weeklyRanking).toHaveLength(50);
    expect(ranking.allTimeRanking).toHaveLength(50);
    expect(ranking.weeklyRanking[0].score).toBe(55);
    expect(ranking.weeklyTotalPlayers).toBe(55);
    expect(ranking.allTimeTotalPlayers).toBe(55);
    expect(ranking.weeklyTotalPlays).toBe(110);
    expect(ranking.weeklyTotalKeys).toBe(1100);
    expect(ranking.allTimeTotalKeys).toBe(1100);
  });

  it("returns the actual rank for a new player below the displayed top 50", async () => {
    const notify = vi.fn(async () => {});
    env.onOpenRankingUpdate = notify;
    const weekKey = getJstWeekKey(new Date(BASE_TIME));
    const insertPlayer = db.sqlite.prepare(`INSERT INTO open_players
      (id, player_token, nickname, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`);
    const insertScore = db.sqlite.prepare(`INSERT INTO open_scores
      (id, topic, player_id, score, keys_per_sec, accuracy, correct_keys,
       miss_keys, completed_words, week_key, created_at)
      VALUES (?, 'quantum', ?, ?, 1, 1, 10, 0, 1, ?, ?)`);
    for (let i = 0; i < 55; i++) {
      const id = `ahead-${i}`;
      insertPlayer.run(id, `token-ahead-${i}`, `先行者${i}`, BASE_TIME, BASE_TIME);
      insertScore.run(`score-ahead-${i}`, id, 1000 + i, weekKey, BASE_TIME);
    }

    const session = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    expect(session.status).toBe(200);
    const { sessionId } = await session.json() as { sessionId: string };
    currentNow += 60_500;
    const run = buildValidWordLogs("quantum", 5);
    const submission = await apiFetch("/api/open/quantum/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "表示外の選手", shareOnX: true, sessionId, durationMs: 60_000,
        correctKeys: run.totalCorrect, missKeys: 0,
        completedWords: run.completedWords, wordLogs: run.wordLogs,
      }),
    });
    expect(submission.status).toBe(200);
    const result = await submission.json() as OpenScoreSubmitResponse;
    expect(result.result.weeklyRank).toBe(56);
    expect(result.result.allTimeRank).toBe(56);
    expect(result.ranking.weeklyRanking).toHaveLength(50);
    expect(result.ranking.weeklyTotalPlayers).toBe(56);
    expect(result.ranking.weeklyRanking.some((entry) => entry.nickname === "表示外の選手")).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });

  it("notifies once for the displayed record, never for ties, worse scores, reads or replays", async () => {
    const notify = vi.fn(async () => {});
    env.onOpenRankingUpdate = notify;
    let playerToken: string | undefined;
    async function submit(count: number, shareOnX = true) {
      const session = await apiFetch("/api/open/physics/sessions", { method: "POST", body: "{}" });
      const { sessionId } = await session.json() as { sessionId: string };
      currentNow += 60_500;
      const run = buildValidWordLogs("physics", count);
      const body = JSON.stringify({
        playerToken, sessionId, nickname: "テスト", shareOnX, durationMs: 60000, wordLogs: run.wordLogs,
        correctKeys: run.totalCorrect, missKeys: 0, completedWords: count,
      });
      const response = await apiFetch("/api/open/physics/scores", { method: "POST", body });
      expect(response.status).toBe(200);
      playerToken = (await response.json() as OpenScoreSubmitResponse).playerToken;
      return body;
    }
    const body = await submit(10);
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      topic: "physics", updatedAt: currentNow, weekly: OPEN_WEEKLY_ENABLED, allTime: true, nickname: "テスト", scoreId: expect.any(String),
    });
    expect((await apiFetch("/api/open/physics/scores", { method: "POST", body })).status).toBe(400);
    await apiFetch("/api/open/physics/ranking");
    await submit(10);
    await submit(3);
    // A personal best on the same player token must honor the new board-only selection.
    await submit(11, false);
    expect(notify).toHaveBeenCalledTimes(1);
    await submit(12);
    expect(notify).toHaveBeenCalledTimes(2);
    currentNow += 7 * 86_400_000;
    await submit(4);
    if (OPEN_WEEKLY_ENABLED) expect(notify).toHaveBeenLastCalledWith({
      topic: "physics", updatedAt: currentNow, weekly: true, allTime: false, nickname: "テスト", scoreId: expect.any(String),
    });
    expect(notify).toHaveBeenCalledTimes(OPEN_WEEKLY_ENABLED ? 3 : 2);
  });

  it.each([
    [19, 0, true, true],
    [19, 1, true, false],
    [20, 0, false, false],
  ] as const)("uses the top 20 separately from the visible 50 (%i this week, %i earlier)", async (recent, earlier, inWeeklyTop, allTime) => {
    const weekly = OPEN_WEEKLY_ENABLED && inWeeklyTop;
    const notify = vi.fn(async () => {});
    env.onOpenRankingUpdate = notify;
    const player = db.sqlite.prepare("INSERT INTO open_players VALUES (?,?,?,0,0)");
    const score = db.sqlite.prepare(`INSERT INTO open_scores
      (id,topic,player_id,score,keys_per_sec,accuracy,correct_keys,miss_keys,completed_words,week_key,created_at)
      VALUES (?,'quantum',?,4000,7,100,400,0,20,?,?)`);
    for (let index = 0; index < recent + earlier; index++) {
      const id = "ahead-" + index;
      const time = BASE_TIME - (index < recent ? 0 : 7 * 86_400_000);
      player.run(id, "token-" + id, id);
      score.run("score-" + id, id, getJstWeekKey(new Date(time)), time);
    }
    const s = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    const { sessionId } = await s.json() as { sessionId: string };
    currentNow += 60_500;
    const run = buildValidWordLogs("quantum", 5);
    const response = await apiFetch("/api/open/quantum/scores", { method: "POST",
      body: JSON.stringify({
        sessionId, nickname: "テスト", shareOnX: true, durationMs: 60000, wordLogs: run.wordLogs,
        correctKeys: run.totalCorrect, missKeys: 0, completedWords: 5,
      }),
    });
    expect(response.status).toBe(200);
    const { ranking, result } = await response.json() as OpenScoreSubmitResponse;
    expect(ranking.weeklyRanking.at(-1)?.rank).toBe(recent + 1);
    expect(ranking.allTimeRanking.at(-1)?.rank).toBe(recent + earlier + 1);
    if (weekly || allTime) {
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        topic: "quantum", updatedAt: currentNow, weekly, allTime, nickname: "テスト", scoreId: result.id,
      });
    } else {
      expect(notify).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["旧画面", undefined], ["番付のみ", false], ["@handle", true], ["＃追加タグ", true],
    ["長い名前.example", true], ["不可視\u202E文字", true], ["123-4567-8901", true],
  ] as const)("keeps a valid score local when X publication is unavailable for %s", async (nickname, shareOnX) => {
    const notify = vi.fn(async () => {});
    env.onOpenRankingUpdate = notify;
    const res = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    const { sessionId } = await res.json() as { sessionId: string };
    currentNow += 60_500;
    const run = buildValidWordLogs("quantum", 3);
    const response = await apiFetch("/api/open/quantum/scores", { method: "POST",
      body: JSON.stringify({ sessionId, nickname, shareOnX, durationMs: 60000, wordLogs: run.wordLogs,
        correctKeys: run.totalCorrect, missKeys: 0, completedWords: 3 }),
    });
    expect(response.status).toBe(200);
    expect((await response.json() as OpenScoreSubmitResponse).ranking.weeklyRanking[0].nickname).toBe(nickname);
    expect(notify).not.toHaveBeenCalled();
  });

  it("saves and returns the public score even when the background hook fails", async () => {
    const pending: Promise<unknown>[] = [];
    execCtx.waitUntil = promise => { pending.push(promise); };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    env.onOpenRankingUpdate = () => { throw new Error("notification detail"); };
    const s = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    const { sessionId } = await s.json() as { sessionId: string };
    currentNow += 60_500;
    const run = buildValidWordLogs("quantum", 4);
    const response = await apiFetch("/api/open/quantum/scores", { method: "POST",
      body: JSON.stringify({
        sessionId, nickname: "テスト", shareOnX: true, durationMs: 60000, wordLogs: run.wordLogs,
        correctKeys: run.totalCorrect, missKeys: 0, completedWords: 4,
      }),
    });
    expect(response.status).toBe(200);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(log).toHaveBeenCalledExactlyOnceWith("open_ranking_notification_failed");
    expect((await response.json() as OpenScoreSubmitResponse).ranking.weeklyRanking).toHaveLength(1);
  });

  it("supports login-free score submission, personal best updates, weekly/all-time ranking, and no token leakage", async () => {
    // Initially empty ranking
    const initialRes = await apiFetch("/api/open/quantum/ranking");
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as OpenRankingResponse;
    expect(initial.weeklyRanking).toEqual([]);
    expect(initial.allTimeRanking).toEqual([]);

    // Player A starts session and plays 10 words
    const s1Res = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    expect(s1Res.status).toBe(200);
    const { sessionId: s1 } = (await s1Res.json()) as { sessionId: string };

    currentNow += 60_500;
    const runA1 = buildValidWordLogs("quantum", 10, 0);
    const subA1Res = await apiFetch("/api/open/quantum/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "量子猫",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: runA1.totalCorrect,
        missKeys: runA1.totalMiss,
        completedWords: runA1.completedWords,
        wordLogs: runA1.wordLogs,
      }),
    });
    expect(subA1Res.status).toBe(200);
    const subA1 = (await subA1Res.json()) as OpenScoreSubmitResponse;
    expect(subA1.playerToken).toBeTruthy();
    expect(subA1.result.weeklyRank).toBe(1);
    expect(subA1.result.allTimeRank).toBe(1);
    expect(subA1.result.isPersonalBest).toBe(true);
    expect(subA1.result.personalBestDiff).toBeNull();
    expect(subA1.result.isNewWeeklyLeader).toBe(true);
    expect(subA1.ranking.weeklyTotalPlayers).toBe(1);
    expect(subA1.ranking.weeklyRanking[0].nickname).toBe("量子猫");

    // Replaying the same session must fail
    const replayRes = await apiFetch("/api/open/quantum/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "量子猫",
        playerToken: subA1.playerToken,
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: runA1.totalCorrect,
        missKeys: runA1.totalMiss,
        completedWords: runA1.completedWords,
        wordLogs: runA1.wordLogs,
      }),
    });
    expect(replayRes.status).toBe(400);

    // Player B scores higher -> takes #1
    const s2Res = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    const { sessionId: s2 } = (await s2Res.json()) as { sessionId: string };
    currentNow += 61_000;
    const runB = buildValidWordLogs("quantum", 15, 0);
    const subBRes = await apiFetch("/api/open/quantum/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "波動関数",
        sessionId: s2,
        durationMs: 60_000,
        correctKeys: runB.totalCorrect,
        missKeys: runB.totalMiss,
        completedWords: runB.completedWords,
        wordLogs: runB.wordLogs,
      }),
    });
    expect(subBRes.status).toBe(200);
    const subB = (await subBRes.json()) as OpenScoreSubmitResponse;
    expect(subB.result.weeklyRank).toBe(1);
    expect(subB.result.isNewWeeklyLeader).toBe(true);
    expect(subB.ranking.weeklyTotalPlayers).toBe(2);

    // Player A improves with same playerToken and updates nickname -> deduplicated, takes #1
    const s3Res = await apiFetch("/api/open/quantum/sessions", { method: "POST", body: "{}" });
    const { sessionId: s3 } = (await s3Res.json()) as { sessionId: string };
    currentNow += 61_000;
    const runA2 = buildValidWordLogs("quantum", 20, 0);
    const subA2Res = await apiFetch("/api/open/quantum/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "量子猫（改）",
        playerToken: subA1.playerToken,
        sessionId: s3,
        durationMs: 60_000,
        correctKeys: runA2.totalCorrect,
        missKeys: runA2.totalMiss,
        completedWords: runA2.completedWords,
        wordLogs: runA2.wordLogs,
      }),
    });
    expect(subA2Res.status).toBe(200);
    const subA2 = (await subA2Res.json()) as OpenScoreSubmitResponse;
    expect(subA2.playerId).toBe(subA1.playerId);
    expect(subA2.result.weeklyRank).toBe(1);
    expect(subA2.result.isPersonalBest).toBe(true);
    expect(subA2.result.personalBestDiff).toBeGreaterThan(0);
    expect(subA2.result.isNewWeeklyLeader).toBe(true);
    expect(subA2.ranking.weeklyTotalPlayers).toBe(2);
    expect(subA2.ranking.weeklyRanking.map((r) => r.nickname)).toEqual(["量子猫（改）", "波動関数"]);

    // Next week: weekly ranking resets while all-time ranking keeps both players
    currentNow += 8 * 24 * 60 * 60 * 1000;
    const nextWeekRes = await apiFetch("/api/open/quantum/ranking");
    expect(nextWeekRes.status).toBe(200);
    const nextWeekText = await nextWeekRes.text();
    expect(nextWeekText).not.toContain(subA1.playerToken);
    expect(nextWeekText).not.toContain(subB.playerToken);
    const nextWeek = JSON.parse(nextWeekText) as OpenRankingResponse;
    expect(nextWeek.weeklyRanking).toEqual([]);
    expect(nextWeek.allTimeRanking).toHaveLength(2);
    expect(nextWeek.allTimeRanking[0].nickname).toBe("量子猫（改）");
  });

  it("enforces anti-cheat checks (wall-clock time, cross-topic words, keystroke bounds, empty score, expiry)", async () => {
    const s1Res = await apiFetch("/api/open/physics/sessions", { method: "POST", body: "{}" });
    const { sessionId: s1 } = (await s1Res.json()) as { sessionId: string };

    // 1. Too fast (< 55s elapsed)
    currentNow += 10_000;
    const runP = buildValidWordLogs("physics", 5, 0);
    const fastRes = await apiFetch("/api/open/physics/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "はやい人",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: runP.totalCorrect,
        missKeys: 0,
        completedWords: runP.completedWords,
        wordLogs: runP.wordLogs,
      }),
    });
    expect(fastRes.status).toBe(400);

    // 2. Cross-topic wordId (quantum word submitted to physics)
    currentNow += 52_000; // total 62s
    const runQ = buildValidWordLogs("quantum", 5, 0);
    const crossRes = await apiFetch("/api/open/physics/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "別トピック",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: runQ.totalCorrect,
        missKeys: 0,
        completedWords: runQ.completedWords,
        wordLogs: runQ.wordLogs,
      }),
    });
    expect(crossRes.status).toBe(400);

    // 3. Zero-score submission rejected
    const zeroRes = await apiFetch("/api/open/physics/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "無入力",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: 0,
        missKeys: 0,
        completedWords: 0,
        wordLogs: [],
      }),
    });
    expect(zeroRes.status).toBe(400);

    // 4. Out-of-bounds keystrokes rejected
    const badLogs = [
      { wordId: CHALLENGE_WORDS.physics[0].id, completedAtMs: 5000, correctKeys: 999, missKeys: 0, completed: true },
    ];
    const boundsRes = await apiFetch("/api/open/physics/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "改ざん",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: 999,
        missKeys: 0,
        completedWords: 1,
        wordLogs: badLogs,
      }),
    });
    expect(boundsRes.status).toBe(400);

    // 5. Expired session rejected (> 60s + 300s)
    currentNow += 400_000;
    const expiredRes = await apiFetch("/api/open/physics/scores", {
      method: "POST",
      body: JSON.stringify({
        nickname: "遅すぎた人",
        sessionId: s1,
        durationMs: 60_000,
        correctKeys: runP.totalCorrect,
        missKeys: 0,
        completedWords: runP.completedWords,
        wordLogs: runP.wordLogs,
      }),
    });
    expect(expiredRes.status).toBe(400);
    expect(await expiredRes.json()).toMatchObject({ code: "session_expired" });
    expect(db.sqlite.prepare("SELECT id FROM open_play_sessions").all()).toEqual([]);
  });

  it("prunes sessions only after the full hour following expiry", async () => {
    const insert = db.sqlite.prepare(`INSERT INTO open_play_sessions (id, topic, started_at, expires_at)
      VALUES (?, 'physics', ?, ?)`);
    for (const [id, age] of [["recent", 3_599_999], ["boundary", 3_600_000], ["older", 3_600_001]] as const) {
      const expires = currentNow - age;
      insert.run(id, expires - 360_000, expires);
    }
    const sessions = db.sqlite.prepare("SELECT id FROM open_play_sessions ORDER BY expires_at DESC");
    expect(sessions.all()).toEqual([{ id: "recent" }, { id: "boundary" }, { id: "older" }]);
    await pruneOpenSessions(db.d1, currentNow);
    expect(sessions.all()).toEqual([{ id: "recent" }, { id: "boundary" }]);
  });

  it("self-heals when 0005_open_rankings migration has not been applied and allows localhost dev Origin", async () => {
    // Drop open tables to simulate an unmigrated D1 database
    db.sqlite.exec("DROP TABLE open_scores; DROP TABLE open_play_sessions; DROP TABLE open_players;");

    const localEnv = {
      ...env,
      APP_URL: "https://typing.example.org",
    } as unknown as AppBindings;

    // Cross-origin request to localhost is still blocked
    const evilReq = new Request("http://localhost:5173/api/open/quantum/sessions", {
      method: "POST",
      headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
      body: "{}",
    });
    const evilRes = await worker.fetch(evilReq, localEnv, execCtx);
    expect(evilRes.status).toBe(403);

    // Same-origin localhost request succeeds even when APP_URL is production URL
    const localSessionReq = new Request("http://localhost:5173/api/open/quantum/sessions", {
      method: "POST",
      headers: { Origin: "http://localhost:5173", "Content-Type": "application/json" },
      body: "{}",
    });
    const localSessionRes = await worker.fetch(localSessionReq, localEnv, execCtx);
    expect(localSessionRes.status).toBe(200);
    const { sessionId } = (await localSessionRes.json()) as { sessionId: string };
    expect(sessionId).toBeTruthy();

    // Every challenge word typed through JapaneseTypingEngine satisfies estimateKeystrokeBounds
    for (const topic of CHALLENGE_IDS) {
      for (const word of CHALLENGE_WORDS[topic]) {
        const eng = new JapaneseTypingEngine(word.reading);
        const guide = eng.getDisplayState().remainingRomaji;
        let keys = 0;
        for (const ch of guide) {
          expect(eng.inputKey(ch).accepted, word.id).toBe(true);
          keys += 1;
        }
        const bounds = estimateKeystrokeBounds(word.reading);
        expect(keys, word.id).toBeGreaterThanOrEqual(bounds.min);
        expect(keys, word.id).toBeLessThanOrEqual(bounds.max);
      }
    }
  });
});

describe("atomic public score registration", () => {
  async function newRun(playerToken?: string) {
    const response = await apiFetch("/api/open/physics/sessions", { method: "POST", body: "{}" });
    const { sessionId } = await response.json() as { sessionId: string };
    currentNow += 60_000;
    const run = buildValidWordLogs("physics", 3);
    const payload = {
      sessionId, playerToken, nickname: "テスト", shareOnX: true, submissionId: "a".repeat(32),
      durationMs: 60_000, wordLogs: run.wordLogs, correctKeys: run.totalCorrect, missKeys: 0, completedWords: 3,
    };
    return (change = {}) => apiFetch("/api/open/physics/scores", {
      method: "POST", body: JSON.stringify({ ...payload, ...change }),
    });
  }

  it.each([false, true])("rolls back the player write, score and session together (existing: %s)", async existing => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    if (existing) db.sqlite.exec("INSERT INTO open_players VALUES ('p','existing-token','old',0,0)");
    const submit = await newRun(existing ? "existing-token" : undefined);
    db.sqlite.exec("CREATE TRIGGER reject_score BEFORE INSERT ON open_scores BEGIN SELECT RAISE(ABORT,'test'); END");
    expect((await submit()).status).toBe(500);
    expect(db.sqlite.prepare("SELECT nickname FROM open_players").all()).toEqual(existing ? [{ nickname: "old" }] : []);
    expect(db.sqlite.prepare("SELECT consumed FROM open_play_sessions").get()?.consumed).toBe(0);
    db.sqlite.exec("DROP TRIGGER reject_score");
    expect((await submit()).status).toBe(200);
    expect(db.sqlite.prepare("SELECT nickname FROM open_players").all()).toEqual([{ nickname: "テスト" }]);
    expect(db.sqlite.prepare("SELECT * FROM open_scores").all()).toHaveLength(1);
  });

  it("recovers the original anonymous identity once for simultaneous requests and a lost response", async () => {
    const notify = vi.fn(async () => {});
    env.onOpenRankingUpdate = notify;
    const submit = await newRun();
    const responses = await Promise.all([submit(), submit()]);
    const first = await responses[0].json() as OpenScoreSubmitResponse;
    expect(first.playerToken).toBeTruthy();
    for (const response of [responses[1], await submit()]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(first);
    }
    expect(notify).toHaveBeenCalledOnce();
    for (const change of [
      { nickname: "別の名前" }, { shareOnX: false }, { playerToken: first.playerToken },
      { submissionId: first.result.id }, { submissionId: "b".repeat(32) }, { submissionId: undefined },
    ]) {
      const rejected = await submit(change);
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).not.toContain(first.playerToken);
    }
    expect(db.sqlite.prepare("SELECT nickname FROM open_players").all()).toEqual([{ nickname: "テスト" }]);
    expect(db.sqlite.prepare("SELECT * FROM open_scores").all()).toHaveLength(1);
    currentNow += 300_001;
    expect(await (await submit()).json()).toEqual(first);
    expect((await submit({ nickname: "different" })).status).toBe(400);
    expect(notify).toHaveBeenCalledOnce();
    currentNow += 3_600_000;
    expect((await submit()).status).toBe(400);
  });

  it("keeps the saved week on a receipt recovered after Monday midnight in Japan", async () => {
    currentNow = Date.parse("2026-12-20T23:58:00+09:00");
    const submit = await newRun();
    const first = await (await submit()).json() as OpenScoreSubmitResponse;
    currentNow += 120_000;
    const recovered = await (await submit()).json() as OpenScoreSubmitResponse;
    expect(first.result).toMatchObject({ weekKey: "2026-W51", serverWeekKey: "2026-W51" });
    expect(recovered.result).toMatchObject({ id: first.result.id, weekKey: "2026-W51", serverWeekKey: "2026-W52", weeklyRank: 1 });
    expect(recovered.ranking).toMatchObject({ weekKey: "2026-W51", weeklyTotalPlayers: 1 });
    const current = await apiFetch("/api/open/physics/ranking");
    expect(await current.json()).toMatchObject({ weekKey: "2026-W52", weeklyTotalPlayers: 0 });
  });

  it("lets only the winning payload rename a returning player during competing submissions", async () => {
    db.sqlite.exec("INSERT INTO open_players VALUES ('p','existing-token','old',0,0)");
    const submit = await newRun("existing-token");
    const responses = await Promise.all([submit(), submit({ nickname: "other", submissionId: "b".repeat(32) })]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
    const winner = await responses.find(response => response.ok)!.json() as OpenScoreSubmitResponse;
    expect(db.sqlite.prepare("SELECT nickname FROM open_players").get()?.nickname).toBe(winner.nickname);
    expect(db.sqlite.prepare("SELECT * FROM open_scores").all()).toHaveLength(1);
  });
});
