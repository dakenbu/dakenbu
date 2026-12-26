import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_PACKS } from "../../shared/presets";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { createWordEngine, wordKeystrokeRanges } from "../../shared/word-typing";
import { enduranceLog, minuteMs, totalCounts, type KeyCounts } from "./endurance-stats";
import {
  clearRecord, enduranceResult, packs, readEndurance, saveEndurance, saveKeyHistory, updateEndurance,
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

function finishEndurance(...args: Parameters<typeof enduranceResult>) {
  const { report, save } = enduranceResult(...args);
  return save?.() ?? report;
}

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
    expect(clearRecord("keys")).toEqual({ shared: true, kana: true });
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
    expect(clearRecord("keys")).toEqual({ shared: true, kana: true });
    expect(entries.has(keys)).toBe(false);
    expect(readEndurance().conditions).toEqual(daily);
    saveKeyHistory(sample(2));
    expect(clearRecord("endurance")).toEqual({ shared: true, kana: true, cheers: true });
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
    expect(clearRecord("endurance")).toEqual({ shared: false, kana: false, cheers: false });
  });
});

describe("かな入力の耐久練習", () => {
  const history = "dakenbu_weakness_jis_kana_v1";
  const kanaResults = "dakenbu_endurance_jis_kana_v1";

  function kanaRun() {
    const log = enduranceLog(3, "kana");
    const hit = { accepted: true, expectedKey: "っ", wordCompleted: false };
    // がっこう。Shift なしの「つ」を2回打ってから打ち直す。
    for (const t of [0, 5000]) {
      log.record("KeyT", hit, t);
      log.record("BracketLeft", hit, t + 125);
      log.record("KeyZ", { ...hit, accepted: false }, t + 200);
      log.record("KeyZ", { ...hit, accepted: false }, t + 245);
      log.record("+KeyZ", hit, t + 260);
      log.record("KeyB", hit, t + 390);
      log.record("Digit4", { ...hit, wordCompleted: true }, t + 490);
    }
    return log;
  }

  it("同じ時間と問題集でも前回比とキー集計を混ぜず、従来の記録も残す", () => {
    const original = finishEndurance(daily, run());
    const romajiKeys = entries.get(keys);
    const first = finishEndurance(daily, kanaRun());
    expect(first.previous).toBeUndefined();
    expect(first.method).toBe("kana");
    expect(first.intervals[0]).toEqual({ correct: 10, misses: 4 });
    expect(first.corrections).toEqual([{ pair: "BracketLeft/+KeyZ", count: 2, retries: 2, common: ["KeyZ", 2] }]);
    expect(entries.get(keys)).toBe(romajiKeys);
    expect(readEndurance().records).toEqual({ "3:preset-ja-daily": original.intervals });
    expect(JSON.parse(entries.get(kanaResults)!).records).toEqual({ "3:preset-ja-daily": first.intervals });
    saveEndurance({ ...daily, minutes: 5 });
    expect(finishEndurance(daily, run()).previous).toEqual(original.intervals);
    expect(finishEndurance(daily, kanaRun()).previous).toEqual(first.intervals);

    const historyRuns = JSON.parse(entries.get(history)!).runs;
    expect(historyRuns).toHaveLength(2);
    expect(historyRuns[0]).toEqual(historyRuns[1]);
    expect(historyRuns[0]["KeyT/BracketLeft"].timing).toEqual({ plain: { 120: 2 } });
    expect(historyRuns[0]["BracketLeft/+KeyZ"].firstMiss).toEqual({ KeyZ: 2 });
    expect(historyRuns[0]["+KeyZ/KeyB"].timing).toBeUndefined();
    expect(historyRuns[0]["Digit4/KeyT"]).toBeUndefined();

    expect(clearRecord("keys")).toEqual({ shared: true, kana: true });
    expect(entries.has(history) || entries.has(keys)).toBe(false);
    expect(entries.has(results) && entries.has(kanaResults)).toBe(true);
    expect(clearRecord("endurance")).toEqual({ shared: true, kana: true, cheers: true });
    expect(entries.has(results) || entries.has(kanaResults)).toBe(false);
    expect(readEndurance().records).toEqual({});
  });

  it("公開前から開いたタブが旧形式の記録を書き戻しても、かなの前回記録が残る", () => {
    const kana = finishEndurance(daily, kanaRun());
    const legacy = finishEndurance(daily, run());
    entries.set(results, JSON.stringify({
      conditions: initial, records: { "3:preset-ja-daily": legacy.intervals },
    }));
    expect(readEndurance().conditions).toEqual(initial);
    expect(finishEndurance(daily, kanaRun()).previous).toEqual(kana.intervals);
    expect(finishEndurance(daily, run()).previous).toEqual(legacy.intervals);
  });

  it("読み出しだけ失敗しても、かなの完走で既存の記録を空にしない", () => {
    finishEndurance(daily, run());
    finishEndurance(daily, kanaRun());
    const previous = new Map(entries);
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw new Error("read failed"); });
    expect(saveEndurance({ minutes: 10, pack: "all" }).saved).toBe(false);
    expect(finishEndurance(daily, kanaRun())).toMatchObject({ conditionsSaved: false, storageError: true });
    expect(entries).toEqual(previous);
  });

  it("ロックを拒否されたら記録を上書きせず、未対応なら同期で保存する", async () => {
    const { report, save } = enduranceResult(daily, kanaRun());
    expect(report.saving).toBe(true);
    const request = vi.fn().mockRejectedValue(new Error("blocked"));
    Object.assign(window, { navigator: { locks: { request } } });
    const done = vi.fn();
    updateEndurance(save!, done);
    await Promise.resolve();
    expect(request).toHaveBeenCalledWith(results, save);
    expect(done).toHaveBeenCalledWith(undefined);
    expect(entries.size).toBe(0);
    Object.assign(window, { navigator: {} });
    updateEndurance(save!, done);
    expect(done).toHaveBeenLastCalledWith(expect.objectContaining({ saving: false, storageError: false }));
    expect(entries.has(kanaResults) && entries.has(history)).toBe(true);
  });

  it("かな完走記録だけ読めないときは既存の記録を保ち、条件とキー別履歴を更新する", () => {
    finishEndurance(daily, kanaRun());
    const previous = entries.get(kanaResults);
    vi.spyOn(window.localStorage, "getItem").mockImplementation(key => {
      if (key === kanaResults) throw new Error("read failed");
      return entries.get(key) ?? null;
    });
    expect(finishEndurance({ ...daily, pack: "all" }, kanaRun())).toMatchObject({ conditionsSaved: true, storageError: true });
    expect(entries.get(kanaResults)).toBe(previous);
    expect(JSON.parse(entries.get(history)!).runs).toHaveLength(2);
    expect(readEndurance().conditions.pack).toBe("all");
  });

  it("打ちかけの回は保存せず、不正な履歴の位置や余分な打鍵を除く", () => {
    entries.set(history, JSON.stringify({ runs: [
      { "KeyT/+Space": { count: 1, firstMiss: { "+KeyT": 1 } } },
      { "KeyT/KeyT/KeyT": { count: 1, firstMiss: {} } },
      { "+KeyT": { count: 1, firstMiss: { "++KeyT": 1 } } },
      { ki: { count: 1, firstMiss: {} } },
      { Numpad1: { count: 1, firstMiss: {} } },
    ] }));
    finishEndurance(daily, kanaRun(), 60_000);
    expect(entries.size).toBe(1);
    expect(JSON.parse(entries.get(history)!).runs).toHaveLength(5);
    finishEndurance(daily, kanaRun());
    const saved = JSON.parse(entries.get(history)!).runs;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual({ "KeyT/+Space": { count: 1, firstMiss: { "+KeyT": 1 } } });
  });
});

it.each([
  ["endurance", results], ["endurance", "dakenbu_endurance_jis_kana_v1"], ["endurance", "dakenbu_endurance_cheers_v1"],
  ["keys", keys], ["keys", "dakenbu_weakness_jis_kana_v1"],
] as const)("%s の消去で %s だけが失敗しても残りを消す", (which, blocked) => {
  const pair = which === "keys" ? [keys, "dakenbu_weakness_jis_kana_v1"]
    : [results, "dakenbu_endurance_jis_kana_v1", "dakenbu_endurance_cheers_v1"];
  for (const key of pair) entries.set(key, "saved");
  window.localStorage.removeItem = key => {
    if (key === blocked) throw new Error("blocked");
    entries.delete(key);
  };
  expect(clearRecord(which)).toEqual({
    shared: blocked !== pair[0], kana: blocked !== pair[1],
    cheers: which === "endurance" ? blocked !== pair[2] : undefined,
  });
  expect([...entries.keys()]).toEqual([blocked]);
});
