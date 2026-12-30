// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { clearOvertime, kanaOvertimeKey, overtimeKey, overtimePacks, readOvertime, saveOvertimeBest, selectOvertimePack } from "./overtime-storage";

const [daily, paper, itAI] = overtimePacks.map(p => p.id);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("標準の3問題集だけを出し、各問題に固有のIDを付ける", () => {
  expect(overtimePacks.map(p => [p.title, p.words.length])).toEqual([
    ["日常", 300], ["論文・レポート", 300], ["情報科学・AI", 300],
  ]);
  expect(new Set(overtimePacks.flatMap(p => p.words.map(w => w.id))).size).toBe(900);
  expect(readOvertime()).toEqual({ pack: daily, best: {} });
});

it("以前の値が不正な場合も有効な問題集ごとの記録だけは残す", async () => {
  for (const value of ["bad", "null", "[]", "42"]) {
    localStorage.setItem(overtimeKey, value);
    expect(readOvertime()).toEqual({ pack: daily, best: {} });
  }
  for (const invalid of [29, 32.5, "40", Number.MAX_SAFE_INTEGER + 1, {}, null]) {
    localStorage.setItem(overtimeKey, JSON.stringify({ pack: "invalid", best: { unknown: 78, [paper]: 42, [daily]: invalid } }));
    expect(readOvertime()).toEqual({ pack: daily, best: { [paper]: 42 } });
  }
  expect(await saveOvertimeBest("unknown", 53)).toBeNull();
  expect(await saveOvertimeBest(daily, 29)).toBeNull();
  expect(await selectOvertimePack("unknown")).toBeNull();
});

it("ロックなしでも選択・同点・自己ベスト未満で最長記録を下げず、消去は延長戦だけに限る", async () => {
  vi.stubGlobal("navigator", {});
  localStorage.setItem("dakenbu_weakness_v1", "untouched");
  expect(await saveOvertimeBest(daily, 30)).toEqual({ best: 30, gain: 0 });
  expect(await saveOvertimeBest(daily, 44)).toEqual({ best: 44, gain: 14 });
  expect(await selectOvertimePack(paper)).toBe(true);
  expect(await saveOvertimeBest(paper, 32)).toEqual({ best: 32, gain: 0 });
  expect(await saveOvertimeBest(daily, 44)).toEqual({ best: 44, gain: 0 });
  expect(await saveOvertimeBest(daily, 38)).toEqual({ best: 44, gain: 0 });
  expect(JSON.parse(localStorage.getItem(overtimeKey)!)).toEqual({ pack: paper, best: { [daily]: 44, [paper]: 32 } });
  expect(await clearOvertime()).toEqual({ shared: true, kana: true });
  expect(localStorage.getItem(overtimeKey)).toBeNull();
  expect(localStorage.getItem("dakenbu_weakness_v1")).toBe("untouched");
});

it("選択・更新・消去は同じロックの内側で最新値を読み直す", async () => {
  const request = vi.fn(async (_: string, action: () => unknown) => {
    await Promise.resolve();
    return action();
  });
  vi.stubGlobal("navigator", { locks: { request } });
  const pending = saveOvertimeBest(daily, 35);
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: itAI, best: { [daily]: 52 } }));
  expect(await pending).toEqual({ best: 52, gain: 0 });
  expect(await selectOvertimePack(paper)).toBe(true);
  expect(readOvertime()).toEqual({ pack: paper, best: { [daily]: 52 } });
  expect(await clearOvertime()).toEqual({ shared: true, kana: true });
  expect(request.mock.calls.map(([key]) => key)).toEqual([overtimeKey, overtimeKey, overtimeKey]);
});

it("読めない記録を上書きせず、読み書き・消去・ロックの失敗を伝える", async () => {
  const blocked = () => { throw new Error("storage unavailable"); };
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  const write = vi.spyOn(Storage.prototype, "setItem");
  expect(readOvertime()).toBeNull();
  expect(await saveOvertimeBest(daily, 44)).toBeNull();
  expect(await selectOvertimePack(itAI)).toBeNull();
  expect(write).not.toHaveBeenCalled();
  read.mockRestore();
  write.mockImplementation(blocked);
  expect(await saveOvertimeBest(daily, 44)).toBeNull();
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(blocked);
  expect(await clearOvertime()).toEqual({ shared: false, kana: false });
  vi.stubGlobal("navigator", { locks: { request: blocked } });
  expect(await clearOvertime()).toBeNull();
  expect(await selectOvertimePack(daily)).toBeNull();
});

it("かな入力の保存先から負の秒数と未知の問題集を除き、有効な記録を引き継ぐ", async () => {
  localStorage.setItem(kanaOvertimeKey, JSON.stringify({ best: { [daily]: -2, unknown: 90, [paper]: 42 } }));
  expect(readOvertime()).toEqual({ pack: daily, best: { ["kana:" + paper]: 42 } });
  expect(await saveOvertimeBest(daily, 32, "kana")).toEqual({ best: 32, gain: 0 });
  expect(JSON.parse(localStorage.getItem(kanaOvertimeKey)!)).toEqual({ best: { [paper]: 42, [daily]: 32 } });
});

it("かな入力の最長記録を英字・ローマ字から分け、問題集の変更や消去が両方に反映される", async () => {
  localStorage.setItem(overtimeKey, JSON.stringify({
    pack: daily, best: { [daily]: 49, "kana:unknown": 90, ["kana:" + paper]: -2 },
  }));
  expect(await saveOvertimeBest(daily, 32, "kana")).toEqual({ best: 32, gain: 0 });
  await selectOvertimePack(paper);
  expect(await saveOvertimeBest(daily, 35, "kana")).toEqual({ best: 35, gain: 3 });
  expect(await saveOvertimeBest(daily, 36)).toEqual({ best: 49, gain: 0 });
  expect(readOvertime()).toEqual({ pack: paper, best: { [daily]: 49, ["kana:" + daily]: 35 } });
  expect(await clearOvertime()).toEqual({ shared: true, kana: true });
  expect(readOvertime()).toEqual({ pack: daily, best: {} });
});

it("公開前から開いたタブが旧形式の記録を書き戻しても、かなの最長記録が残る", async () => {
  await saveOvertimeBest(daily, 47, "kana");
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: paper, best: { [daily]: 42 } }));
  expect(await saveOvertimeBest(daily, 35, "kana")).toEqual({ best: 47, gain: 0 });
  expect(readOvertime()).toEqual({ pack: paper, best: { [daily]: 42, ["kana:" + daily]: 47 } });
});

it.each([overtimeKey, kanaOvertimeKey])("延長戦で %s だけ消せないときはもう一方を消す", async blocked => {
  const remove = localStorage.removeItem.bind(localStorage);
  for (const key of [overtimeKey, kanaOvertimeKey]) localStorage.setItem(key, "saved");
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(key => {
    if (key === blocked) throw new Error("blocked");
    remove(key);
  });
  expect(await clearOvertime()).toEqual({ shared: blocked !== overtimeKey, kana: blocked !== kanaOvertimeKey });
  expect(Object.keys(localStorage)).toEqual([blocked]);
});
