// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { soundEngine } from "../lib/sound";
import * as queue from "../lib/typing-queue";
import OvertimePractice from "./OvertimePractice";
import { createOvertime } from "./overtime";
import { overtimeKey, overtimePacks, readOvertime } from "./overtime-storage";

const words = [
  { id: "first", display: "最初", reading: "あ".repeat(15) },
  { id: "next", display: "次のお題", reading: "い".repeat(15) },
];
const [daily, academic] = overtimePacks.map(p => p.id);
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubEnv("APP_URL", "https://typing.example.org");
  window.history.replaceState({}, "", "/practice/overtime?invite=secret#note");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(queue, "shuffle").mockReturnValue(words);
  vi.spyOn(soundEngine, "preload").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

const get = (css: string) => host.querySelector<HTMLElement>(css)!;
const input = () => host.querySelector("input")!;
const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label || b.getAttribute("aria-label") === label)!;
const click = (target: HTMLElement) => act(() => target.click());
const mount = () => act(() => root.render(createElement(StrictMode, null, createElement(OvertimePractice))));
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const countdown = () => click(get(".exercise-start"));
const start = () => {
  countdown();
  advance(3000);
};
const time = () => get(".overtime-clock b").textContent;
const hint = () => get(".overtime-interval strong").textContent;
const share = () => new URL(host.querySelector<HTMLAnchorElement>(".overtime-result a[target=_blank]")!.href).searchParams.get("text")!;
const settle = () => act(async () => { await Promise.resolve(); });

function press(key: string, target: EventTarget = document.activeElement!, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, code: "Key" + key.toUpperCase(), bubbles: true, cancelable: true, ...options });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function edit(value: string, inputType = "insertText", isComposing = false) {
  act(() => {
    input().value = value;
    input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: value, isComposing }));
  });
}

function compose(type: "compositionstart" | "compositionend", data = "") {
  act(() => { input().dispatchEvent(new CompositionEvent(type, { bubbles: true, data })); });
}

function visibility(hidden: boolean, at = performance.now()) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  const event = new Event("visibilitychange");
  Object.defineProperty(event, "timeStamp", { value: at });
  act(() => { document.dispatchEvent(event); });
}

function openCountdownSettings() {
  const dialog = get("dialog") as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; button("完了").focus(); };
  dialog.close = () => { dialog.open = false; button("練習設定").focus(); };
  click(button("練習設定"));
  expect(dialog.open).toBe(true);
  expect(get(".settings-timing")).toBeNull();
  return dialog;
}

// Hold a real operation, including its storage error, until after the next UI action.
function holdStorage() {
  const waiting: (() => void)[] = [];
  vi.stubGlobal("navigator", { locks: { request: (_: string, task: () => unknown) =>
    new Promise((resolve, reject) => {
      waiting.push(() => Promise.resolve().then(task).then(resolve, reject));
    }) } });
  return () => act(async () => { waiting.shift()!(); });
}

function type(text: string) {
  for (const key of text) edit(key);
}

function expectNoPrompt() {
  expect(host.querySelector(".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt")).toBeNull();
  expect(input().hasAttribute("aria-describedby")).toBe(false);
  expect(host.textContent).not.toContain(words[0].display);
  expect(host.textContent).not.toContain(words[1].display);
}

it("Spaceで1回だけ打鍵音を鳴らし、3、2、1の後に同じ入力欄で第1問と30秒の計時を始める", () => {
  const tap = vi.spyOn(soundEngine, "playStartKey");
  const cue = vi.spyOn(soundEngine, "playStart");
  mount();
  expect(get(".stage-title").textContent).toBe("日常　30秒");
  expect(host.textContent).toContain("3秒のカウントダウン後に出題します");
  expectNoPrompt();
  const field = input();
  for (const target of [button("日常"), get("summary"), field, get("[role=switch]")]) {
    for (const key of [" ", "Enter"]) expect(press(key, target).defaultPrevented).toBe(false);
  }
  press(" ", document.body, { repeat: true });
  press(" ", document.body, { isComposing: true });
  press(" ", document.body, { shiftKey: true });
  expect(tap).not.toHaveBeenCalled();
  expect(press(" ", document.body).defaultPrevented).toBe(true);
  expect(tap).toHaveBeenCalledOnce();
  expect(get(".overtime-options fieldset")).toBeNull();
  expect(get(".overtime-storage")).toBeNull();
  for (const seconds of [3, 2, 1]) {
    expect(document.activeElement).toBe(field);
    expect(get(".start-countdown").textContent).toBe(`開始まで${seconds}秒`);
    expectNoPrompt();
    expect(time()).toBe("30.0");
    expect(hint()).toBe("あと15打で＋2秒");
    press(" ", field, { repeat: true });
    press("Enter");
    press("x");
    edit(" ");
    edit("a");
    edit("漢", "insertCompositionText", true);
    compose("compositionend", "漢");
    press("Escape", field, { isComposing: true });
    advance(seconds === 1 ? 999 : 1000);
  }
  expectNoPrompt();
  expect(tap).toHaveBeenCalledOnce();
  expect(cue).not.toHaveBeenCalled();
  advance(1);
  expect(input()).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(get(".start-countdown")).toBeNull();
  expect(cue).toHaveBeenCalledOnce();
  expect(cue).toHaveBeenCalledWith({ skipIfSuspended: true });
  expect(get(".prompt-japanese").textContent).toBe("最初");
  expect(get(".prompt-reading").textContent).toBe(words[0].reading);
  expect(get(".prompt-guide").textContent).toBe("a".repeat(15));
  expect(get(".next-prompt").textContent).toBe("次次のお題");
  expect(get(".overtime-notice").textContent).toBe("");
  expect(time()).toBe("30.0");
  press(" ", field, { repeat: true });
  press("a", field, { ctrlKey: true });
  edit("a", "insertFromPaste");
  edit("a", "insertFromDrop");
  edit("ab");
  advance(1000);
  expect(time()).toBe("29.0");
  expect(hint()).toBe("あと15打で＋2秒");
  advance(29_000);
  expect(get("h2").textContent).toBe("時間切れ");
  expect(host.textContent).toContain("正打0打ミス0回");
  expect(localStorage.getItem(overtimeKey)).toBeNull();
});

