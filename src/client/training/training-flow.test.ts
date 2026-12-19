// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { handFrame } from "./hand-frames";
import * as canvas from "./hand-canvas";
import { Hands } from "./Hands";
import { KeyboardDiagram } from "./KeyboardDiagram";
import { fresh, readProgress, saveProgress } from "./progress";
import { keepRetry } from "./room-pass-retry";
import type { TrainingRoom } from "./RoomTraining";
import TrainingPage from "./TrainingPage";

let root: Root;
let host: HTMLDivElement;
const rightHand = vi.fn(async (_frame: number) => {});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(canvas, "createSheetLoader").mockReturnValue(async () => null);
  vi.spyOn(canvas, "handPainter").mockImplementation((_, right) => ({
    show: right ? rightHand : async () => {}, cancel() {},
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  rightHand.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function room(previous = "test1"): TrainingRoom {
  return {
    slug: "lab", name: "研究室", anonymousToken: "test", returnTo: "/r/lab",
    member: { id: "member", nickname: "部員", linkedUserId: null, training: {
      passes: [{ examId: previous, guided: true }], bestGrade: previous === "test1" ? 1 : 2,
      notification: { provider: "slack", target: "target" },
    } },
  };
}

const mount = (room?: TrainingRoom) => act(async () => { root.render(createElement(TrainingPage, { room })); });
const click = (text: string) => act(async () => {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === text);
  expect(button?.disabled, text).toBe(false);
  button!.click();
});

const legacyMarker = JSON.stringify({ generation: "000000000000", state: "legacy" });
const cleared = JSON.stringify({ generation: "000000000001", state: "cleared" });
const notify = (key: string, oldValue: string | null, newValue: string | null) => act(async () => {
  window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea: localStorage }));
});

function failStorageWrite(key?: string) {
  const set = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (this === localStorage && k === key && !JSON.parse(v).state) throw new DOMException("quota", "QuotaExceededError");
    set.call(this, k, v);
  });
}

// Use the on-screen prompt so the test follows the actual shuffle.
async function finish(miss?: string) {
  const input = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  act(() => input.focus());
  for (let count = 0; count < 15 && input.isConnected; count++) {
    const word = host.querySelector(".drill-spelling > div")!.textContent!.replaceAll("␣", " ");
    const keys = miss && word.includes(miss) ? word.replace(miss, miss.toLowerCase().repeat(5) + miss) : word;
    for (const key of keys) {
      act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    }
  }
  await act(async () => {});
  expect(host.querySelector("#training-result")).not.toBeNull();
}

it("任意の日本語練習は4課題を初めて終えたときだけ結果に実績を表示する", async () => {
  saveProgress({ ...fresh(), completed: ["kana", "long", "sounds"], exams: { test2: ["guided"] } });
  await mount();
  await click("講義で使う言葉");
  await finish();
  expect(host.querySelector(".drill-sheet")?.textContent).toContain("実績解除　日本語練習");
  await click("もう一度");
  await finish();
  expect(host.querySelector(".drill-sheet")?.textContent).not.toContain("実績解除");
  await click("練習一覧へ");
  expect(host.querySelector("#stage-kana")?.textContent).toContain("実績解除");
});

it.each(["v1", "v2", "v2 同時受信"])("別タブでの消去失敗なら再送用の記録を保ち、%s の消去が確定したら破棄する", async version => {
  const r = room("test2");
  const oldKey = "dakenbu_training_v1:" + r.member.id;
  const key = "dakenbu_training_v2:" + r.member.id;
  const retry = "dakenbu_training_retry:" + r.member.id + ":test1";
  const pass = { examId: "test1", guided: false, correctKeys: 40, missKeys: 0 };
  localStorage.setItem(oldKey, JSON.stringify({ guide: true, completed: ["intro"], resume: "semicolon",
    exams: { test1: ["solo"] } }));
  keepRetry(r.member.id, pass);
  keepRetry("other", pass);
  await mount(r);
  expect(host.textContent).toContain("もう一度保存する");
  // Fail the actual removal, first before migration and then after
  // starting an exercise. Neither path needs to roll back a v2 write.
  const failRemoval = () => {
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(saveProgress(null, r.member.id)).toBe(false);
    expect(remove).toHaveBeenCalledWith(oldKey);
    remove.mockRestore();
  };
  failRemoval();
  expect(localStorage.getItem(key)).toBe(legacyMarker);
  await notify(key, null, legacyMarker);
  expect(host.textContent).toContain("もう一度保存する");
  expect(sessionStorage.getItem(retry)).not.toBeNull();

  await click("F と J から始める");
  const practice = host.querySelector(".drill-practice");
  expect(practice).not.toBeNull();
  const saved = localStorage.getItem(key);
  expect(saved).not.toBeNull();
  failRemoval();
  expect(localStorage.getItem(key)).toBe(saved);
  await notify(key, legacyMarker, saved);
  expect(host.querySelector(".drill-practice")).toBe(practice);
  expect(sessionStorage.getItem(retry)).not.toBeNull();
  const old = localStorage.getItem(oldKey);
  if (version === "v1") localStorage.removeItem(oldKey);
  else expect(saveProgress(null, r.member.id)).toBe(true);
  if (version === "v2 同時受信") await notify(key, saved, cleared);
  await notify(oldKey, old, null);
  if (version === "v2") await notify(key, saved, cleared);
  expect(host.querySelector(".drill-practice")).toBeNull();
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(host.querySelector(".drill > header")?.textContent).toContain("腕前　2級");
  expect(sessionStorage.getItem(retry)).toBeNull();
  expect(sessionStorage.getItem("dakenbu_training_retry:other:test1")).not.toBeNull();
});

