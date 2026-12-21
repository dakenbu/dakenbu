import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_PACKS } from "../../shared/presets";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { createWordEngine, wordKeystrokeRanges } from "../../shared/word-typing";
import { enduranceLog, minuteMs, totalCounts, type KeyCounts } from "./endurance-stats";
import {
  clearRecord, finishEndurance, packs, readEndurance, saveEndurance, saveKeyHistory,
} from "./endurance-storage";

const results = "dakenbu_endurance_v1";
const keys = "dakenbu_weakness_v1";
const daily = { minutes: 3, pack: "preset-ja-daily" };
const initial = { minutes: 5, pack: "all" };
const entries = new Map<string, string>();
const runs = (): KeyCounts[] => JSON.parse(entries.get(keys)!).runs;
const sample = (count: number) => ({ ki: { count, firstMiss: { o: 1 } } });

beforeEach(() => {
  entries.clear();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  } });
});
afterEach(() => { vi.unstubAllGlobals(); });

function run() {
  const log = enduranceLog(3);
  const engine = createWordEngine({ display: "きき", reading: "きき" });
  for (const key of "koikoi") log.record(key, engine.inputKey(key), 10);
  return log;
}

describe("耐久練習の問題集", () => {
  const all = packs.find(p => p.id === "all")!.words;

  it("標準問題とそのIDを保ち、耐久練習だけ分野別のお題を追加する", () => {
    expect(Object.fromEntries(packs.map(p => [p.id, p.words.length]))).toEqual({
      "preset-ja-daily": 512, "preset-ja-academic": 516, "preset-ja-it-ai": 500, all: 1528,
    });
    for (const { id, words } of PRESET_PACKS) {
      const pack = packs.find(p => p.id === id)!;
      expect(pack.words.slice(0, words.length)).toEqual(words.map((word, i) => ({ ...word, id: id + "-w-" + (i + 1) })));
    }
    expect(all).toEqual(packs.filter(p => p.id !== "all").flatMap(p => p.words));
    expect(new Set(all.map(word => word.id)).size).toBe(all.length);
    expect(new Set(all.map(word => word.display)).size).toBe(all.length);
    expect(new Set(all.map(word => word.reading)).size).toBe(all.length);
  });

  it.each(["preset-ja-daily", "preset-ja-academic"])("%s で標準ガイドにFを含むお題を26問以上出せる", id => {
    const { words } = packs.find(p => p.id === id)!;
    const withF = words.filter(word => createWordEngine(word).getDisplayState().remainingRomaji.includes("f"));
    expect(withF.length).toBeGreaterThanOrEqual(26);
  });

  it("どの分野も最短の綴りで毎秒12打を10分続けて一巡しない", () => {
    for (const { title, words } of packs.filter(p => p.id !== "all")) {
      const shortest = words.reduce((sum, word) => sum + wordKeystrokeRanges(word)[0].min, 0);
      expect(shortest, title).toBeGreaterThan(12 * 60 * 10);
    }
  });

  it.each([
    ["ポーチのファスナーが開かない", "あかない", "ひらかない"],
    ["既存の分類を再検討する", "きそん", "きぞん"],
    ["抵抗の温度依存性", "いぞん", "いそん"],
  ])("「%s」は最初のガイドを保ち、別の読みでも最後まで打てる", (display, primary, other) => {
    const word = all.find(w => w.display === display)!;
    const engine = createWordEngine(word);
    expect(engine.getDisplayState().reading).toContain(primary);
    const reading = word.reading.replace(primary, other);
    const guide = new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;
    for (const key of guide) expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.getDisplayState()).toMatchObject({ isCompleted: true, reading });
  });

  it("全問のガイドが重複なく打てて、英字とハイフンの連続した正打を一組ずつ集計する", () => {
    const log = enduranceLog(10);
    const guides = all.map(word => createWordEngine(word).getDisplayState().remainingRomaji);
    expect(new Set(guides).size).toBe(all.length);
    // Fit a full pass into ten minutes while keeping the input clock at 20 ms per key.
    const elapsedPerKey = 10 * minuteMs / guides.reduce((sum, guide) => sum + guide.length, 0);
    let correct = 0;
    let eligible = 0;
    for (const [i, word] of all.entries()) {
      const engine = createWordEngine(word);
      const guide = guides[i];
      expect(guide, word.display).toMatch(/^[ -~]+$/);
      for (const key of guide) {
        log.record(key, engine.inputKey(key), correct * elapsedPerKey, correct * 20);
        correct++;
        if (/^[a-z-]$/i.test(key)) eligible++;
      }
      expect(engine.isCompleted(), word.display).toBe(true);
    }
    const report = finishEndurance({ minutes: 10, pack: "all" }, log);
    expect(report.intervals.every(row => row.correct > 0)).toBe(true);
    expect(totalCounts(report.intervals)).toEqual({ correct, misses: 0 });
    const [stored] = runs();
    expect(Object.values(stored).reduce((n, row) => n + row.count, 0)).toBe(eligible);
    const totals = { plain: 0, afterRepeat: 0, afterN: 0 };
    for (const [key, { count, timing }] of Object.entries(stored)) {
      const plain = timing?.plain?.[20] ?? 0;
      const afterRepeat = timing?.afterRepeat?.[20] ?? 0;
      const afterN = timing?.afterN?.[20] ?? 0;
      expect(plain + afterRepeat + afterN, key).toBe(key.length === 2 ? count : 0);
      totals.plain += plain;
      totals.afterRepeat += afterRepeat;
      totals.afterN += afterN;
    }
    expect(totals).toEqual({ plain: 34_752, afterRepeat: 325, afterN: 987 });
    expect(stored.ki.timing).toEqual({ plain: { 20: 377 }, afterRepeat: { 20: 7 }, afterN: { 20: 11 } });
  });
});