it.each(["Escape", "終了", "非表示"])("カウントダウン中の%sで出題と保存を取り消し、もう一度開始できる", action => {
  const tap = vi.spyOn(soundEngine, "playStartKey");
  const cue = vi.spyOn(soundEngine, "playStart");
  mount();
  press("Enter", document.body);
  const cancel = vi.spyOn(soundEngine, "cancelPending");
  advance(2999);
  if (action === "非表示") {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    hidden.mockRestore();
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  } else if (action === "終了") click(button(action));
  else press("Escape");
  expect(cancel).toHaveBeenCalled();
  advance(35_000);
  expectNoPrompt();
  expect(document.activeElement).toBe(get(".exercise-start"));
  expect(get(".overtime-result")).toBeNull();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
  expect(cue).not.toHaveBeenCalled();
  expect(tap).toHaveBeenCalledOnce();
  const startButton = get(".exercise-start");
  act(() => { startButton.click(); startButton.click(); });
  expect(tap).toHaveBeenCalledTimes(2);
  advance(3000);
  expect(cue).toHaveBeenCalledOnce();
  expect(time()).toBe("30.0");
});

it.each([
  ["keydown", 2999, ""], ["keydown", 3000, "a"],
  ["input", 2999, ""], ["input", 3000, "a"],
])("画面更新を待たずに届く初打（%s、%dミリ秒）を発生時刻で判定する", (kind, at, typed) => {
  mount();
  countdown();
  vi.spyOn(performance, "now").mockReturnValue(3000);
  expectNoPrompt();
  const event = kind === "keydown"
    ? new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true })
    : new InputEvent("input", { bubbles: true, data: "a", inputType: "insertText" });
  if (kind === "input") input().value = "a";
  Object.defineProperty(event, "timeStamp", { value: at });
  act(() => { input().dispatchEvent(event); });
  expect(get(".prompt-done").textContent).toBe(typed);
  expect(hint()).toBe(typed ? "あと14打で＋2秒" : "あと15打で＋2秒");
});

it.each([
  [2999, false], [3000, false], [3001, false], [2999, true], [3000, true], [3001, true],
] as const)("最後のタイマーより先に%dミリ秒で非表示になったら、予定時刻より前だけ取り消す（設定中=%s）", (at, settings) => {
  const cue = vi.spyOn(soundEngine, "playStart");
  mount();
  countdown();
  const dialog = settings ? openCountdownSettings() : null;
  // Even a late callback must use when the tab became hidden.
  const now = vi.spyOn(performance, "now").mockReturnValue(3500);
  visibility(true, at);
  now.mockReturnValue(10_000);
  visibility(false);
  if (at < 3000) {
    expectNoPrompt();
    expect(document.activeElement).toBe(get(".exercise-start"));
    if (dialog) expect(dialog.open).toBe(false);
  } else {
    expect(time()).toBe("23.0");
    expect(get(".prompt-japanese").textContent).toBe("最初");
    if (dialog) {
      expect(dialog.open).toBe(true);
      expect(get(".settings-timing").textContent).toContain("計測は続きます");
      click(button("完了"));
      expect(document.activeElement).toBe(input());
    }
  }
  expect(cue).not.toHaveBeenCalled();
});

it.each(["最終タイマー", "非表示の通知"])("設定を開いたまま%sが期限を過ぎたら、設定を閉じて無音で結果に進む", first => {
  const cue = vi.spyOn(soundEngine, "playStart");
  const finish = vi.spyOn(soundEngine, "playFinish");
  mount();
  countdown();
  const dialog = openCountdownSettings();
  vi.spyOn(performance, "now").mockReturnValue(35_000);
  if (first === "最終タイマー") advance(1000);
  else {
    visibility(true, 3000);
    visibility(false);
  }
  expect(dialog.isConnected).toBe(false);
  expect(get("h2").textContent).toBe("時間切れ");
  expect(document.activeElement).toBe(get("h2"));
  expect(cue).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
});

it.each(["a", "Escape"])("最終タイマーが期限ちょうどまで遅れ、先に%sが届いても出題せず時間切れにする", key => {
  const cue = vi.spyOn(soundEngine, "playStart");
  const finish = vi.spyOn(soundEngine, "playFinish");
  mount();
  countdown();
  advance(2000);
  vi.spyOn(performance, "now").mockReturnValue(33_000);
  press(key);
  advance(1000);
  expect(get(".prompt")).toBeNull();
  expect(get("h2").textContent).toBe("時間切れ");
  expect(host.textContent).toContain("正打0打ミス0回");
  expect(cue).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
});

it("最終タイマーが先なら、非表示から戻っても合図を繰り返さず同じ期限で計時する", () => {
  const cue = vi.spyOn(soundEngine, "playStart");
  mount();
  start();
  visibility(true);
  advance(7000);
  visibility(false);
  expect(time()).toBe("23.0");
  expect(cue).toHaveBeenCalledOnce();
});

it.each([[8000, "25.0"], [32_999, "0.1"], [33_000, ""], [35_000, ""]])(
  "最終タイマーが%dミリ秒まで遅れても最初の表示で残り時間と期限を反映する", (at, left) => {
    const cue = vi.spyOn(soundEngine, "playStart");
    mount();
    countdown();
    advance(2000);
    vi.spyOn(performance, "now").mockReturnValue(at);
    advance(1000);
    if (left) {
      expect(time()).toBe(left);
      expect(cue).toHaveBeenCalledOnce();
    } else {
      expect(get(".prompt")).toBeNull();
      expect(get("h2").textContent).toBe("時間切れ");
      expect(host.textContent).toContain("正打0打ミス0回");
      expect(cue).not.toHaveBeenCalled();
      expect(localStorage.getItem(overtimeKey)).toBeNull();
    }
  },
);

