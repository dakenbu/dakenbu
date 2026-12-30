import { describe, expect, expectTypeOf, it } from "vitest";
import type { ExchangeTeam } from "./exchange";
import {
  FIXED_RELAY_DEFAULTS, confirmFixedRelay, drawFixedRelay, fixedRelayPlan, fixedRelayResult, fixedRelayTurn,
  startFixedRelay, submitFixedRelay, withdrawFixedRelay,
  type FixedRelayConfig, type FixedRelayRace, type FixedSubmission,
} from "./fixed-relay";
import { TEMP_PACKS } from "./room-live";

const config = { ...FIXED_RELAY_DEFAULTS, teamSize: 2, wordsPerLeg: 1 };
const present = { blue: "present", white: "present", red: "present" } as const;
const high = () => 0.999;

function draw(options: Partial<FixedRelayConfig> = {}) {
  const plan = fixedRelayPlan({ ...config, ...options }, -4_000)!;
  const words = Array.from({ length: plan.wordCount }, (_, i) => ({ id: String(i), display: "し", reading: "し" }));
  return drawFixedRelay(plan, { id: config.packId, words, revision: "v1" }, high)!;
}

function race(options: Partial<FixedRelayConfig> = {}) {
  const start = startFixedRelay(draw(options), -4_000, -4_000, present);
  if (start.status !== "started") throw Error(start.status);
  return start.race; // Common start at t=0.
}

function entry(r: FixedRelayRace, leg: number, arrivedAt: number, id = "1"): FixedSubmission {
  const logs = r.draw.legs[leg - 1].map(word => ({ wordId: word.id, correctKeys: 2, completed: true }));
  return { leg, id, arrivedAt, eligible: true, logs };
}

function pass(r: FixedRelayRace, team: ExchangeTeam, leg: number, at: number, now = at) {
  const submitted = submitFixedRelay(r, team, entry(r, leg, at));
  expect(submitted.receipt.accepted).toBe(true);
  return confirmFixedRelay(submitted.race, team, leg, now, "present");
}

