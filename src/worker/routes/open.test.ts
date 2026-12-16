import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import { getJstWeekKey } from "../../shared/scoring";
import { JapaneseTypingEngine, estimateKeystrokeBounds } from "../../shared/typing-engine";
import type { OpenRankingResponse, OpenScoreSubmitResponse } from "../../shared/types";
import worker from "../index";
import type { AppBindings } from "../lib/env";
import { clearRateLimits } from "../lib/rate-limit";
import { pruneOpenSessions } from "./open";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
const origin = "https://dakenbu.example";
const BASE_TIME = Date.parse("2026-12-14T10:00:00+09:00");

function createTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "0000_init",
    "0001_webhook_meta",
    "0002_teams_bot",
    "0003_home_visits",
    "0004_email_verification",
    "0005_open_rankings",
    "0006_rate_limits",
    "0007_session_expiry_index",
  ]) {
    sqlite.exec(readFileSync(`drizzle/${name}.sql`, "utf8"));
  }

  const prepare = (sql: string) => {
    const makeBound = (args: unknown[]) => ({
      run: async () => {
        const res = sqlite.prepare(sql).run(...(args as []));
        return { success: true, results: [], meta: { changes: Number(res.changes ?? 0) } };
      },
      all: async () => {
        const rows = sqlite.prepare(sql).all(...(args as []));
        return { success: true, results: rows, meta: {} };
      },
      first: async (colName?: string) => {
        const row = sqlite.prepare(sql).get(...(args as [])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      raw: async () => {
        const rows = sqlite.prepare(sql).all(...(args as [])) as Record<string, unknown>[];
        return rows.map((r) => Object.values(r));
      },
    });
    const unbound = makeBound([]);
    return { ...unbound, bind: (...args: unknown[]) => makeBound(args) };
  };

  return {
    sqlite,
    d1: {
      prepare,
      batch: async (stmts: Array<{ all: () => Promise<unknown> }>) =>
        Promise.all(stmts.map((s) => s.all())),
    } as unknown as D1Database,
  };
}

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

function buildValidWordLogs(topic: "quantum" | "physics", count: number, missPerWord = 0) {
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
  });

  it("returns the actual rank for a new player below the displayed top 50", async () => {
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
        nickname: "表示外の選手", sessionId, durationMs: 60_000,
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

    // 6. Prune cleans up old expired sessions
    currentNow += 4_000_000;
    await pruneOpenSessions(db.d1, currentNow);
    const remaining = db.sqlite.prepare("SELECT COUNT(*) as c FROM open_play_sessions").get() as { c: number };
    expect(remaining.c).toBe(0);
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
    for (const topic of ["quantum", "physics"] as const) {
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