it.each(["初回", "再挑戦"])("%sのカウント中に設定を開いたままタブを離れたら、設定を閉じ開始ボタンに戻る", from => {
  mount();
  if (from === "再挑戦") {
    start();
    press("Escape");
    click(button("もう一度"));
  } else countdown();
  const dialog = openCountdownSettings();
  const stop = vi.spyOn(soundEngine, "cancelPending");
  advance(2500);
  visibility(true);
  advance(3000);
  visibility(false);
  expect(dialog.open).toBe(false);
  expect(stop).toHaveBeenCalled();
  expect(document.activeElement).toBe(get(".exercise-start"));
  expectNoPrompt();
  expect(get(".overtime-result")).toBeNull();
});

it("設定を開いたまま出題を迎えたら計時中の案内に変え、閉じると入力を再開する", () => {
  mount();
  countdown();
  const dialog = openCountdownSettings();
  advance(3400);
  expect(get(".settings-timing").textContent).toContain("計測は続きます");
  expect(dialog.open).toBe(true);
  click(button("完了"));
  expect(document.activeElement).toBe(input());
  press("a");
  expect(get(".prompt-done").textContent).toBe("a");
});

it("出題後の最初のミスを数え、繰り返しと非表示中の入力は無視する", () => {
  mount();
  start();
  const field = input();
  expect(press("x").defaultPrevented).toBe(true);
  expect(hint()).toBe("あと15打で＋1秒");
  expect(field).toBe(input());
  expect(get(".next-prompt").textContent).toBe("次次のお題");
  press("a", field, { repeat: true });
  press("a", document.body, { repeat: true });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  edit("a");
  press("a", document.body);
  press("Escape");
  expect(field).toBe(input());
  hidden.mockRestore();
  advance(1000);
  expect(time()).toBe("29.0");
  expect(hint()).toBe("あと15打で＋1秒");
  type("aaa ");
  expect(hint()).toBe("あと12打で仕切り直し");
  expect(get(".overtime-missed").textContent).toBe("この区間は延長なし");
  type("a".repeat(12));
  expect(get(".prompt-japanese").textContent).toBe("次のお題");
  expect(hint()).toBe("あと15打で＋2秒");
  press("Escape");
  expect(get("h2").textContent).toBe("途中終了");
  expect(host.textContent).toContain("経過時間　1.0秒");
  expect(host.textContent).toContain("正打15打ミス2回正確率88.2%");
  expect(host.textContent).not.toMatch(/スコア|Xで共有|結果をコピー/);
  expect(localStorage.getItem(overtimeKey)).toBeNull();
});

it.each(["", "Unidentified"])("携帯のProcess通知（code=%s）と英字の追加入力を認識し、確定時に重複しない", code => {
  mount();
  start();
  press("Process", input(), { keyCode: 229, code });
  edit("a", "insertCompositionText", true);
  expect(hint()).toBe("あと14打で＋2秒");
  edit("aa", "insertCompositionText", true);
  compose("compositionend", "aa");
  edit("aa", "insertText");
  expect(hint()).toBe("あと13打で＋2秒");
  expect(get(".prompt-done").textContent).toBe("aa");
});

it.each([true, false])("変換開始が届く携帯入力で k→か と a→aa を区別する（Processあり=%s）", process => {
  mount();
  start();
  const begin = () => {
    if (process) press("Process", input(), { keyCode: 229, code: "" });
    compose("compositionstart");
  };
  begin();
  edit("k", "insertCompositionText", true);
  expect(get(".prompt-done").textContent).toBe("");
  edit("か", "insertCompositionText", true);
  compose("compositionend", "か");
  expect(hint()).toBe("あと15打で＋2秒");
  begin();
  edit("a", "insertCompositionText", true);
  edit("aa", "insertCompositionText", true);
  expect(hint()).toBe("あと13打で＋2秒");
  edit("aaa", "insertCompositionText", true);
  compose("compositionend", "aaa");
  edit("aaa");
  expect(hint()).toBe("あと12打で＋2秒");
});

it.each([
  ["ky", "きょ"], ["sh", "し"], ["ch", "ち"], ["xts", "っ"], ["xk", "ヵ"], ["lk", "ヶ"], ["wy", "ゐ"],
])("変換中の子音 %s から %s になっても採点しない", (letters, kana) => {
  mount();
  start();
  compose("compositionstart");
  for (let i = 1; i <= letters.length; i++) edit(letters.slice(0, i), "insertCompositionText", true);
  edit(kana, "insertCompositionText", true);
  compose("compositionend", kana);
  expect(get(".prompt-done").textContent).toBe("");
  expect(hint()).toBe("あと15打で＋2秒");
});

it("携帯の未確定の英字を採点せず、入力が止まっても時計は進む", () => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  advance(500);
  expect(get(".overtime-notice").textContent).toBe("");
  expect(get(".overtime-live").textContent).toBe("");
  expect(time()).toBe("29.5");
  expect(hint()).toBe("あと15打で＋2秒");
  edit("aa", "insertCompositionText", true);
  expect(hint()).toBe("あと13打で＋2秒");
});