describe("固定題数リレーの募集と出題", () => {
  it("設定の上下限、総人数、整数と問題集を検査する", () => {
    for (const patch of [
      { teamCount: 1 }, { teamCount: 11 }, { teamCount: 2.5 }, { teamSize: 1 }, { teamSize: 2.5 },
      { teamCount: 3, teamSize: 7 }, { wordsPerLeg: 0 }, { wordsPerLeg: 21 }, { wordsPerLeg: 1.5 },
      { signupMinutes: 0 }, { signupMinutes: 61 }, { signupMinutes: 1.5 }, { packId: "other" },
    ]) expect(fixedRelayPlan({ ...config, ...patch } as FixedRelayConfig, 0)).toBeUndefined();
    for (const { id } of TEMP_PACKS) {
      expect(fixedRelayPlan({ ...config, packId: id, signupMinutes: 1 }, 100)?.startBy).toBe(60_100);
    }
    expect(draw({ teamCount: 10 }).legs.flat()).toHaveLength(2);
    expect(draw({ teamSize: 10, wordsPerLeg: 20 }).legs.flat()).toHaveLength(200);
  });

  it("指定期限を最終合図までに切り詰め、開室時刻を基準にする", () => {
    expect(fixedRelayPlan(config, 0)).toMatchObject({ durationMs: 123_000, lastCueAt: 3_473_000 });
    expect(fixedRelayPlan(FIXED_RELAY_DEFAULTS, 123)).toMatchObject({
      durationMs: 456_000, lastCueAt: 3_140_123, startBy: 900_123, wordCount: 30,
    });
    expect(fixedRelayPlan({ ...config, teamSize: 10, wordsPerLeg: 20, signupMinutes: 60 }, 0))
      .toMatchObject({ durationMs: 3_027_000, lastCueAt: 569_000, startBy: 569_000 });
  });

  it("抽選後、各組を配る直前の累計と最短打鍵数を使い、元の問題集から独立する", () => {
    const plan = fixedRelayPlan({ ...config, wordsPerLeg: 3 }, 0)!;
    const words = [9, 6, 5, 3, 2, 1, 20].map(n => ({ id: String(n), display: "a".repeat(n), reading: "a".repeat(n) }));
    const pack = { id: config.packId, revision: "v1", words };
    const result = drawFixedRelay(plan, pack, high)!;
    expect(result.legs.map(leg => leg.map(w => w.id))).toEqual([["9", "3", "1"], ["6", "5", "2"]]);
    const other = drawFixedRelay(plan, pack, () => 0)!;
    expect(other.legs.flat().map(w => w.id)).toContain("20");
    expect(new Set(other.legs.flat().map(w => w.id)).size).toBe(6);
    expect(drawFixedRelay(plan, { ...pack, words: [...words.slice(0, 5), words[0]] }, high)).toBeUndefined();
    expect(drawFixedRelay(plan, { ...pack, id: "other" }, high)).toBeUndefined();
    words[0].reading = "x";
    expect(result.legs[0][0].reading).toBe("aaaaaaaaa");
  });

  it("しの最短は2打。3打のお題の後に配り、同じ長さなら抽選順を保つ", () => {
    const plan = fixedRelayPlan(config, 0)!;
    const words = ["し", "abc"].map(reading => ({ id: reading, display: reading, reading }));
    const pack = { id: config.packId, revision: "v1", words };
    expect(drawFixedRelay(plan, pack, high)?.legs[0][0].id).toBe("abc");
    words[1].reading = words[1].display = "ab";
    expect(drawFixedRelay(plan, pack, high)?.legs[0][0].id).toBe("し");
  });

  it("開始成立は期限まで、全員の出欠の再確認と合図は最終合図時刻まで", () => {
    const d = draw();
    const start = (now: number, attendance: Parameters<typeof startFixedRelay>[3]) =>
      startFixedRelay(d, d.startBy, now, attendance);
    expect(startFixedRelay(d, d.startBy + 1, d.startBy + 1, present).status).toBe("expired");
    expect(start(d.startBy, { blue: "present", white: "pending" }).status).toBe("waiting");
    expect(start(d.startBy + 5_000, { blue: "absent", white: "present" })).toMatchObject({
      status: "started", race: { startsAt: d.startBy + 9_000, closesAt: d.openedAt + 3_600_000,
        teams: { blue: { outcome: { status: "dnf", leg: 1, reason: "absent" } } } },
    });
    expect(start(d.lastCueAt, present)).toMatchObject({
      status: "started", race: { deadline: d.openedAt + 3_600_000, closesAt: d.openedAt + 3_720_000 },
    });
    expect(start(d.lastCueAt + 1, present).status).toBe("cancelled");
    expect(start(d.lastCueAt, {}).status).toBe("cancelled");
    expect(start(d.lastCueAt, { blue: "absent", white: "absent" }).status).toBe("void");
  });

  it("全員欠場なら合図も提出・申出の対象となる試合も作らず、全チームの第1区欠場を返す", () => {
    const start = startFixedRelay(draw(), -4_000, -4_000, { blue: "absent", white: "absent" });
    const absent = { passes: [], receipts: [], outcome: { status: "dnf", leg: 1, reason: "absent" } };
    expect(start).toStrictEqual({ status: "void", teams: { blue: absent, white: absent } });
    if (start.status !== "void") throw Error(start.status);
    expectTypeOf(start).not.toExtend<Parameters<typeof submitFixedRelay>[0]>();
    expectTypeOf(start).not.toExtend<Parameters<typeof withdrawFixedRelay>[0]>();
    expect(fixedRelayResult(start)).toEqual({
      status: "void", winners: [],
      standings: [{ team: "blue", ...absent.outcome }, { team: "white", ...absent.outcome }],
    });
  });

  it("欠場決定後の提出・申出は無効で、出場側だけが開始し次区で欠場しても通過を残す", () => {
    const start = startFixedRelay(draw(), -4_000, -4_000, { blue: "absent", white: "present" });
    if (start.status !== "started") throw Error(start.status);
    expect(fixedRelayTurn(start.race, "blue")).toBeUndefined();
    expect(fixedRelayTurn(start.race, "white")).toMatchObject({ leg: 1, cueAt: -4_000, startsAt: 0 });
    const late = submitFixedRelay(start.race, "blue", entry(start.race, 1, 10));
    expect(late.receipt.accepted).toBe(false);
    const r = withdrawFixedRelay(late.race, "blue", 1, 20, "withdrawn");
    const pending = submitFixedRelay(r, "white", entry(r, 1, 30)).race;
    const done = confirmFixedRelay(pending, "white", 1, 40, "absent");
    expect(done.teams.blue.passes).toEqual([]);
    expect(done.teams.white.passes).toEqual([{ leg: 1, startsAt: 0, arrivedAt: 30, confirmedAt: 40,
      correctionMs: 0, elapsedMs: 30, cumulativeMs: 30 }]);
    expect(fixedRelayResult(done)).toEqual({
      status: "void", winners: [], standings: [
        { team: "blue", status: "dnf", leg: 1, reason: "absent" },
        { team: "white", status: "dnf", leg: 2, reason: "absent" },
      ],
    });
  });
});

