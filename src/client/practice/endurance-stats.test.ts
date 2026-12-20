import { describe, expect, it } from "vitest";
import { createWordEngine } from "../../shared/word-typing";
import {
  accuracyLabel, changeOverRun, corrections, enduranceLog, minuteMs, timeLabel, totalCounts,
} from "./endurance-stats";

function type(log: ReturnType<typeof enduranceLog>, reading: string, input: string, start = 0) {
  const engine = createWordEngine({ display: reading, reading });
  for (const key of input) log.record(key, engine.inputKey(key), start++);
  return engine.isCompleted();
}

describe("耐久練習の打鍵集計", () => {
  it("誤打はすべて数え、打ち直しは正打が確定した位置ごとに1回だけ数える", () => {
    const log = enduranceLog(3);
    expect(type(log, "き", "kooi")).toBe(true);
    expect(type(log, "き", "koi")).toBe(true);
    expect(type(log, "き", "ki")).toBe(true);
    expect(type(log, "き", "ko")).toBe(false);
    expect(totalCounts(log.intervals)).toEqual({ correct: 7, misses: 4 });
    expect(log.keys).toEqual({
      k: { count: 4, firstMiss: {} },
      ki: { count: 3, firstMiss: { o: 2 }, timing: { plain: { 0: 1 } } },
    });
    expect(corrections(log.keys)).toEqual([{ pair: "ki", count: 3, retries: 2, common: ["o", 2] }]);
  });

  it("ガイドの shi 以外でも実際に受け付けたつづりで数え、別の問題にはつなげない", () => {
    const log = enduranceLog(3);
    for (const input of ["sui", "shi", "ci"]) expect(type(log, "し", input)).toBe(true);
    expect(log.keys.si).toEqual({ count: 1, firstMiss: { u: 1 } });
    expect(log.keys.sh).toEqual({ count: 1, firstMiss: {}, timing: { plain: { 0: 1 } } });
    expect(Object.keys(log.keys).sort()).toEqual(["c", "ci", "hi", "s", "sh", "si"]);
    expect(corrections(log.keys)).toEqual([]);
  });

  it("英字とハイフンを対象にし、記号や数字を正しく打ったら並びを区切る", () => {
    const log = enduranceLog(3);
    expect(type(log, "a-b1c.d", "a-!b1c.d")).toBe(true);
    expect(log.keys["-b"]).toEqual({ count: 1, firstMiss: { other: 1 } });
    expect(Object.keys(log.keys).sort()).toEqual(["-b", "a", "a-", "c", "d"]);
    expect(totalCounts(log.intervals)).toEqual({ correct: 7, misses: 1 });
  });

  it("分の境目でも並びを維持し、制限時間ちょうどの打鍵は含めない", () => {
    const log = enduranceLog(3);
    type(log, "き", "koi", minuteMs - 2);
    type(log, "き", "koi", 3 * minuteMs - 2);
    expect(log.intervals).toEqual([
      { correct: 1, misses: 1 }, { correct: 1, misses: 0 }, { correct: 1, misses: 1 },
    ]);
    expect(log.keys.ki).toEqual({ count: 1, firstMiss: { o: 1 } });
  });

  it("打ち直しの多い3組に絞り、最初の誤打は同じキーが過半数のときだけ示す", () => {
    expect(corrections({
      a: { count: 8, firstMiss: { b: 8 } },
      ki: { count: 12, firstMiss: { o: 2, u: 1 } },
      ta: { count: 9, firstMiss: { i: 1, u: 1 } },
      ku: { count: 9, firstMiss: { other: 2 } },
      su: { count: 10, firstMiss: { a: 2 } },
    })).toEqual([
      { pair: "ki", count: 12, retries: 3, common: ["o", 2] },
      { pair: "ku", count: 9, retries: 2, common: undefined },
      { pair: "ta", count: 9, retries: 2, common: undefined },
    ]);
  });

  it("最初と最後の1分は表示値の差、全体の正確率は全打鍵の比率を使う", () => {
    const first = { correct: 180, misses: 6 };
    const last = { correct: 168, misses: 2 };
    const empty = { correct: 0, misses: 0 };
    expect(changeOverRun([first, empty, last])).toEqual({ correct: -12, points: 2 });
    expect(accuracyLabel(totalCounts([first, { correct: 1, misses: 1 }]))).toBe("96.3%");
    expect(accuracyLabel(empty)).toBe("—");
    expect(accuracyLabel({ correct: 0, misses: 1 })).toBe("0.0%");
    for (const rows of [[first], [first, empty], [empty, last]]) expect(changeOverRun(rows)).toBeNull();
    expect([0, 59, 60, 600].map(timeLabel)).toEqual(["00:00", "00:59", "01:00", "10:00"]);
  });

  it("小数1桁でミスが隠れるときだけ桁を増やし、100%はミスなしに限る", () => {
    const perfect = { correct: 13_607, misses: 0 };
    const run = { correct: 13_607, misses: 3 };
    expect(accuracyLabel(perfect)).toBe("100.0%");
    expect(accuracyLabel({ correct: 1998, misses: 1 })).toBe("99.9%");
    expect(accuracyLabel({ correct: 1999, misses: 1 })).toBe("99.95%");
    expect(accuracyLabel(run)).toBe("99.98%");
    expect(accuracyLabel({ correct: 29_999, misses: 1 })).toBe("99.99%");
    expect(changeOverRun([run, perfect])).toEqual({ correct: 0, points: 0.02 });
    expect(changeOverRun([perfect, run])).toEqual({ correct: 0, points: -0.02 });
  });
});