it.each([" ", "a", "ａ"])("出題前から変換していた「%s」は出題後に確定しても数えない", letter => {
  mount();
  countdown();
  advance(2999);
  compose("compositionstart");
  edit(letter, "insertCompositionText", true);
  advance(1);
  const committed = letter.normalize("NFKC");
  compose("compositionend", committed);
  edit(committed);
  expect(get(".prompt-done").textContent).toBe("");
  expect(hint()).toBe("あと15打で＋2秒");
  press("a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it("携帯の英字で1文字ずつ打った子音は母音の入力か確定で一度だけ数え、一括挿入は採点しない", () => {
  vi.mocked(queue.shuffle).mockReturnValue([{ id: "letters", display: "英字", reading: "kyoshift" }]);
  mount();
  start();
  compose("compositionstart");
  edit("ky", "insertCompositionText", true);
  compose("compositionend", "ky");
  expect(get(".prompt-done").textContent).toBe("");
  compose("compositionstart");
  for (const value of ["k", "ky", "kyo"]) edit(value, "insertCompositionText", true);
  expect(get(".prompt-done").textContent).toBe("kyo");
  compose("compositionend", "kyo");
  compose("compositionstart");
  edit("s", "insertCompositionText", true);
  edit("sh", "insertCompositionText", true);
  compose("compositionend", "sh");
  edit("sh");
  expect(get(".prompt-done").textContent).toBe("kyosh");
  expect(hint()).toBe("あと10打で＋2秒");
});

it.each([
  ["携帯", "compositionend"], ["携帯", "insertText"], ["携帯", "insertFromComposition"],
  ["物理", "compositionend"], ["物理", "insertText"], ["物理", "insertFromComposition"],
  ["途中から物理", "compositionend"], ["変換開始なしの物理", "insertText"],
])("%sキーで英字と空白をまとめて確定したとき、判定済みの文字を重ねない（%sが先）", (keyboard, first) => {
  vi.mocked(queue.shuffle).mockReturnValue([{ id: "math", display: "計算量", reading: "o(n log n)" }]);
  mount();
  start();
  type("o(");
  for (const word of ["n", "log"]) {
    const done = get(".prompt-done").textContent;
    for (let i = 0; i < word.length; i++) {
      if (keyboard === "物理" || keyboard === "変換開始なしの物理" || (keyboard === "途中から物理" && i > 0)) {
        press("Process", input(), { keyCode: 229, code: "Key" + word[i].toUpperCase() });
      }
      if (i === 0 && keyboard !== "変換開始なしの物理") compose("compositionstart");
      edit(word.slice(0, i + 1), "insertCompositionText", true);
    }
    if (keyboard !== "携帯") {
      press("Process", input(), { keyCode: 229, code: "Space" });
      expect(get(".prompt-done").textContent).toBe(done);
    }
    const value = word + " ";
    if (first !== "compositionend") edit(value, first);
    compose("compositionend", value);
    edit(value);
  }
  expect(get(".prompt-done").textContent).toBe("o(n log ");
  expect(hint()).toBe("あと7打で＋2秒");
});

it("物理キーがあっても、候補の一括挿入、途中で変化した単語や取り消した英字列は数えない", () => {
  mount();
  start();
  for (const [edits, result] of [
    [["aa"], "aa "], [["a"], "apple "], [["a", "aa"], "ab"], [["a", "aa"], ""],
  ] as const) {
    press("Process", input(), { keyCode: 229, code: "KeyA" });
    compose("compositionstart");
    for (const value of edits) edit(value, "insertCompositionText", true);
    compose("compositionend", result);
    if (result) edit(result);
    expect(get(".prompt-done").textContent).toBe("");
  }
  press("a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it.each(["pointer", "Tab", "変換中のTab", "ProcessのTab", "window"])("仮の子音を残して%sで離れたときの自動確定では採点しない", leave => {
  mount();
  start();
  compose("compositionstart");
  edit("k", "insertCompositionText", true);
  if (leave === "pointer") {
    act(() => { button("終了").dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  } else if (leave === "window") {
    act(() => { window.dispatchEvent(new Event("blur")); });
  } else {
    const tab = leave === "ProcessのTab" ? press("Process", input(), { code: "Tab", keyCode: 229 }) :
      press("Tab", input(), { code: "Tab", isComposing: leave === "変換中のTab" });
    expect(tab.defaultPrevented).toBe(false);
  }
  compose("compositionend", "k");
  expect(get(".prompt-done").textContent).toBe("");
  click(button("終了"));
  expect(host.textContent).toContain("正打0打ミス0回");
});

it("Tabを変換候補の操作に使って入力欄に残ったら、その後の確定を判定する", () => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  press("Process", input(), { keyCode: 229, code: "Tab" });
  act(() => { input().dispatchEvent(new KeyboardEvent("keyup", { key: "Process", code: "Tab", bubbles: true })); });
  compose("compositionend", "a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it("keydownもcompositionstartも届かない英字キーボードで1文字ずつ増える入力を判定する", () => {
  mount();
  start();
  edit("a", "insertCompositionText", true);
  expect(hint()).toBe("あと14打で＋2秒");
  edit("aa", "insertCompositionText", true);
  edit("aa");
  expect(hint()).toBe("あと13打で＋2秒");
});

it("日本語IMEの仮の子音と取り消した文字は初打でもその後でも採点しない", () => {
  mount();
  start();
  for (const expected of ["あと15打で＋2秒", "あと14打で＋2秒"]) {
    press("Process", input(), { keyCode: 229, code: "KeyK" });
    compose("compositionstart");
    edit("k", "insertCompositionText", true);
    advance(500);
    expect(hint()).toBe(expected);
    edit("か", "insertCompositionText", true);
    compose("compositionend", "か");
    expect(get(".prompt-reading").textContent).toContain("半角英字");
    compose("compositionstart");
    edit("a", "insertCompositionText", true);
    compose("compositionend");
    expect(hint()).toBe(expected);
    if (!get(".prompt-done").textContent) {
      expect(time()).toBe("29.5");
      press("a");
    }
  }
  expect(time()).toBe("29.0");
});

it.each(["insertText", "insertFromComposition", "insertCompositionText"])("確定後に%sが重なっても1打。次の同じキーと別の入力は数える", type => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  expect(hint()).toBe("あと15打で＋2秒");
  compose("compositionend", "a");
  edit("", "deleteByComposition");
  edit("a", type);
  expect(hint()).toBe("あと14打で＋2秒");
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  compose("compositionend", "a");
  press("a");
  expect(hint()).toBe("あと12打で＋2秒");
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  compose("compositionend", "a");
  advance(10);
  edit("a");
  expect(hint()).toBe("あと10打で＋2秒");
});

it("変換の取り消しは練習を終了せず、複数文字への変換や非表示中の入力を採点しない", () => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  expect(press("Escape").defaultPrevented).toBe(false);
  compose("compositionend");
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  edit("aa", "insertText");
  compose("compositionend", "aa");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  hidden.mockRestore();
  compose("compositionend", "a");
  edit("a");
  expect(get(".prompt-done").textContent).toBe("");
  press("a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it("最終inputが先でも、確定だけでも、1文字を一度ずつ判定する", () => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  edit("a", "insertFromComposition");
  compose("compositionend", "a");
  edit("a");
  expect(hint()).toBe("あと14打で＋2秒");
  compose("compositionstart");
  compose("compositionend", "a");
  expect(hint()).toBe("あと13打で＋2秒");
  press("Process", input(), { keyCode: 229, code: "" });
  compose("compositionstart");
  edit("a");
  compose("compositionend", "a");
  expect(hint()).toBe("あと12打で＋2秒");
});

it.each([
  [true, "compositionend"], [true, "insertFromComposition"], [true, "insertText"],
  [false, "compositionend"], [false, "insertFromComposition"], [false, "insertText"],
])("全角の仮文字から半角英字に確定すると1打（変換開始通知=%s、%sが先）", (started, first) => {
  mount();
  start();
  if (started) compose("compositionstart");
  edit("ａ", "insertCompositionText", true);
  expect(get(".prompt-done").textContent).toBe("");
  if (first !== "compositionend") edit("a", first);
  compose("compositionend", "a");
  expect(hint()).toBe("あと14打で＋2秒");
  expect(get(".prompt-reading").textContent).not.toContain("半角英字");
  edit("a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it("変換開始通知がない全角の仮文字も、取り消しやかな確定では採点しない", () => {
  mount();
  start();
  edit("ａ", "insertCompositionText", true);
  compose("compositionend");
  edit("ｋ", "insertCompositionText", true);
  compose("compositionend", "か");
  expect(get(".prompt-done").textContent).toBe("");
  expect(get(".prompt-reading").textContent).toContain("半角英字");
});

it.each(["click", "pointercancel"])("入力欄を離れない%sでは変換途中の英字入力が続く", action => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  const toggle = get(".practice-tools [aria-pressed]");
  act(() => {
    toggle.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    toggle.dispatchEvent(new Event(action, { bubbles: true }));
  });
  expect(document.activeElement).toBe(input());
  edit("aa", "insertCompositionText", true);
  compose("compositionend", "aa");
  expect(hint()).toBe("あと13打で＋2秒");
});

it.each(["押している間", "外で離した後"])("打鍵音ボタンを%sに確定した英字はクリック通知なしでも1打", when => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  const toggle = get(".practice-tools [aria-pressed]");
  act(() => {
    toggle.querySelector("svg")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    if (when === "外で離した後") document.body.dispatchEvent(new Event("pointerup", { bubbles: true }));
  });
  compose("compositionend", "a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it("フォーカスが移らなかった後の次のキーは通常どおり判定する", () => {
  mount();
  start();
  compose("compositionstart");
  edit("a", "insertCompositionText", true);
  act(() => { button("練習設定").dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  press("Process", input(), { keyCode: 229, code: "Enter" });
  compose("compositionend", "a");
  expect(hint()).toBe("あと14打で＋2秒");
});

it.each(["打鍵音", "練習設定"])("%sボタンの外で離してクリックが発生しなくても、続けて確定した英字と空白を数える", name => {
  vi.mocked(queue.shuffle).mockReturnValue([{ id: "latin", display: "英字", reading: "n log n bits" }]);
  mount();
  start();
  const control = name === "打鍵音" ? get(".practice-tools [aria-pressed]") : button(name);
  const releaseAway = () => act(() => {
    control.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new Event("pointerup", { bubbles: true }));
  });
  compose("compositionstart");
  edit("n", "insertCompositionText", true);
  releaseAway();
  compose("compositionend", "n ");
  expect(get(".prompt-done").textContent).toBe("n ");
  compose("compositionstart");
  for (const v of ["l", "lo", "log", "log ", "log n"]) edit(v, "insertCompositionText", true);
  releaseAway();
  compose("compositionend", "log n ");
  expect(get(".prompt-done").textContent).toBe("n log n ");
  expect(hint()).toBe("あと7打で＋2秒");
});

it("途中のinputなしで日本語の確定だけが届いても案内し、ミスにはしない", () => {
  mount();
  start();
  compose("compositionstart");
  compose("compositionend", "か");
  expect(get(".prompt-done").textContent).toBe("");
  expect(get(".prompt-reading").textContent).toContain("半角英字に切り替えてください");
});

it("出題音を初打で繰り返さない。次の区間でミスしても獲得した秒数を区別できる", () => {
  const startCue = vi.spyOn(soundEngine, "playStart");
  mount();
  start();
  expect(get(".overtime-clock").textContent).toContain("延長計 0秒");
  type("a".repeat(15));
  advance(300);
  type("xx");
  expect(startCue).toHaveBeenCalledOnce();
  expect(get(".overtime-notice").textContent).toBe("獲得 ＋2秒");
  expect(get(".overtime-earned").textContent).toBe("＋2秒");
  expect(get(".overtime-earned").getAttribute("aria-hidden")).toBe("true");
  expect(get(".overtime-missed").textContent).toBe("この区間は延長なし");
  expect(get(".overtime-live").textContent).toBe("この区間は延長なし");
  advance(500);
  expect(get(".overtime-notice").textContent).toBe("");
  expect(get(".overtime-earned")).toBeNull();
  expect(hint()).toBe("あと15打で仕切り直し");
});

it("しをshiとsiで打ち分けた5打を次のお題に持ち越し、お題の途中で延長する", () => {
  vi.mocked(queue.shuffle).mockReturnValue([{ id: "shishi", display: "獅子", reading: "しし" }, words[0]]);
  mount();
  start();
  type("shisi");
  expect(get(".prompt-japanese").textContent).toBe("最初");
  expect(hint()).toBe("あと10打で＋2秒");
  type("a".repeat(10));
  expect(get(".overtime-notice").textContent).toBe("獲得 ＋2秒");
  expect(get(".prompt-done").textContent).toBe("a".repeat(10));
  expect(hint()).toBe("あと15打で＋2秒");
});

it("最長更新の差だけを結果に添え、共有には今回の成績だけを入れる", async () => {
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: academic, best: { [academic]: 30 } }));
  mount();
  start();
  type("a".repeat(15));
  advance(32_000);
  await settle();
  expect(get(".overtime-best").textContent).toBe("このブラウザの最長 32秒 最長更新 ＋2秒");
  expect(share()).toBe([
    "打鍵部の延長戦「論文・レポート」",
    "32秒（延長2秒）｜正打15打",
    "正確率 100.0%",
    "#打鍵部",
    "https://typing.example.org/practice/overtime",
  ].join("\n"));
  click(button("もう一度"));
  advance(3000);
  type("a".repeat(15));
  advance(32_000);
  await settle();
  expect(get(".overtime-best").textContent).toBe("このブラウザの最長 32秒");
});

it.each([0, 1, 2, 3])("ミス%d回で15打目とお題完了が重なったら合図は1回だけ", async misses => {
  const cue = vi.spyOn(soundEngine, "playBonus");
  const sound = vi.spyOn(soundEngine, "press");
  mount();
  start();
  type("x".repeat(misses) + "a".repeat(15));
  const earned = Math.max(0, 2 - misses);
  expect(cue).toHaveBeenCalledTimes(earned ? 1 : 0);
  expect(sound.mock.calls.filter(([, , kind]) => kind === "clear")).toHaveLength(earned ? 0 : 1);
  expect(time()).toBe((30 + earned).toFixed(1));
  expect(get(".overtime-notice").textContent).toBe(earned ? `獲得 ＋${earned}秒` : "");
  advance(800);
  expect(get(".overtime-notice").textContent).toBe("");
  expect(get(".overtime-clock").textContent).toContain(earned ? `延長計 ＋${earned}秒` : "延長計 0秒");
  advance(30_000 + earned * 1000 - 800);
  await settle();
  expect(readOvertime()?.best[daily]).toBe(30 + earned);
  expect(host.textContent).not.toContain("× 0回");
  if (earned) expect(get(".overtime-breakdown").textContent).toContain(`＋${earned}秒 × 1回`);
  expect(share()).toContain(earned ? `${30 + earned}秒（延長${earned}秒）｜正打15打` : "30秒で正しく15打");
  if (!earned) {
    expect(share()).not.toContain("延長0秒");
    expect(host.textContent).toContain("次は15打でミス1回以内を狙おう");
  }
  expect(share()).toContain("https://typing.example.org/practice/overtime");
  expect(share()).not.toMatch(/invite|secret|note|最長/);
});

it("29,999ミリ秒の延長後に古いタイマーと終了操作でも同じ期限を使い、未完のお題を含める", () => {
  const clock = createOvertime();
  const onComplete = vi.fn<(summary: TypingRunSummary) => void>();
  const onAbort = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    timeBonus: clock, durationSec: 30, packTitle: "延長戦", words, onComplete, onAbort,
  })));
  press("Enter", document.body);
  advance(3000);
  for (let i = 0; i < 14; i++) press("a", document.body);
  advance(29_999);
  press("a", document.body);
  advance(1);
  expect(onComplete).not.toHaveBeenCalled();
  press("i", document.body);
  press("x", document.body);
  vi.spyOn(performance, "now").mockReturnValue(35_000);
  press("Escape", document.body);
  advance(2000);
  expect(onAbort).not.toHaveBeenCalled();
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({
    correctKeys: 16, missKeys: 1, durationMs: 32_000,
    wordLogs: [
      { completed: true, completedAtMs: 29_999, correctKeys: 15 },
      { completed: false, completedAtMs: 32_000, correctKeys: 1, missKeys: 1 },
    ],
  });
});