describe("到着順、照会と交代", () => {
  it("全題の順序、完了、許容正打数を検証し、開始ちょうどから受け付ける", () => {
    const r = race({ wordsPerLeg: 10 });
    const valid = entry(r, 1, 0);
    const logs = valid.logs;
    for (const invalid of [
      logs.slice(1), [...logs, logs[0]], [...logs].reverse(), [...logs.slice(0, 9), logs[0]],
      ...[{ completed: false }, { correctKeys: 1 }, { correctKeys: 4 }, { correctKeys: 2.5 }, { wordId: "x" }]
        .map(patch => [...logs.slice(0, 9), { ...logs[9], ...patch }]),
    ]) expect(submitFixedRelay(r, "blue", { ...valid, logs: invalid }).receipt.accepted).toBe(false);
    expect(submitFixedRelay(r, "blue", entry(r, 1, -1)).receipt.accepted).toBe(false);
    expect(submitFixedRelay(r, "blue", entry(r, 2, 0)).receipt.accepted).toBe(false);
    expect(submitFixedRelay(r, "blue", { ...valid, logs: logs.map(l => ({ ...l, correctKeys: 3 })) })
      .receipt.accepted).toBe(true);
  });

  it("不採用の再送と新番号を区別し、保留、復元、確定後も最初の採否とA・Hを維持する", () => {
    const r = race();
    const bad = submitFixedRelay(r, "blue", { ...entry(r, 1, 30_000), eligible: false });
    expect(bad.receipt.accepted).toBe(false);
    expect(submitFixedRelay(bad.race, "blue", entry(r, 1, 31_000))).toEqual(bad);
    const good = submitFixedRelay(bad.race, "blue", entry(r, 1, 32_000, "2"));
    expect(good.receipt.accepted).toBe(true);
    const pending = confirmFixedRelay(good.race, "blue", 1, 32_120);
    expect(pending.teams.blue.passes).toEqual([]);
    expect(withdrawFixedRelay(pending, "blue", 1, 32_000, "withdrawn")).toBe(pending);
    const later = submitFixedRelay(pending, "blue", entry(r, 1, 32_000, "3"));
    expect(later.receipt.accepted).toBe(false);
    const restored = JSON.parse(JSON.stringify(later.race));
    const next = confirmFixedRelay(restored, "blue", 1, 34_100, "present");
    expect(next.teams.blue.passes).toEqual([{ leg: 1, startsAt: 0, arrivedAt: 32_000, confirmedAt: 34_100,
      correctionMs: 0, elapsedMs: 32_000, cumulativeMs: 32_000 }]);
    expect(fixedRelayTurn(next, "blue")?.startsAt).toBe(37_100);
    expect(submitFixedRelay(next, "blue", entry(r, 2, 37_099)).receipt.accepted).toBe(false);
    expect(submitFixedRelay(next, "blue", entry(r, 2, 37_100)).receipt.accepted).toBe(true);
    expect(confirmFixedRelay(next, "blue", 1, 35_000, "absent")).toBe(next);
    expect(submitFixedRelay(next, "blue", entry(r, 1, r.deadline, "2"))).toEqual({ race: next, receipt: good.receipt });
    expect(submitFixedRelay(next, "blue", entry(r, 1, r.deadline)).receipt).toEqual(bad.receipt);
    expect(r.teams.blue.receipts).toEqual([]);
  });

  it("出場決定からD未満の申出を受付順に扱い、交代中の開始不能も残す", () => {
    const r = race();
    for (const at of [-4_001, r.deadline]) expect(withdrawFixedRelay(r, "blue", 1, at, "withdrawn")).toBe(r);
    for (const at of [-4_000, 0, r.deadline - 1]) {
      const out = withdrawFixedRelay(r, "blue", 1, at, "withdrawn");
      expect(submitFixedRelay(out, "blue", entry(r, 1, Math.max(at, 0))).receipt.accepted).toBe(false);
      expect(confirmFixedRelay(out, "blue", 1, r.deadline).teams.blue.outcome).toEqual({
        status: "dnf", leg: 1, reason: "withdrawn",
      });
    }
    const next = pass(r, "white", 1, 10, 100);
    expect(withdrawFixedRelay(next, "white", 2, 99, "unable")).toBe(next);
    expect(withdrawFixedRelay(next, "white", 2, 100, "unable").teams.white.outcome)
      .toEqual({ status: "dnf", leg: 2, reason: "unable" });
  });

  it("通過後の欠場と残り3秒以下は次区の未完走。保留中でも時間切れを優先する", () => {
    const r = race();
    const pending = submitFixedRelay(r, "blue", entry(r, 1, 118_000)).race;
    expect(confirmFixedRelay(pending, "blue", 1, 119_000)).toBe(pending);
    expect(fixedRelayTurn(confirmFixedRelay(pending, "blue", 1, 119_999, "present"), "blue")?.startsAt).toBe(122_999);
    for (const now of [119_999, 120_000, 123_500]) {
      const out = confirmFixedRelay(pending, "blue", 1, now, "absent");
      expect(out.teams.blue.outcome).toEqual({ status: "dnf", leg: 2, reason: now < 120_000 ? "absent" : "timeout" });
      expect(out.teams.blue.passes[0]).toMatchObject({ arrivedAt: 118_000, confirmedAt: now });
      expect(confirmFixedRelay(out, "blue", 1, now + 1, "present")).toBe(out);
      expect(withdrawFixedRelay(out, "blue", 2, now, "withdrawn")).toBe(out);
    }
    expect(confirmFixedRelay(pending, "blue", 1, 120_000).teams.blue.outcome?.status).toBe("dnf");
  });
});