describe("耐久練習のブラウザ保存", () => {
  it("既存の履歴と併存し、完走時だけ入力順や時刻を含まない間隔の分布を保存する", () => {
    saveKeyHistory(sample(2));
    const log = enduranceLog(3);
    for (const [word, offset] of [["nki", 10000], ["kki", 20000], ["ki", 30000]] as const) {
      const engine = createWordEngine({ display: word, reading: word });
      for (const [i, key] of [...word].entries()) log.record(key, engine.inputKey(key), offset + i * 127);
    }
    finishEndurance(daily, log, 40100);
    expect(runs()).toEqual([sample(2)]);
    const report = finishEndurance(daily, log);
    expect(report.storageError).toBe(false);
    expect(JSON.stringify([report, readEndurance()])).not.toContain("timing");
    const expected = {
      count: 3, firstMiss: {}, timing: { plain: { 120: 1 }, afterRepeat: { 120: 1 }, afterN: { 120: 1 } },
    };
    expect(runs()[1].ki).toEqual(expected);
    expect(entries.get(keys)).not.toMatch(/10000|20000|30000|127|nki|kki/);
    saveKeyHistory(sample(3));
    expect(runs()[0]).toEqual(sample(2));
    expect(runs()[1].ki).toEqual(expected);
    expect(Object.keys(runs()[1].ki.timing!)).toEqual(["plain", "afterRepeat", "afterN"]);
    expect(clearRecord("keys")).toBe(true);
    expect(entries.has(keys)).toBe(false);
    expect(readEndurance().records["3:preset-ja-daily"]).toEqual(report.intervals);
  });

  it("不正な時間帯、件数、余分なデータは残さず、元の正打と打ち直しは復元する", () => {
    const invalid = [null, [], { plain: 1 }, { plain: { 125: 1 } }, { plain: { 1500: 1 } },
      { plain: { "-10": 1 } }, { plain: { 100: 0 } }, { plain: { 100: 1.5 } },
      { afterN: { 100: 1 }, plain: { 200: 1 } }, { afterRepeat: { time: "text" } }];
    const old = invalid.map(timing => ({ ki: { ...sample(2).ki, timing } }));
    entries.set(keys, JSON.stringify({ runs: [...old, {
      k: { count: 1, firstMiss: {}, timing: { plain: { 0: 1 } } },
      ki: { ...sample(2).ki, timing: { plain: { 130: 1 }, raw: ["discard"] } },
    }] }));
    saveKeyHistory(sample(1));
    expect(runs()).toEqual([...invalid.map(() => sample(2)), {
      k: { count: 1, firstMiss: {} },
      ki: { ...sample(2).ki, timing: { plain: { 130: 1 } } },
    }, sample(1)]);
  });

  it("初回は5分・すべてになる", () => {
    expect(readEndurance()).toEqual({ conditions: initial, records: {} });
  });

  it.each([15, 30])("以前の%d分設定は10分に切り替え、完走記録は元の時間のまま残す", minutes => {
    const records = { [minutes + ":" + daily.pack]: Array(minutes).fill({ correct: 180, misses: 2 }) };
    entries.set(results, JSON.stringify({ conditions: { ...daily, minutes }, records }));
    const conditions = { ...daily, minutes: 10 };
    expect(readEndurance()).toEqual({ conditions, records });
    expect(saveEndurance(conditions).previous).toBeUndefined();
    expect(readEndurance().records).toEqual(records);
  });

  it("同じ時間・問題集の最後の完走だけを比較し、途中終了や無入力では両方の記録を保つ", () => {
    const first = finishEndurance(daily, run());
    expect(first).toMatchObject({ completed: true, durationMs: 180_000, previous: undefined, storageError: false });
    expect(saveEndurance({ ...daily, pack: "all" }).previous).toBeUndefined();
    expect(saveEndurance({ ...daily, minutes: 5 }).previous).toBeUndefined();
    expect(readEndurance().conditions).toEqual({ ...daily, minutes: 5 });
    const snapshot = [...entries];
    const partial = finishEndurance(daily, run(), minuteMs + 700);
    expect(partial).toMatchObject({ completed: false, durationMs: 60_700, previous: undefined });
    expect(partial.corrections).toEqual([{ pair: "ki", count: 2, retries: 2, common: ["o", 2] }]);
    expect(partial.intervals).toHaveLength(2);
    expect(finishEndurance(daily, run(), minuteMs).intervals).toHaveLength(1);
    finishEndurance(daily, enduranceLog(3));
    expect([...entries]).toEqual(snapshot);
    const next = run();
    next.intervals[2].correct = 9;
    expect(finishEndurance(daily, next).previous).toEqual(first.intervals);
    expect(readEndurance().records).toEqual({ "3:preset-ja-daily": next.intervals });
    expect(runs()).toHaveLength(2);
  });

  it("キー別と条件別の集計を独立して消せる", () => {
    finishEndurance(daily, run());
    expect(clearRecord("keys")).toBe(true);
    expect(entries.has(keys)).toBe(false);
    expect(readEndurance().conditions).toEqual(daily);
    saveKeyHistory(sample(2));
    expect(clearRecord("endurance")).toBe(true);
    expect(readEndurance()).toEqual({ conditions: initial, records: {} });
    expect(runs()).toEqual([sample(2)]);
  });

  it.each([0, minuteMs, 2 * minuteMs])("打鍵と途中終了が同じ時刻（%d ms）でも最後の打鍵を落とさない", elapsed => {
    const log = enduranceLog(3);
    const engine = createWordEngine({ display: "き", reading: "き" });
    for (const key of "koi") log.record(key, engine.inputKey(key), elapsed);
    const result = finishEndurance(daily, log, elapsed);
    expect(result.intervals).toHaveLength(elapsed / minuteMs + 1);
    expect(result.intervals.at(-1)).toEqual({ correct: 2, misses: 1 });
    expect(result.completed).toBe(false);
    expect(entries.size).toBe(0);
  });

  it("新しい回から5千打までを丸ごと残し、最低2回、最大20回を守る", () => {
    saveKeyHistory({});
    expect(entries.has(keys)).toBe(false);
    for (let n = 1; n <= 24; n++) saveKeyHistory(sample(n));
    expect(runs()).toHaveLength(20);
    expect(runs()[0]).toEqual(sample(5));
    saveKeyHistory(sample(3000));
    saveKeyHistory(sample(1999));
    expect(runs()).toEqual([sample(24), sample(3000), sample(1999)]);
    saveKeyHistory(sample(1));
    expect(runs()).toEqual([sample(3000), sample(1999), sample(1)]);
    saveKeyHistory(sample(10_000));
    expect(runs()).toEqual([sample(1), sample(10_000)]);
  });

  it("壊れた保存値や不正な回を除き、キー順で必要な数値だけを残す", () => {
    entries.set(results, "{");
    expect(readEndurance().conditions).toEqual(initial);
    entries.set(results, JSON.stringify({
      conditions: { minutes: 99, pack: "unknown" },
      records: { "3:all": [{ correct: 2, misses: 1 }], "3:preset-ja-daily": Array(3).fill({ correct: -1, misses: 0 }) },
    }));
    expect(readEndurance()).toEqual({ conditions: initial, records: {} });
    entries.set(keys, JSON.stringify({ runs: [null, sample(0), { ki: { count: 1, firstMiss: { o: 2 } } },
      { ki: { count: 1, firstMiss: {}, input: "discard" } }, { text: "discard" }] }));
    saveKeyHistory({ zu: { count: 2, firstMiss: { u: 1, o: 1 } }, ...sample(1) });
    expect(entries.get(keys)).toBe(JSON.stringify({ runs: [
      { ki: { count: 1, firstMiss: {} } }, { ...sample(1), zu: { count: 2, firstMiss: { o: 1, u: 1 } } },
    ] }));
  });

  it("保存領域が使えないときも今回の記録票を返す", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("blocked"); } });
    expect(readEndurance().conditions).toEqual(initial);
    const report = finishEndurance(daily, run());
    expect(report.storageError).toBe(true);
    expect(report.intervals[0]).toEqual({ correct: 4, misses: 2 });
    expect(report.corrections[0].retries).toBe(2);
    expect(clearRecord("endurance")).toBe(false);
  });
});