it.each(["a", "Escape"])("期限ちょうどの%sでは時計の通知より先でも時間切れ。14打では共有・記録なし", key => {
  mount();
  // Subtraction would round an exact tie down to 29999.999999999996.
  const now = vi.spyOn(performance, "now").mockReturnValue(1.2);
  countdown();
  now.mockReturnValue(3001.2);
  type("a".repeat(14));
  now.mockReturnValue(33_001.2);
  press(key);
  expect(get("h2").textContent).toBe("30秒で正しく14打");
  expect(host.textContent).toContain("あと1打で＋2秒でした");
  expect(host.textContent).not.toMatch(/Xで共有|結果をコピー/);
  expect(localStorage.getItem(overtimeKey)).toBeNull();
});

it("残り5秒の表示は延長で解除し、読み上げは1回だけ。0.1秒未満も切り上げる", () => {
  mount();
  start();
  type("a".repeat(14));
  advance(25_000);
  expect(get(".overtime-clock b").dataset.low).toBe("true");
  expect(get(".overtime-live").textContent).toBe("残り5秒");
  edit("a");
  expect(get(".overtime-clock b").dataset.low).toBe("false");
  advance(2000);
  expect(get(".overtime-clock b").dataset.low).toBe("true");
  expect(get(".overtime-live").textContent).toBe("獲得 ＋2秒");
  advance(4950);
  expect(time()).toBe("0.1");
});