describe("耐久練習の打鍵間隔", () => {
  function play(log: ReturnType<typeof enduranceLog>, reading: string, input: string, times: (number | null)[]) {
    const engine = createWordEngine({ display: reading, reading });
    expect(times).toHaveLength(input.length);
    for (const [i, key] of [...input].entries()) {
      log.record(key, engine.inputKey(key), i * 10, times[i]);
    }
    expect(engine.isCompleted()).toBe(true);
  }

  it("処理時間とは別に入力時刻の差を10ミリ秒幅で数え、連打後とNの後も区別する", () => {
    const log = enduranceLog(3);
    play(log, "さき", "saki", [0, 100, 200, 319.9]);
    play(log, "き", "KI", [500, 610]);
    play(log, "さっき", "sakki", [700, 810, 950, 1080, 1320]);
    play(log, "てんき", "tenki", [1500, 1660, 1780, 1910, 2103]);
    play(log, "さっき", "saxtuki", [2400, 2500, 2600, 2700, 2800, 2900, 3029]);
    expect(log.keys.ki).toEqual({
      count: 5, firstMiss: {},
      timing: { plain: { 110: 2, 120: 1 }, afterRepeat: { 240: 1 }, afterN: { 190: 1 } },
    });
    expect(log.keys.kk.timing).toEqual({ plain: { 130: 1 } });
    expect(log.keys.is).toBeUndefined();
    expect(log.keys.s.timing).toBeUndefined();
    expect(corrections(log.keys)).toEqual([]);
  });

  it("誤打のあった位置の前後を飛ばし、正打が続けば再開する", () => {
    const log = enduranceLog(3);
    play(log, "きき", "kooiki", [50, 120, 180, 260, 360, 515]);
    expect(log.keys.ki).toEqual({ count: 2, firstMiss: { o: 1 }, timing: { plain: { 150: 1 } } });
    expect(log.keys.ik).toEqual({ count: 1, firstMiss: {} });
    expect(log.intervals[0]).toEqual({ correct: 4, misses: 2 });
  });

  it("かなに「ん」がなくても、N に続けて Y を打てば N の後に分類する", () => {
    const log = enduranceLog(3);
    play(log, "にゅう", "nyuu", [0, 100, 220, 330]);
    expect(log.keys.yu.timing).toEqual({ afterN: { 120: 1 } });
    expect(log.keys.uu.timing).toEqual({ plain: { 110: 1 } });
  });

  it("打ち直しや休止をまたぐ間隔だけを除き、次の正打の組は実際のつづりで分類する", () => {
    const log = enduranceLog(3);
    play(log, "さっき", "sajkki", [100, 200, 300, 400, 500, 600]);
    play(log, "てんき", "temnki", [100, 200, 300, 400, 500, 620]);
    play(log, "さっき", "sakki", [0, 100, 200, 1_700, 1_810]);
    play(log, "てんき", "tenki", [0, 100, 200, 1_800, 1_930]);
    const engine = createWordEngine({ display: "てんき", reading: "てんき" });
    for (const [i, key] of [..."ten"].entries()) log.record(key, engine.inputKey(key), i * 100);
    log.interrupt();
    log.record("k", engine.inputKey("k"), 300);
    log.record("i", engine.inputKey("i"), 440);
    expect(log.keys.kk.timing).toBeUndefined();
    expect(log.keys.nk.timing).toBeUndefined();
    expect(log.keys.ki.timing).toEqual({
      afterRepeat: { 100: 1, 110: 1 },
      afterN: { 120: 1, 130: 1, 140: 1 },
    });
  });

  it("中断しても打ち直しは保持し、無効な時刻の前後には間隔を付けない", () => {
    const log = enduranceLog(3);
    const engine = createWordEngine({ display: "き", reading: "き" });
    log.record("k", engine.inputKey("k"), 100);
    log.record("o", engine.inputKey("o"), 200);
    log.interrupt();
    log.record("i", engine.inputKey("i"), 300);
    expect(log.keys.ki).toEqual({ count: 1, firstMiss: { o: 1 } });
    play(log, "abcdefgh", "abcdefgh", [10, NaN, 100, Infinity, 220, -1, 300, 427]);
    for (const pair of ["ab", "bc", "cd", "de", "ef", "fg"]) expect(log.keys[pair].timing).toBeUndefined();
    expect(log.keys.gh.timing).toEqual({ plain: { 120: 1 } });
  });

  it("中断、長押し、対象外の正打、1.5秒以上の間をまたがず、分の境目はまたぐ", () => {
    const log = enduranceLog(3);
    play(log, "abcdefghij", "abcdefghij", [5, 1504.9, 3004.9, 3034.9, null, 3400, 3500, 3500, 3480, 3600]);
    expect(log.keys.ab.timing).toEqual({ plain: { 1490: 1 } });
    for (const pair of ["bc", "de", "ef", "gh", "hi"]) expect(log.keys[pair].timing).toBeUndefined();
    expect(log.keys.cd.timing).toEqual({ plain: { 30: 1 } });
    expect(log.keys.fg.timing).toEqual({ plain: { 100: 1 } });
    play(log, "a.b-1c", "a.b-1c", [4000, 4100, 4200, 4300, 4400, 4500]);
    expect(log.keys.b.timing).toBeUndefined();
    expect(log.keys["b-"].timing).toEqual({ plain: { 100: 1 } });
    const engine = createWordEngine({ display: "し", reading: "し" });
    log.record("s", engine.inputKey("s"), 59700);
    log.interrupt();
    log.record("h", engine.inputKey("h"), 59950);
    log.record("i", engine.inputKey("i"), 60050);
    expect(log.keys.sh).toEqual({ count: 1, firstMiss: {} });
    expect(log.keys.hi.timing).toEqual({ plain: { 100: 1 } });
  });

  it("実際に正解になった別綴りを使い、時間切れの入力を残さない", () => {
    const log = enduranceLog(3);
    play(log, "し", "si", [100, 306]);
    const engine = createWordEngine({ display: "し", reading: "し" });
    log.record("s", engine.inputKey("s"), 179900);
    log.record("i", engine.inputKey("i"), 180000);
    expect(log.keys.si).toEqual({ count: 1, firstMiss: {}, timing: { plain: { 200: 1 } } });
    expect(log.keys.sh).toBeUndefined();
  });
});
