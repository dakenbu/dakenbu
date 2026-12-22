import { describe, expect, it } from "vitest";
import { createOvertime, elapsedLabel, initialSeconds, timeLabel } from "./overtime";

type Clock = ReturnType<typeof createOvertime>;

function hits(clock: Clock, n: number, ms = 0) {
  for (let i = 0; i < n; i++) clock.record(true, ms);
}

describe("延長戦の区間", () => {
  it.each([0, 1, 2, 3])("ミス%d回でも15打目まで区切らない", misses => {
    const clock = createOvertime();
    const seconds = Math.max(0, 2 - misses);
    hits(clock, 11);
    for (let i = 0; i < misses; i++) clock.record(false, 0);
    expect(clock.progress(0)).toMatchObject({
      hits: 11, goal: 15, seconds: 0, award: seconds,
      hint: seconds ? `あと4打で＋${seconds}秒` : "あと4打で仕切り直し",
    });
    hits(clock, 3);
    expect(clock.seconds).toBe(0);
    expect(clock.record(true, 100)).toBe(seconds > 0);
    expect(clock.progress(100)).toMatchObject({
      hits: 0, goal: 15, seconds, award: 2, notice: seconds ? `獲得 ＋${seconds}秒` : "", hint: "あと15打で＋2秒",
    });
    expect(clock.finish((30 + seconds) * 1000, true)).toMatchObject({
      correctKeys: 15, missKeys: misses, extraSeconds: seconds, eligible: true,
    });
  });

  it("延長だけを数え、5・10・15回目の直後に目標を変え、何回延長しても30打を超えない", () => {
    const clock = createOvertime();
    for (let n = 1; n <= 100; n++) {
      const goal = n <= 5 ? 15 : n <= 10 ? 20 : n <= 15 ? 25 : 30;
      if (n % 5 === 0) {
        clock.record(false, 0);
        clock.record(false, 0);
        hits(clock, goal);
        expect(clock.progress(0)).toMatchObject({ hits: 0, goal, notice: "" });
        clock.record(false, 0);
      }
      hits(clock, goal - 1);
      expect(clock.progress(0)).toMatchObject({ hits: goal - 1, goal });
      expect(clock.record(true, 0)).toBe(true);
      const increase = [5, 10, 15].includes(n);
      expect(clock.progress(0)).toMatchObject({
        hits: 0, seconds: 2 * n - Math.floor(n / 5),
        goal: increase ? goal + 5 : goal,
        notice: (n % 5 === 0 ? "獲得 ＋1秒" : "獲得 ＋2秒") + (increase ? `　次は${goal + 5}打` : ""),
      });
    }
  });

  it("最新の加算だけを800ミリ秒間表示し、ミスの条件はすぐに変える", () => {
    const clock = createOvertime();
    hits(clock, 15, 1000);
    clock.record(false, 1100);
    expect(clock.progress(1100)).toMatchObject({ notice: "獲得 ＋2秒", announcement: "あと15打で＋1秒" });
    hits(clock, 15, 1500);
    expect(clock.progress(1800).notice).toBe("獲得 ＋1秒");
    expect(clock.progress(2299).notice).toBe("獲得 ＋1秒");
    expect(clock.progress(2300).notice).toBe("");
  });

  it.each([[2, 40], [3, 44], [5, 58], [8, 82], [12, 192]])("毎秒%d打、ミスなしで仕様書の合計%d秒を再現する", (rate, seconds) => {
    const clock = createOvertime();
    for (let i = 0; i < rate * (initialSeconds + clock.seconds); i++) {
      if (i > rate * 600) throw Error("時間切れになりません");
      clock.record(true, i * 1000 / rate);
    }
    expect(initialSeconds + clock.seconds).toBe(seconds);
  });
});

describe("延長戦の記録", () => {
  it("44秒の例で最後の7打も含めた正確率と得点を使う", () => {
    const clock = createOvertime();
    hits(clock, 75 + 20);
    for (let i = 0; i < 2; i++) {
      clock.record(false, 0);
      hits(clock, 20);
    }
    hits(clock, 7);
    expect(clock.finish(44_000, true)).toEqual({
      durationMs: 44_000, complete: true, correctKeys: 142, missKeys: 2, extraSeconds: 14,
      doubles: 6, singles: 2, accuracy: "98.6", score: 1381, eligible: true, hint: "",
    });
    expect(clock.finish(43_999, false)).toMatchObject({ complete: false, eligible: false, hint: "" });
  });

  it("延長回数にかかわらず残り1〜5打までの惜しい区間を伝える", () => {
    const clock = createOvertime();
    hits(clock, 9);
    expect(clock.finish(30_000, true).hint).toBe("");
    hits(clock, 1);
    expect(clock.finish(30_000, true)).toMatchObject({ hint: "あと5打で＋2秒でした", eligible: false });
    hits(clock, 4);
    clock.record(false, 0);
    expect(clock.finish(30_000, true)).toMatchObject({ hint: "あと1打で＋1秒でした", extraSeconds: 0 });
    clock.record(false, 0);
    expect(clock.finish(30_000, true).hint).toContain("ミス1回以内");
    hits(clock, 1 + 75 + 17);
    clock.record(false, 0);
    expect(clock.finish(40_000, true)).toMatchObject({ hint: "あと3打で＋1秒でした", extraSeconds: 10 });
    clock.record(false, 0);
    expect(clock.finish(40_000, true).hint).toBe("");
  });

  it("分と秒の表示、途中終了の0.1秒切り捨て、正打0の案内", () => {
    expect(timeLabel(59)).toBe("59秒");
    expect(timeLabel(60)).toBe("1分0秒");
    expect(timeLabel(78)).toBe("1分18秒");
    expect(elapsedLabel(99.999)).toBe("0.1秒未満");
    expect(elapsedLabel(100)).toBe("0.1秒");
    expect(elapsedLabel(13099.9)).toBe("13.0秒");
    expect(elapsedLabel(60_000)).toBe("1分0.0秒");
    expect(elapsedLabel(75_399.9)).toBe("1分15.3秒");
    const clock = createOvertime();
    clock.record(false, 0);
    expect(clock.finish(30_000, true)).toMatchObject({ eligible: false, hint: "半角英字で、最初のお題からもう一度" });
  });
});