it("非表示中の5秒通過を読み上げず、延長後に初めて画面上で5秒になったら伝える", () => {
  mount();
  start();
  type("a".repeat(14));
  advance(24_000);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  advance(1000);
  expect(get(".overtime-live").textContent).toBe("");
  hidden.mockRestore();
  advance(500);
  expect(get(".overtime-live").textContent).toBe("");
  edit("a");
  expect(time()).toBe("6.5");
  advance(1500);
  expect(get(".overtime-live").textContent).toBe("残り5秒");
});

it("復帰時に残り1秒なら5秒の古い通知を出さない", () => {
  mount();
  start();
  edit("a");
  vi.spyOn(performance, "now").mockReturnValue(32_000);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(time()).toBe("1.0");
  expect(get(".overtime-live").textContent).toBe("");
});

it("設定中に5秒を通過しても、閉じて延長したら次の5秒を読み上げる", () => {
  mount();
  start();
  type("a".repeat(14));
  const dialog = get("dialog") as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  click(get('[aria-label="練習設定"]'));
  advance(25_000);
  expect(get(".overtime-live").textContent).toBe("");
  click(button("完了"));
  advance(300);
  edit("a");
  advance(1700);
  expect(get(".overtime-live").textContent).toBe("残り5秒");
});

it("残り5秒と同時にミスしたら、今の延長条件だけを伝える", () => {
  mount();
  start();
  edit("a");
  act(() => {
    vi.advanceTimersByTime(25_000);
    press("x");
  });
  expect(time()).toBe("5.0");
  expect(get(".overtime-live").textContent).toBe("あと14打で＋1秒");
});