describe("締切と公式結果", () => {
  it("各チームが独立に進み、96秒で引き分ける", () => {
    let r = race(FIXED_RELAY_DEFAULTS);
    r = pass(r, "white", 1, 30_000);
    r = pass(r, "blue", 1, 40_000);
    expect(fixedRelayTurn(r, "white")?.startsAt).toBe(33_000);
    expect(fixedRelayTurn(r, "blue")?.startsAt).toBe(43_000);
    r = pass(r, "white", 2, 63_000);
    expect(fixedRelayTurn(r, "white")?.startsAt).toBe(66_000);
    expect(fixedRelayTurn(r, "blue")?.leg).toBe(2);
    r = pass(r, "blue", 2, 83_000);
    r = pass(r, "white", 3, 96_000);
    expect(fixedRelayResult(r)).toBeUndefined();
    r = pass(r, "blue", 3, 96_000, 96_100);
    expect(fixedRelayResult(r)).toEqual({ status: "draw", winners: [], standings: [
      { team: "blue", status: "finished", rank: 1, timeMs: 96_000 },
      { team: "white", status: "finished", rank: 1, timeMs: 96_000 },
    ] });
  });

  it("D直前のアンカーは確認が遅れても完走、Dちょうどなら未完走", () => {
    let r = race(FIXED_RELAY_DEFAULTS);
    for (const team of ["blue", "white"] as const) r = pass(pass(r, team, 1, 1), team, 2, 5_000);
    const late = submitFixedRelay(r, "white", entry(r, 3, 456_000));
    expect(late.receipt.accepted).toBe(false);
    r = confirmFixedRelay(late.race, "white", 3, 456_000);
    r = submitFixedRelay(r, "blue", entry(r, 3, 455_999)).race;
    expect(fixedRelayResult(r)).toBeUndefined();
    r = confirmFixedRelay(r, "blue", 3, 456_500);
    expect(fixedRelayResult(r)).toEqual({ status: "decided", winners: ["blue"], standings: [
      { team: "blue", status: "finished", rank: 1, timeMs: 455_999 },
      { team: "white", status: "dnf", leg: 3, reason: "timeout" },
    ] });
    expect(submitFixedRelay(r, "blue", entry(r, 3, 456_501, "new")).receipt.accepted).toBe(false);
    expect(withdrawFixedRelay(r, "blue", 3, 455_999, "withdrawn")).toBe(r);
  });

  it("ミリ秒差、同時優勝と3位、未提出のアンカーを区別する", () => {
    let r = race({ teamCount: 3 });
    for (const team of ["white", "blue", "red"] as const) r = pass(r, team, 1, 10);
    r = pass(pass(r, "white", 2, 96_000), "blue", 2, 96_000, 96_200);
    expect(fixedRelayResult(pass(r, "red", 2, 96_001))).toMatchObject({
      winners: ["white", "blue"], standings: [{ rank: 1 }, { rank: 1 }, { rank: 3 }],
    });
    expect(fixedRelayResult(pass(r, "red", 2, 95_999, 96_300))).toMatchObject({
      winners: ["red"], standings: [{ rank: 2 }, { rank: 2 }, { rank: 1 }],
    });
    expect(fixedRelayResult(confirmFixedRelay(r, "red", 2, 122_999))).toBeUndefined();
    expect(fixedRelayResult(confirmFixedRelay(r, "red", 2, 123_000))?.standings[2])
      .toEqual({ team: "red", status: "dnf", leg: 2, reason: "timeout" });
  });

  it("未提出と不採用のみで完走なしなら不成立", () => {
    let r = race();
    r = submitFixedRelay(r, "white", { ...entry(r, 1, 10), logs: [] }).race;
    for (const team of ["white", "blue"] as const) r = confirmFixedRelay(r, team, 1, r.deadline);
    expect(fixedRelayResult(r)).toMatchObject({ status: "void", winners: [] });
  });
});