const saveModes = ["ロック待ち", "v1 保存失敗", "v2 保存失敗", "保存成功"];
it.each(["新版", "旧版"].flatMap(source => saveModes.map(mode => ({ source, mode }))))(
  "1回の消去に伴う2通の通知の間に始めた練習を中断しない（$source / $mode）", async ({ source, mode }) => {
    const key = "dakenbu_training_v2";
    const oldKey = "dakenbu_training_v1";
    expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(true);
    await mount();
    const previous = localStorage.getItem(key);
    const legacy = localStorage.getItem(oldKey);
    if (source === "旧版") {
      localStorage.removeItem(oldKey);
      await notify(oldKey, legacy, null);
      // Another new tab confirmed this legacy deletion under the shared lock.
      expect(localStorage.getItem(key)).toBe(cleared);
    } else {
      expect(saveProgress(null)).toBe(true);
      await notify(key, previous, cleared);
    }

    let release: (() => void) | undefined;
    if (mode === "ロック待ち") {
      vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
        new Promise<boolean>(resolve => { release = () => resolve(write()); }) } });
    }
    const quota = failStorageWrite(mode === "v1 保存失敗" ? oldKey : mode === "v2 保存失敗" ? key : undefined);
    await click("F と J から始める");
    const practice = host.querySelector(".drill-practice");
    expect(practice).not.toBeNull();
    if (mode === "ロック待ち") expect(release).toBeDefined();
    if (mode.includes("失敗")) expect(host.textContent).toContain("進捗を保存できません");
    if (source === "旧版") await notify(key, previous, cleared);
    else await notify(oldKey, legacy, null);
    quota.mockRestore();
    await act(async () => { release?.(); });
    expect(host.querySelector(".drill-practice")).toBe(practice);

    if (mode === "v2 保存失敗") {
      const recreated = localStorage.getItem(oldKey);
      expect(recreated).not.toBeNull();
      localStorage.removeItem(oldKey);
      await notify(oldKey, recreated, null);
      expect(host.querySelector(".drill-practice")).toBeNull();
    }
  },
);

it.each(["移行前", "移行後"])("旧版から履歴を消した直後は、通知が届く前でも再送しない（%s）", async when => {
  const r = room("test2");
  const p = fresh();
  p.exams.test1 = ["solo"];
  const oldKey = "dakenbu_training_v1:" + r.member.id;
  localStorage.setItem(oldKey, JSON.stringify(p));
  if (when === "移行後") expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "test1", guided: false, correctKeys: 40, missKeys: 0 });
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
  await mount(r);
  localStorage.removeItem(oldKey);
  await click("もう一度保存する");
  expect(save).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:test1")).toBeNull();
});

it.each([["jis", "_A", true], ["jis", "A", false], ["us", "_A", false]] as const)(
  "%s の %s で図の右 Shift と運指の位置を一致させる", (layout, keys, wide) => {
    const props = { active: "A", layout, keys };
    act(() => root.render(createElement(KeyboardDiagram, props,
      createElement(Hands, { ...props, paused: false, correct: 0 }))));
    expect(!!host.querySelector("[data-wide] .shift.right.held")).toBe(wide);
    expect(rightHand).toHaveBeenCalledWith(handFrame(wide ? "ShiftRightJis" : "ShiftRight") + 2);
  },
);

it.each([["test1", "test2", "1級"]])(
  "打数を失った %s の受け直しでは普段のガイドをオフにしない", async (id, previous, label) => {
    const r = room(previous);
    saveProgress({ ...fresh(), exams: { [id]: ["solo"] } }, r.member.id);
    await mount(r);
    await click(label + "の力だめしをガイドなしで受け直す");
    expect(host.querySelector(".drill-keys")).toBeNull();
    expect(readProgress(r.member).guide).toBe(true);
    await click("中断して一覧へ");
    await click("F と J から始める");
    expect(host.querySelector(".drill-keys")).not.toBeNull();
  },
);

it("ガイドなしの受け直しで不合格になっても「もう一度」で同じ条件を保ち、合格を保存する", async () => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  saveProgress({ ...fresh(), exams: { test1: ["solo"] } }, r.member.id);
  await mount(r);
  await click("1級の力だめしをガイドなしで受け直す");
  await finish("A");
  expect(host.querySelector("#training-result")?.textContent).toBe("力だめしの記録");
  expect(save).not.toHaveBeenCalled();
  await click("もう一度");
  expect(host.querySelector(".drill-keys")).toBeNull();
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1]).toMatchObject({ examId: "test1", guided: false });
  expect(readProgress(r.member).guide).toBe(true);
});