it("設定中は採点せず、時間切れなら試聴を止めて見出しに移り、再戦でも3秒数える", async () => {
  const stop = vi.spyOn(soundEngine, "stopPreview");
  const tap = vi.spyOn(soundEngine, "playStartKey");
  const cue = vi.spyOn(soundEngine, "playStart");
  mount();
  start();
  type("a".repeat(15));
  const dialog = get("dialog") as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; dialog.querySelector("button")!.focus(); };
  click(get('[aria-label="練習設定"]'));
  expect(dialog.textContent).toContain("設定中も時間の計測は続きます");
  press("i", document.body);
  edit("i");
  stop.mockClear();
  advance(32_000);
  await settle();
  expect(stop).toHaveBeenCalled();
  expect(get("dialog")).toBeNull();
  expect(get("h2")).toBe(document.activeElement);
  expect(host.textContent).toContain("正打15打");
  click(button("もう一度"));
  expect(document.activeElement).toBe(input());
  expect(time()).toBe("30.0");
  expect(hint()).toBe("あと15打で＋2秒");
  expect(get(".overtime-options fieldset")).toBeNull();
  expect(tap).toHaveBeenCalledTimes(2);
  expect(get(".start-countdown").textContent).toBe("開始まで3秒");
  edit("x");
  advance(2999);
  expectNoPrompt();
  expect(cue).toHaveBeenCalledOnce();
  advance(1);
  expect(cue).toHaveBeenCalledTimes(2);
  expect(hint()).toBe("あと15打で＋2秒");
  edit("x");
  press("Escape");
  expect(host.textContent).toContain("0.1秒未満");
  expect(host.textContent).toContain("半角英字で、最初のお題からもう一度");
  expect(host.textContent).not.toMatch(/スコア|正確率|最長|結果をコピー/);
  click(button("問題集を変える"));
  expect(document.activeElement).toBe(button("日常"));
  expect(host.textContent).toContain("このブラウザの最長 32秒");
});

it("タブ復帰で期限を過ぎていれば完走は1回だけ。遅れた合図は再生しない", async () => {
  const finish = vi.spyOn(soundEngine, "playFinish");
  const writes = vi.spyOn(Storage.prototype, "setItem");
  mount();
  start();
  type("a".repeat(15));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  vi.spyOn(performance, "now").mockReturnValue(300_000);
  hidden.mockRestore();
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settle();
  expect(get("h2").textContent).toBe("32秒");
  expect(finish).not.toHaveBeenCalled();
  expect(writes.mock.calls.filter(([key]) => key === overtimeKey)).toHaveLength(1);
});

it("iPhoneで画面キーボードを開き、次のお題に進んでも同じスクロール量を二度引かない", () => {
  const viewport = Object.assign(new EventTarget(), { height: 695, scale: 1, offsetTop: 81, pageTop: 81 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("scrollY", 81);
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  mount();
  start();
  const board = get(".exercise");
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 8, 369, 352));
  vi.spyOn(input(), "getBoundingClientRect").mockReturnValue(new DOMRect(27, 220, 339, 48));
  viewport.height = 357;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(board.dataset.compact).toBe("true");
  type("a".repeat(15));
  expect(get(".prompt-japanese").textContent).toBe("次のお題");
  expect(scroll).not.toHaveBeenCalled();
  // When the visual viewport really is displaced, still reveal the controls.
  viewport.pageTop = 162;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "instant" });
});

it("iPhoneのキーボードが開く途中で再計算しても、同じ位置を目指してスクロールする", () => {
  const viewport = Object.assign(new EventTarget(), { height: 695, scale: 1, offsetTop: 0, pageTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("scrollY", 0);
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  mount();
  start();
  vi.spyOn(get(".exercise"), "getBoundingClientRect").mockImplementation(() => new DOMRect(12, 89 - window.scrollY, 369, 352));
  vi.spyOn(input(), "getBoundingClientRect").mockImplementation(() => new DOMRect(27, 301 - window.scrollY, 339, 48));
  const resize = () => act(() => { viewport.dispatchEvent(new Event("resize")); });
  viewport.height = 357;
  resize();
  vi.stubGlobal("scrollY", 40); // The layout moves before visualViewport.pageTop catches up.
  resize();
  vi.stubGlobal("scrollY", 81);
  viewport.pageTop = viewport.offsetTop = 81;
  resize();
  expect(scroll.mock.calls).toEqual([
    [{ top: 81, behavior: "instant" }],
    [{ top: 81, behavior: "instant" }],
  ]);
});

it.each([0, 15])("履歴からの復帰は開始前。離脱前の%d打は破棄し、復帰順にかかわらず保存しない", async hits => {
  mount();
  start();
  type("a".repeat(hits));
  act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  advance(35_000);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await settle();
  expect(get(".overtime-result")).toBeNull();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
  start();
  expect(time()).toBe("30.0");
  expect(hint()).toBe("あと15打で＋2秒");
  type("a".repeat(15));
  advance(32_000);
  await settle();
  expect(share()).toContain("32秒（延長2秒）｜正打15打");
});

it("別タブからの記録を受け取り、選択変更と最長の消去を確認後に行う", async () => {
  mount();
  click(button("論文・レポート"));
  await settle();
  expect(readOvertime()?.pack).toBe(academic);
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: daily, best: { [academic]: 68 } }));
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: overtimeKey })); });
  expect(host.textContent).toContain("このブラウザの最長 1分8秒");
  expect(button("論文・レポート").textContent).toContain("最長 1分8秒");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const erase = button("延長戦の記録を消す");
  click(erase);
  expect(readOvertime()?.best[academic]).toBe(68);
  confirm.mockReturnValue(true);
  click(erase);
  await settle();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
  expect(button("日常").getAttribute("aria-pressed")).toBe("true");
});