describe("固定題数リレーの公式計時", () => {
  it.each([
    [40, 40, 40], [240, 40, 40], [25, 40, 25], [240, 500, 100],
    [240, 0, 0], [undefined, 40, 0], [-1, 40, 0], [5_041, 40, 0],
  ] as const)("開始通知 %s ms、事前上限 %i ms の補正は %i ms", (notifiedAt, limitMs, correctionMs) => {
    const r = race({ wordsPerLeg: 2 });
    const initial = submitFixedRelay(r, "blue", entry(r, 1, 5_040), { notifiedAt, limitMs });
    expect(initial.receipt).toMatchObject({ accepted: true, correctionMs, arrivedAt: 5_040 });
    const passed = confirmFixedRelay(initial.race, "blue", 1, 5_200, "present");
    expect(passed.teams.blue.passes[0]).toMatchObject({ elapsedMs: 5_040 - correctionMs, cumulativeMs: 5_040 - correctionMs });
    expect(fixedRelayTurn(passed, "blue")?.startsAt).toBe(8_200);
    const replay = submitFixedRelay(passed, "blue", entry(r, 1, 5_400), { notifiedAt: 99, limitMs: 100 });
    expect(replay.race).toBe(passed);
    expect(replay.receipt).toEqual(initial.receipt);
  });

  it("両区間の補正と3秒のみを合算し、確認待ちを除き、実際の到着順と異なる勝敗を出せる", () => {
    let r = race({ wordsPerLeg: 2 });
    const finish = (team: "blue" | "white", leg: number, duration: number, delay: number, wait: number) => {
      const start = fixedRelayTurn(r, team)!.startsAt;
      const end = start + duration + delay;
      const submission = submitFixedRelay(r, team, entry(r, leg, end), { notifiedAt: start + delay, limitMs: delay });
      r = confirmFixedRelay(submission.race, team, leg, end + wait, "present");
    };
    finish("white", 1, 5000, 20, 0);
    finish("blue", 1, 4950, 100, 350);
    finish("white", 2, 5000, 20, 0);
    finish("blue", 2, 4950, 100, 500);
    expect(r.teams.blue.passes[1]).toMatchObject({ startsAt: 8400, arrivedAt: 13450, confirmedAt: 13950,
      correctionMs: 100, elapsedMs: 4950, cumulativeMs: 12900 });
    expect(r.teams.white.passes[1].arrivedAt).toBe(13040);
    expect(fixedRelayResult(r)).toEqual({ status: "decided", winners: ["blue"], standings: [
      { team: "blue", status: "finished", timeMs: 12900, rank: 1 },
      { team: "white", status: "finished", timeMs: 13000, rank: 2 },
    ] });
  });

  it("補正で同着になっても締切の判定は実際の到着で行う", () => {
    let r = race();
    r = pass(pass(r, "blue", 1, 1000), "white", 1, 1000);
    const timing = { notifiedAt: 4100, limitMs: 100 };
    expect(submitFixedRelay(r, "blue", entry(r, 2, r.deadline), timing).receipt.accepted).toBe(false);
    r = pass(r, "white", 2, r.deadline - 101);
    r = submitFixedRelay(r, "blue", entry(r, 2, r.deadline - 1), timing).race;
    expect(fixedRelayResult(confirmFixedRelay(r, "blue", 2, r.deadline + 200))?.status).toBe("draw");
  });
});