it.each([true, false])("消去結果を確認後に説明を開閉しても再度通知しない（成功=%s）", async success => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  if (!success) vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  const details = host.querySelector("details")!;
  const toggle = () => act(() => {
    details.open = !details.open;
    details.dispatchEvent(new Event("toggle"));
  });
  toggle();
  click(button("延長戦の記録を消す"));
  await settle();
  expect(get(".overtime-clear [role=status]").textContent).toBe(success ? "延長戦の記録を消しました。" : "延長戦の記録を消せませんでした。");
  expect(get(".overtime-options [role=status]").textContent).toBe("");
  toggle();
  expect(get(".overtime-options [role=status]").textContent).toBe("");
  toggle();
  expect(get(".overtime-clear [role=status]").textContent).toBe("");
});

it("消去を待つ間に説明を閉じると、完了後は問題集のそばで一度だけ知らせる", async () => {
  const unlock = holdStorage();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  mount();
  const details = host.querySelector("details")!;
  details.open = true;
  click(button("延長戦の記録を消す"));
  expect(get(".overtime-clear [role=status]").textContent).toBe("消去しています…");
  details.open = false;
  act(() => { details.dispatchEvent(new Event("toggle")); });
  await unlock();
  expect(get(".overtime-options [role=status]").textContent).toBe("延長戦の記録を消しました。");
  details.open = true;
  act(() => { details.dispatchEvent(new Event("toggle")); });
  expect(get(".overtime-clear [role=status]").textContent).toBe("");
  click(button("論文・レポート"));
  await unlock();
  expect(get(".overtime-options [role=status]").textContent).toBe("");
});

it("記録を消去中にカウントダウンから戻った場合は、問題集のそばで進行と成否を伝える", async () => {
  const unlock = holdStorage();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  mount();
  host.querySelector("details")!.open = true;
  click(button("延長戦の記録を消す"));
  countdown();
  press("Escape");
  const status = get(".overtime-options [role=status]");
  expect(status.textContent).toBe("消去しています…");
  expect(get(".overtime-clear [role=status]").textContent).toBe("");
  await unlock();
  expect(status.textContent).toBe("延長戦の記録を消しました。");
});

it("保存できない場合も共有・再戦でき、保存したように表示しない", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  start();
  type("a".repeat(15));
  advance(32_000);
  await settle();
  expect(host.textContent).toContain("最長記録を保存できませんでした");
  expect(host.textContent).not.toContain("このブラウザの最長");
  expect(share()).toContain("32秒");
  click(button("もう一度"));
  expect(document.activeElement).toBe(input());
});

it("記録のロックを待たずに再挑戦でき、保存後も新しい結果に前回の通知が混じらない", async () => {
  const unlock = holdStorage();
  mount();
  start();
  type("a".repeat(15));
  advance(32_000);
  expect(share()).toContain("32秒");
  expect(host.textContent).not.toContain("最長");
  click(button("もう一度"));
  advance(3000);
  edit("x");
  advance(30_000);
  expect(get("h2").textContent).toBe("時間切れ");
  await unlock();
  expect(readOvertime()?.best[daily]).toBe(32);
  expect(host.textContent).not.toMatch(/最長|結果をコピー/);
});

it("消去のロックを待つ間に練習を始めても途中で問題集を切り替えない", async () => {
  const unlock = holdStorage();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: academic, best: { [academic]: 60 } }));
  mount();
  const status = get(".overtime-options [role=status]");
  click(button("延長戦の記録を消す"));
  start();
  const field = input();
  type("aaa");
  await unlock();
  expect(localStorage.getItem(overtimeKey)).toBeNull();
  expect(input()).toBe(field);
  expect(hint()).toBe("あと12打で＋2秒");
  expect(status.isConnected).toBe(true);
  expect(status.textContent).toBe("");
  press("Escape");
  expect(host.textContent).toContain("論文・レポート");
  click(button("もう一度"));
  advance(3000);
  edit("a");
  press("Escape");
  expect(get(".overtime-result p").textContent).toBe("論文・レポート");
  click(button("問題集を変える"));
  expect(document.activeElement).toBe(button("日常"));
  expect(get(".overtime-options [role=status]")).toBe(status);
  expect(status.textContent).toBe("延長戦の記録を消しました。");
  countdown();
  press("Escape");
  expect(get(".overtime-options [role=status]").textContent).toBe("");
});

it.each([true, false])("消去待ちの入力欄を保ち、Escで戻ると成否と選択が分かる（成功=%s）", async success => {
  const unlock = holdStorage();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  localStorage.setItem(overtimeKey, JSON.stringify({ pack: academic, best: { [academic]: 45 } }));
  if (!success) vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  click(button("延長戦の記録を消す"));
  countdown();
  const field = input();
  await unlock();
  expect(input()).toBe(field);
  press("Escape");
  expect(button(success ? "日常" : "論文・レポート").getAttribute("aria-pressed")).toBe("true");
  expect(get(".overtime-options [role=status]").textContent).toBe(success ? "延長戦の記録を消しました。" : "延長戦の記録を消せませんでした。");
  expect(readOvertime()?.best[academic]).toBe(success ? undefined : 45);
});

it.each([true, false])("消去中に選び直した問題集と消去結果を両方残す（成功=%s）", async success => {
  const unlock = holdStorage();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  if (!success) vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  click(button("延長戦の記録を消す"));
  click(button("論文・レポート"));
  await unlock();
  await unlock();
  expect(button("論文・レポート").getAttribute("aria-pressed")).toBe("true");
  expect(readOvertime()?.pack).toBe(academic);
  expect(host.textContent).toContain(success ? "記録を消しました" : "記録を消せませんでした");
});

it("問題集の保存失敗が練習開始と重なっても、選択と通知が残る", async () => {
  const unlock = holdStorage();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  click(button("論文・レポート"));
  countdown();
  await unlock();
  press("Escape");
  expect(button("論文・レポート").getAttribute("aria-pressed")).toBe("true");
  expect(host.textContent).toContain("問題集の選択を保存できませんでした");
  countdown();
  press("Escape");
  expect(get(".overtime-options [role=status]").textContent).toBe("");
});

it("記録を読み込めないことを選択欄に表示し、戻るたびに同じ警告を再通知しない", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  mount();
  expect(host.textContent).toContain("記録を読み込めませんでした");
  countdown();
  press("Escape");
  expect(get(".overtime-options").textContent).toContain("記録を読み込めませんでした");
  expect(get(".overtime-options [role=status]").textContent).toBe("");
});
