// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { kanaKeys } from "../../shared/kana-layout";
import type { MatchView } from "../../shared/karuta";
import { kimariji, ogura } from "../../shared/ogura";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { useLocationPath } from "../lib/router";
import { soundEngine } from "../lib/sound";
import { emptyProgress, entry, loadProgress, progressKey, record, saveCurrent, selectPoems, todayPoem } from "./ogura-progress";
import PracticePage from "./PracticePage.tsx";
import { practiceRoute } from "./routes";
import { modes, promptFor, start, update, type Round } from "./classics.ts";
import * as oguraAudio from "./ogura-audio";
import { createOguraKana, createOguraTyping, oguraGuide } from "./ogura-typing";

const example = (round: Round) => createOguraTyping(round).engine.getDisplayState().remainingRomaji;

for (const item of ogura.slice(0, 3)) {
  for (const mode of ["full", "lower"] as const) {
    test(item.id + " " + mode, () => {
      const initial = start(item, mode);
      const keys = example(initial);
      expect(keys).toBeTruthy();
      if (mode === "lower") {
        expect(promptFor(initial)).toEqual({ segments: item.segments.slice(0, 3) });
      }
      for (const at of [0, 3, keys.length - 1]) {
        const { engine } = createOguraTyping(initial);
        for (const key of keys.slice(0, at)) expect(engine.inputKey(key).accepted).toBe(true);
        const partial = engine.getDisplayState();
        expect(partial.isCompleted).toBe(false);
        expect(update(initial, { type: "complete", answer: partial })).toBe(initial);
        expect(engine.inputKey("!").accepted).toBe(false);
        expect(engine.getDisplayState()).toEqual(partial);
        const helped = update(initial, { type: "show" });
        expect(oguraGuide(partial, helped.usedModel)).toMatchObject({ typed: keys.slice(0, at), remaining: keys.slice(at) });
        for (const key of keys.slice(at)) expect(engine.inputKey(key).accepted).toBe(true);
        const answer = engine.getDisplayState();
        const done = update(initial, { type: "complete", answer });
        expect(done.status).toBe("done");
        expect(done.usedModel).toBe(mode === "full");
        expect(promptFor(done).segments).toEqual(item.segments);
        expect(engine.inputKey("a").accepted).toBe(false);
        expect(engine.getDisplayState()).toEqual(answer);
        expect(update(done, { type: "complete", answer })).toBe(done);
        expect(update(done, { type: "show" })).toBe(done);
        const result = update(helped, { type: "complete", answer });
        expect(result).toMatchObject({ status: "done", usedModel: true });
        expect(update(result, { type: "retry" })).toEqual(initial);
      }
    });
  }
}

// 打鍵例は data/classics/SOURCES.md に従い CC BY-SA 4.0。
test("末尾のんは n だけでは未完了。しは si も許容する", () => {
  const { engine } = createOguraTyping(start(ogura[2], "lower"));
  for (const key of "naganagasiyowohitorikamonen") expect(engine.inputKey(key).accepted).toBe(true);
  expect(engine.isCompleted()).toBe(false);
  expect(engine.inputKey("n")).toMatchObject({ accepted: true, wordCompleted: true });
  expect(engine.inputKey("n").accepted).toBe(false);
});

vi.mock("virtual:passage-summaries", () => ({ default: [] }));

afterEach(() => { localStorage.removeItem(progressKey); });

async function mount(path = "/practice/hyakunin-isshu", strict = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const send = vi.fn();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", send);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function cleanup() {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  function PracticeRouter() {
    return createElement(PracticePage, { route: practiceRoute(useLocationPath())! });
  }
  async function show(url: string) {
    history.replaceState({}, "", url);
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    await act(async () => { await vi.dynamicImportSettled(); });
  }
  history.replaceState({}, "", path);
  const page = createElement(PracticeRouter);
  act(() => root.render(strict ? createElement(StrictMode, null, page) : page));
  await act(async () => { await vi.dynamicImportSettled(); });
  const click = (name: string) => act(() => {
    Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!.click();
  });
  return { host, send, click, cleanup, show };
}

const methodKey = "dakenbu_training_method_v1";
const kanaBoard = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-kana-board]")!;

function rememberKana() {
  for (const store of [localStorage, sessionStorage]) {
    const previous = store.getItem(methodKey);
    onTestFinished(() => { if (previous === null) store.removeItem(methodKey); else store.setItem(methodKey, previous); });
    store.setItem(methodKey, "kana");
  }
}

test("保存済みのかなで今日の一首と百首通しを開き、英字・ローマ字にも切り替えられる", async ({ onTestFinished }) => {
  const prepare = vi.spyOn(soundEngine, "prepare");
  rememberKana();
  const { host, click, send, cleanup } = await mount();
  onTestFinished(cleanup);
  expect(host.querySelector("h1")?.textContent).toBe("百人一首");
  expect(host.querySelector("nav a[href='/practice']")?.textContent).toBe("自主練");
  expect(host.querySelector("a[href^='/practice/long-text']")).toBeNull();
  expect(host.textContent).toContain("ログイン不要 · 一人練習は時間制限なし · 番付なし");
  const link = () => host.querySelector('a[href="/karuta"]');
  const story = () => host.querySelector('a[href="/practice/hyakunin-isshu/17/story"]');
  const section = host.querySelector(".classics")?.nextElementSibling;
  expect(section?.querySelector("h2")?.textContent).toBe("物語で学ぶ百人一首");
  expect(section?.textContent).toMatch(/読むところ.*打つところ.*絵が動きます/);
  expect(section?.querySelector("a")).toBe(story());
  expect(story()?.textContent).toBe("第17番　二本の指");
  expect(host.querySelectorAll('a[href^="/practice/hyakunin-isshu/"]')).toHaveLength(1);
  expect(section?.nextElementSibling).toBe(link());
  expect(link()?.textContent).toContain("打鍵かるた");
  expect(host.textContent).toContain("日本語配列（JIS）のキーボードで、IMEをオフにして打ちます。");
  expect(host.textContent).toContain("本文は縦書きにもできます。");
  expect(host.textContent).not.toMatch(/ローマ字入力のみ|「英字・ローマ字」を選んでください/);
  click("一人練習　開く");
  expect(host.textContent).toContain("保存できる場合は、進捗をこのブラウザに保存し、同じブラウザを使う人と共有します。入力した文字は保存しません。");
  expect(link()).not.toBeNull();
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("かな入力（JIS）");
  expect(host.querySelectorAll(".ogura-menu li button:enabled")).toHaveLength(10);
  expect(localStorage.getItem(progressKey)).toBeNull();
  expect(prepare).not.toHaveBeenCalled();
  click("今日の一首");
  expect(location.pathname).toBe("/practice/hyakunin-isshu/" + todayPoem().number);
  expect(host.querySelector("h3")?.textContent).toContain(`第${todayPoem().number}番`);
  expect(document.activeElement).toBe(kanaBoard(host));
  expect(host.querySelector(".practice-method, .ogura-typing input")).toBeNull();
  expect(prepare).toHaveBeenCalledTimes(1);
  click("練習を閉じる");
  click("百首通し");
  click("第1番から始める");
  expect(document.activeElement).toBe(kanaBoard(host));
  expect(host.querySelector(".ogura-typing input")).toBeNull();
  expect(entry(loadProgress().progress, ogura[0], "hundred")?.status).toBe("practicing");
  click("練習を閉じる");
  for (const store of [localStorage, sessionStorage]) expect(store.getItem(methodKey)).toBe("kana");
  click("英字・ローマ字");
  expect(prepare).toHaveBeenCalledTimes(2);
  click("第1番から始める");
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(kanaBoard(host)).toBeNull();
  expect(host.querySelector(".ogura-typing input")).not.toBeNull();
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector(".practice-method")).toBeNull();
  expect(link()).toBeNull();
  expect(story()).toBeNull();
  click("練習を閉じる");
  expect(link()).not.toBeNull();
  expect(story()).not.toBeNull();
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("英字・ローマ字");
  expect(send).not.toHaveBeenCalled();
});

function editKarutaInput(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("かるたは参加条件と記録、作成・参加、詳しい遊び方の順で対戦前から案内する", async ({ onTestFinished }) => {
  const { host, cleanup, send } = await mount("/karuta");
  onTestFinished(cleanup);
  const area = host.querySelector(".karuta")!;
  const text = area.textContent!;
  const [before, after] = text.split("試合を作る");
  expect(before).toMatch(/上の句.*下の句.*一時コードは対戦相手一人だけ.*サーバーが参加を受け付ける時点で試合作成から10分未満.*2人が揃うと3秒後/);
  expect(before).toMatch(/確定した回答は判定のため送信.*入力履歴は保存しません.*一人練習の進捗や番付には記録しません/);
  expect(area.querySelector("form label")?.textContent).toBe("一時コード");
  expect(after).toMatch(/一時コード.*参加する.*遊び方.*第1〜3番.*サーバーの処理順.*60秒.*自動的に再接続.*1時間.*削除/);
  expect(area.querySelector("h3")?.textContent).toBe("遊び方");
  expect(send).not.toHaveBeenCalled();
});

test("かるたはローマ字を選んで初めて作成・参加でき、期限切れや中断で一人練習の記録を変えない", async ({ onTestFinished }) => {
  const key = "dakenbu_training_method_v1";
  for (const store of [localStorage, sessionStorage]) {
    const previous = store.getItem(key);
    onTestFinished(() => { if (previous === null) store.removeItem(key); else store.setItem(key, previous); });
    store.setItem(key, "kana");
  }
  localStorage.setItem(progressKey, "broken");
  const { host, click, cleanup, send } = await mount("/karuta");
  onTestFinished(cleanup);
  const field = host.querySelector<HTMLInputElement>(".karuta input")!;
  const join = host.querySelector<HTMLButtonElement>(".karuta form button")!;
  const create = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "試合を作る")!;
  expect([create.disabled, field.disabled, join.disabled]).toEqual([true, true, true]);
  expect(sessionStorage.getItem(key)).toBe("kana");
  click("英字・ローマ字");
  expect([create.disabled, field.disabled, join.disabled]).toEqual([false, false, true]);
  const code = "a".repeat(22);
  editKarutaInput(field, code);
  expect(join.disabled).toBe(false);
  click("かな入力（JIS）");
  expect([create.disabled, field.disabled, join.disabled]).toEqual([true, true, true]);
  act(() => {
    create.click();
    join.click();
    field.form!.requestSubmit();
  });
  expect(send).not.toHaveBeenCalled();
  click("英字・ローマ字");
  send.mockResolvedValueOnce(new Response("{}", { status: 403 }));
  await act(async () => { join.click(); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toBe("/api/karuta");
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ op: "join", code });
  expect(host.textContent).toMatch(/期限切れ.*新しい試合/);
  click("対戦の入口に戻る");
  expect(host.querySelector<HTMLInputElement>(".karuta input")?.value).toBe("");
  const confirmClose = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  send.mockImplementationOnce((_, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("closed")));
  }));
  click("試合を作る");
  expect(JSON.parse(send.mock.calls[1][1].body).op).toBe("issue");
  const leaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(leaving()).toBe(true);
  expect(host.querySelector(".practice-method, nav, a[href^='/practice/hyakunin-isshu']")).toBeNull();
  click("対戦を閉じる");
  expect(confirmClose).toHaveBeenCalledWith(expect.stringContaining("戻れません"));
  expect(send.mock.calls[1][1].signal.aborted).toBe(false);
  click("対戦を閉じる");
  expect(send.mock.calls[1][1].signal.aborted).toBe(true);
  expect(leaving()).toBe(false);
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("英字・ローマ字");
  expect(host.querySelector('a[href="/practice/hyakunin-isshu"]')).not.toBeNull();
  expect(localStorage.getItem(progressKey)).toBe("broken");
});

test("打鍵かるたの共通出典は一人練習の固定版・変更履歴・利用条件を保ち、教材版を断定しない", async ({ onTestFinished }) => {
  const { host, click, cleanup, show, send } = await mount();
  onTestFinished(cleanup);
  const sources = () => host.querySelector(".classic-sources")!;
  const links = () => Array.from(sources().querySelectorAll("a"), a => [a.textContent, a.href]);
  click("一人練習　開く");
  const solo = links();
  await show(host.querySelector<HTMLAnchorElement>('a[href="/karuta"]')!.pathname);
  expect(host.querySelector(".karuta")).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(links()).toEqual(solo);
  expect(sources().textContent).toContain("固定版 240235");
  expect(sources().textContent).not.toMatch(/教材第\d+版/);
  expect(sources().textContent).toContain("教材を CC BY-SA 4.0");
  expect(sources().hasAttribute("data-edition")).toBe(false);
});

for (const winner of [1, null] as const) {
  const outcome = winner ? "第1席が獲得" : "獲得者なし";
  test("打鍵かるたで第2番だけを改訂。決着・再接続・縦横切替・終了でも試合の版を示す " + outcome, async ({ onTestFinished }) => {
    const { host, send, click, cleanup } = await mount("/karuta/");
    onTestFinished(cleanup);
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    if (!("scrollIntoView" in HTMLElement.prototype)) {
      Object.assign(HTMLElement.prototype, { scrollIntoView: vi.fn() });
      onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); });
    }

    const revised = {
      ...ogura[1], revision: ogura[1].revision + 1, author: "試合開始時の作者",
      segments: [{ text: "試合の本文", reading: "しあいのほんぶん" }, ...ogura[1].segments.slice(1)],
    };
    const results: MatchView["results"] = [
      { card: revised, winner }, { card: ogura[2], winner: null }, { card: ogura[0], winner: 2 },
    ];
    function reply(phase: MatchView["phase"], count: number, scores: MatchView["scores"], wrong?: true) {
      const view: MatchView = { seat: 1, phase, seconds: 3, scores, wrong, results: results.slice(0, count) };
      send.mockResolvedValueOnce(Response.json(view));
    }
    const tick = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const score = winner ?? 0;
    send.mockResolvedValueOnce(Response.json({ code: "a".repeat(22), issued: 0, signature: "test" }));
    reply("playing", 0, [0, 0]);
    reply("playing", 0, [0, 0], true);
    reply("interval", 1, [score, 0]);
    reply("playing", 1, [score, 0]);
    send.mockRejectedValueOnce(new TypeError("offline"));
    reply("finished", 3, [score, 1]);

    function checkRevised(vertical: boolean) {
      const card = host.querySelector(".karuta-result")!;
      expect(card.textContent).toContain("第2番　試合開始時の作者　" + outcome);
      expect(card.textContent).toContain("試合の本文しあいのほんぶん");
      expect(card.textContent?.match(/教材第\d+版/g)).toEqual([`教材第${revised.revision}版`]);
      expect(card.querySelector(".classic-paper")?.getAttribute("data-vertical")).toBe(String(vertical));
      expect(host.querySelector(".ogura-result")).toBeNull();
      expect(host.querySelector(".classic-sources")!.textContent).not.toMatch(/教材第\d+版/);
    }
    expect(send).not.toHaveBeenCalled();
    expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("英字・ローマ字");
    click("試合を作る");
    await tick(0);
    expect(host.querySelector(".karuta-prompt")).not.toBeNull();
    expect(host.querySelector(".practice-method, nav, a[href='/practice/hyakunin-isshu']")).toBeNull();
    expect(host.textContent).toContain("試合に戻れません");
    expect(JSON.parse(send.mock.calls[0][1].body).op).toBe("issue");
    expect.soft(host.innerHTML.match(/第2番|試合の本文|教材第\d+版|data-edition/g)).toBeNull();
    const input = host.querySelector<HTMLInputElement>(".karuta form input")!;
    editKarutaInput(input, "xyz");
    expect(send).toHaveBeenCalledTimes(2);
    click("確定");
    await tick(0);
    expect(JSON.parse(send.mock.calls[2][1].body)).toMatchObject({ op: "answer", round: 1, answer: "xyz" });
    expect(host.textContent).toContain("もう一度");
    input.setSelectionRange(1, 2);
    click("縦書き");
    expect(host.querySelector(".karuta input")).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["xyz", 1, 2]);
    expect(host.innerHTML).not.toMatch(/第2番|試合の本文|教材第\d+版|data-edition/);
    click("横書き");
    if (winner) {
      const reading = revised.segments.slice(3).map(s => s.reading).join("");
      const answer = new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;
      editKarutaInput(input, answer);
      expect(host.textContent).not.toContain("もう一度");
      click("確定");
      await tick(0);
      expect(JSON.parse(send.mock.calls[3][1].body)).toMatchObject({ op: "answer", round: 1, answer });
    } else await tick();
    checkRevised(false);
    expect(host.textContent).toContain(`第1席 ${score}枚 ／ 第2席 0枚`);
    click("縦書き");
    checkRevised(true);
    await tick();
    expect(host.innerHTML).not.toMatch(/教材第\d+版|data-edition/);
    await tick();
    expect(host.textContent).toContain("再接続中");
    click("今すぐ再接続");
    await tick(0);
    expect(host.textContent).not.toContain("再接続中");
    checkRevised(true);
    click("横書き");
    checkRevised(false);
    expect(host.textContent).toContain(`第1席 ${score}枚 ／ 第2席 1枚`);
    const cards = Array.from(host.querySelectorAll(".karuta-result"), el => el.textContent?.match(/第\d+番|教材第\d+版/g));
    expect(host.textContent).toContain(winner ? "引き分け" : "第2席の勝ち");
    expect(host.querySelector('a[href="/practice/hyakunin-isshu"]')).not.toBeNull();
    expect(localStorage.getItem(progressKey)).toBeNull();
    expect(cards).toEqual(results.map(({ card }) => [`第${card.number}番`, `教材第${card.revision}版`]));
  });
}

test("出典・利用条件は全首共通で、決まり字の未開示中は歌のIDと版を伏せる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  const sources = () => host.querySelector(".classic-sources")!;
  const links = () => Array.from(sources().querySelectorAll("a"), a => a.href);
  const shared = links();
  expect(shared).toContain("https://ja.wikisource.org/w/index.php?oldid=240235");
  expect(shared).toContain("https://creativecommons.org/licenses/by-sa/4.0/deed.ja");
  expect(shared).toContain("https://creativecommons.org/licenses/by-sa/3.0/legalcode.en");
  expect(sources().textContent).toContain("全100首の採用記録");
  expect(sources().textContent).toContain("出典と変更履歴");
  expect(sources().textContent).toContain("無保証");
  click("決まり字");
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(links()).toEqual(shared);
  expect(sources().hasAttribute("data-edition")).toBe(false);
  expect(sources().textContent).not.toMatch(/教材第\d+版/);
  click("答えを見る");
  expect(links()).toEqual(shared);
  expect(sources().getAttribute("data-edition")).toBe(`${ogura[0].id}-v${ogura[0].revision}`);
  expect(sources().textContent).toContain(`教材第${ogura[0].revision}版を CC BY-SA 4.0`);
});

const typingField = (host: HTMLElement) => host.querySelector<HTMLInputElement>(".ogura-typing input")!;
const typed = (host: HTMLElement) => host.querySelector(".prompt-done")?.textContent;
const confirmed = (host: HTMLElement) => host.querySelector(".ogura-reading > span")?.textContent;

function press(target: EventTarget, key: string, options: KeyboardEventInit = {}) {
  const code = /^[a-z]$/.test(key) ? "Key" + key.toUpperCase() : key;
  const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

function typeKeys(host: HTMLElement, keys: string) {
  const field = typingField(host);
  act(() => {
    for (const key of keys) press(field, key);
  });
}

function enterExample(host: HTMLElement, round: Round) {
  typeKeys(host, example(round));
}

function expectBeforeLastKey(host: HTMLElement, round: Round, keys: string) {
  expect(host.querySelector(".ogura-result")).toBeNull();
  if (round.mode === "full" || round.mode === "hundred") {
    const fifth = new JapaneseTypingEngine(round.item.segments[4].reading).getDisplayState().remainingRomaji;
    expect(host.querySelector(".classic-lines > p:nth-child(5)")?.getAttribute("aria-current")).toBe("step");
    expect(typed(host)).toBe(fifth.slice(0, -1));
    expect(host.querySelector(".prompt-cursor")?.textContent).toBe(keys.slice(-1));
    expect(host.querySelector(".prompt-guide")?.textContent).toBe(fifth);
  } else {
    expect(typed(host)).toBe(keys.slice(0, -1));
  }
}

// Derive the expected controls from current-edition files, even if 001_1_1 is missing.
const recordings = import.meta.glob("/src/client/audio/cheers/_ogura/*.mp3");
const recordedBuild = ["male-a_", "", "female-d_"].some(prefix =>
  ogura.some(({ number, revision }) => [1, 2, 3, 4, 5].some(i =>
    `/src/client/audio/cheers/_ogura/${prefix}${String(number).padStart(3, "0")}_${revision}_${i}.mp3` in recordings)));

function expectResult(host: HTMLElement, item: Round["item"], mode: Round["mode"], status: string,
  { missed = false, recorded = recordedBuild } = {}) {
  const sheet = host.querySelector(".classic-sheet")!;
  expect(sheet.querySelector([
    ".ogura-typing", ".ogura-reading", ".prompt-roman", ".prompt-guide", ".prompt-done", ".prompt-cursor",
    "[data-kana-board]", "input", "[aria-current=step]",
  ].join(","))).toBeNull();
  expect(sheet.matches(".ogura-result")).toBe(true);
  expect(Array.from(sheet.querySelectorAll(".classic-lines > p"), p => Array.from(p.children, s => s.textContent)))
    .toEqual(item.segments.map(p => [p.text, p.reading]));
  const title = sheet.querySelector("h3")?.textContent;
  expect(title).toContain(`第${item.number}番　${item.author}`);
  if (mode === "author") {
    expect(title).toContain(item.authorReading);
    if (item.number === 17) expect(title).toContain("ありわらのなりひらあそん");
  }
  expect(sheet.querySelector(".classic-sources")?.getAttribute("data-edition")).toBe(`${item.id}-v${item.revision}`);
  const result = sheet.querySelector('[role="status"]');
  const notice = sheet.querySelector('[aria-live="polite"]:not(.ogura-loading)');
  expect(result?.textContent).toBe(status);
  expect(notice?.textContent).toBe(missed ? "最後の入力にミスがありました。" : undefined);
  expect(sheet.querySelector(".classic-paper")?.nextElementSibling).toBe(missed ? notice : result);
  const buttons = ["横書き", "縦書き", ...(mode === "hundred" ? ["次へ"] : ["もう一度", "次の番へ", "ランダムに一首"]), "練習を閉じる"];
  if (recorded) buttons.push("一首を聴く");
  expect(Array.from(sheet.querySelectorAll("button"), b => b.textContent)).toEqual(buttons);
}

// Give the other tab (or a storage failure) the same opportunity to intervene
// as before, immediately before the key that records the answer.
function beforeLastKey(host: HTMLElement, round: Round) {
  if (round.method === "kana") {
    const board = kanaBoard(host);
    const { reading } = createOguraKana(round).engine.display();
    const keys = [...reading].flatMap(ch => kanaKeys(ch)!);
    const last = keys.pop()!;
    for (const key of keys) kanaPress(board, key.code, { shiftKey: key.shift });
    expect(document.activeElement).toBe(board);
    return () => kanaPress(board, last.code, { shiftKey: last.shift });
  }
  const keys = example(round);
  typeKeys(host, keys.slice(0, -1));
  expectBeforeLastKey(host, round, keys);
  expect(typingField(host)).not.toBeNull();
  return () => typeKeys(host, keys.slice(-1));
}

async function openSeventeen(mode: Round["mode"]) {
  const view = await mount("/practice/hyakunin-isshu", true);
  view.click("一人練習　開く");
  view.click(modes[mode]);
  view.click("次の10首");
  act(() => view.host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[6].click());
  return view;
}

const hub = "/practice/hyakunin-isshu";

async function moveHistory(delta: number) {
  await act(async () => {
    await new Promise<void>(resolve => {
      window.addEventListener("popstate", () => resolve(), { once: true });
      history.go(delta);
    });
    await vi.dynamicImportSettled();
  });
}

test.each([["full", ""], ["lower", "/shimonoku"], ["author", "/author"], ["kimari", "/kimariji"]] as const)(
  "一覧・戻る・進む・直開きで同じ第17番の %s を一度だけ開始する", async (mode, suffix) => {
    const prepare = vi.spyOn(soundEngine, "prepare");
    const write = vi.spyOn(Storage.prototype, "setItem");
    const path = hub + "/17" + suffix;
    const initial = start(ogura[16], mode);
    function check(host: HTMLElement) {
      expect(host.querySelector("h1")?.textContent).toBe("百人一首");
      expect(host.querySelector("h3")?.textContent).toContain(modes[mode]);
      expect(host.textContent).not.toContain("本文は縦書きにもできます。");
      expect(host.querySelector(".classics > p")?.textContent).toBe("保存した進捗は同じブラウザを使う人と共有します。入力した文字は保存しません。");
      expect(host.querySelector(".ogura-menu")).toBeNull();
      expect(typed(host)).toBe("");
      expect(Array.from(host.querySelectorAll(".classic-lines p > span:first-child"), el => el.textContent))
        .toEqual(promptFor(initial).segments.map(s => s.text));
      expect(!!host.querySelector(`a[href="${hub}/17/story"]`)).toBe(mode === "full");
      if (mode === "kimari") expect(host.innerHTML).not.toMatch(/第17番|在原業平|ogura-017/);
    }
    const { host, click, cleanup } = await openSeventeen(mode);
    try {
      expect(location.href).toBe(location.origin + path);
      expect(prepare).toHaveBeenCalledTimes(1);
      check(host);
      typeKeys(host, example(initial)[0]);
      prepare.mockClear(); // Without audio output a key press also prepares sound.
      await moveHistory(-1);
      expect(location.pathname).toBe(hub);
      expect(host.querySelector(".ogura-menu li button")?.textContent).toContain("第11番");
      expect(host.querySelector(".ogura-menu [aria-pressed=true]")?.textContent).toBe(modes[mode]);
      await moveHistory(1);
      check(host);
      expect(prepare).toHaveBeenCalledTimes(1);
      write.mockClear();
      const length = history.length;
      enterExample(host, initial);
      expect(write.mock.calls.filter(([key]) => key === progressKey)).toHaveLength(1);
      expect(location.href).toBe(location.origin + path);
      const completed = localStorage.getItem(progressKey);
      click("もう一度");
      expect(history.length).toBe(length);
      check(host);
      await moveHistory(-1);
      await moveHistory(1);
      expect(localStorage.getItem(progressKey)).toBe(completed);
      expect(write.mock.calls.filter(([key]) => key === progressKey)).toHaveLength(1);
    } finally {
      cleanup();
    }
    const direct = await mount(path + "/", true);
    onTestFinished(direct.cleanup);
    check(direct.host);
    direct.click("練習を閉じる");
    expect(location.pathname).toBe(hub);
    expect(direct.host.querySelector(".ogura-menu [aria-pressed=true]")?.textContent).toBe(modes[mode]);
  },
);

test("第17番の一首通しから物語を開いて戻ると歌の先頭になり、暗記へ移ると手本を消す", async () => {
  const { host, show, cleanup } = await mount(hub + "/17", true);
  onTestFinished(cleanup);
  typeKeys(host, "chi");
  act(() => host.querySelector<HTMLAnchorElement>(`a[href="${hub}/17/story"]`)!.click());
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(location.pathname).toBe(hub + "/17/story");
  expect(host.querySelector(".ogura-story h1")?.textContent).toBe("二本の指");
  await moveHistory(-1);
  expect(location.pathname).toBe(hub + "/17");
  expect(typed(host)).toBe("");
  await show(hub + "/17/author");
  expect(host.innerHTML).not.toMatch(/在原業平|あり[はわ]ら|二本の指/);
  typeKeys(host, "ari");
  await show(hub + "/18/author");
  expect(typed(host)).toBe("");
  enterExample(host, start(ogura[17], "author"));
  expect(entry(loadProgress().progress, ogura[17], "author")?.status).toBe("solo");
});

function space(options: KeyboardEventInit = {}) {
  let event!: KeyboardEvent;
  act(() => { event = press(document.activeElement!, " ", { code: "Space", ...options }); });
  return event.defaultPrevented;
}

test.each(["roman", "kana"] as const)("百首通しの結果でSpaceを押すと最新位置に一度だけ進み、長押ししても打てる (%s)", async method => {
  if (method === "kana") rememberKana();
  const { host, cleanup } = await mount(hub + "/all", true);
  onTestFinished(cleanup);
  const length = history.length;
  beforeLastKey(host, start(ogura[0], "hundred", method))();
  expect(loadProgress().progress.completed).toBe(1);
  finishElsewhere(1);
  const prepare = vi.spyOn(soundEngine, "prepare");
  const write = vi.spyOn(Storage.prototype, "setItem");
  expect(space()).toBe(true);
  expect(host.querySelector("h3")?.textContent).toContain("第3番");
  expect(document.activeElement).toBe(method === "kana" ? kanaBoard(host) : typingField(host));
  const sound = vi.spyOn(soundEngine, "press");
  expect(space({ repeat: true })).toBe(true);
  expect(sound).not.toHaveBeenCalled();
  expect(typed(host)).toBe("");
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(write.mock.calls.filter(([key]) => key === progressKey)).toHaveLength(1);
  expect(loadProgress().progress.completed).toBe(2);
  expect(history.length).toBe(length);
  expect(location.pathname).toBe(hub + "/all");
  document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }));
  if (method === "kana") typeKana(kanaBoard(host), "あ");
  else typeKeys(host, "a");
  expect(typed(host)).toBe(method === "kana" ? "あ" : "a");
});

test("百首通しの結果ではSpaceの長押し・変換・修飾と他のボタンを区別し、次へにフォーカスしても一度だけ進む", async () => {
  const { host, cleanup } = await mount(hub + "/all");
  onTestFinished(cleanup);
  enterExample(host, start(ogura[0], "hundred"));
  const prepare = vi.spyOn(soundEngine, "prepare");
  expect(space({ repeat: true })).toBe(true);
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true },
    { altKey: true }, { metaKey: true }]) expect(space(options)).toBe(false);
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>(".ogura-result button"));
  buttons.find(b => b.textContent === "縦書き")!.focus();
  expect(space()).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
  buttons.find(b => b.textContent === "次へ")!.focus();
  expect(space()).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
});

test.each([["full", ""], ["lower", "/shimonoku"], ["author", "/author"], ["kimari", "/kimariji"]] as const)(
  "%s の結果からSpace・次の番・ランダムで移動し、戻っても答えを伏せて打てる", async (mode, suffix) => {
    finishElsewhere(0);
    const { host, click, cleanup } = await openSeventeen(mode);
    onTestFinished(cleanup);
    function check(number: number) {
      const initial = start(ogura[number - 1], mode);
      expect(location.pathname).toBe(hub + "/" + number + suffix);
      expect(host.querySelector("h3")?.textContent).toContain(modes[mode]);
      expect(document.activeElement).toBe(typingField(host));
      expect(typed(host)).toBe("");
      expect(Array.from(host.querySelectorAll(".classic-lines p > span:first-child"), el => el.textContent))
        .toEqual(promptFor(initial).segments.map(s => s.text));
      if (mode !== "full") expect(host.textContent).toContain("答えを見る");
      if (mode === "author") expect(host.textContent).not.toContain(initial.item.author);
      if (mode === "kimari") expect(host.textContent).not.toContain("第" + number + "番");
      enterExample(host, initial);
      expect(host.querySelector(".ogura-result h3")?.textContent).toContain("第" + number + "番");
    }
    if (mode !== "full") click("答えを見る");
    enterExample(host, start(ogura[16], mode));
    const retry = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "もう一度")!;
    retry.focus();
    expect(space()).toBe(false);
    retry.blur();
    expect(space()).toBe(true);
    expect(space({ repeat: true })).toBe(true);
    expect(entry(loadProgress().progress, ogura[16], mode)?.status).toBe("helped");
    check(18);
    await moveHistory(-1);
    check(17);
    click("次の番へ");
    check(18);
    const random = vi.spyOn(Math, "random").mockReturnValue(0.999999);
    click("ランダムに一首");
    check(100);
    click("次の番へ");
    check(1);
    random.mockReturnValue(0);
    click("ランダムに一首");
    check(2);
    click("ランダムに一首");
    check(1);
    expect(loadProgress().progress.completed).toBe(1);
  });

test("苦手な歌だけの一覧から始めても次の番へ進める", async () => {
  revealElsewhere(0);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  act(() => host.querySelector<HTMLInputElement>('.ogura-filters input[type="checkbox"]')!.click());
  const choices = host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button");
  expect(choices).toHaveLength(1);
  act(() => choices[0].click());
  enterExample(host, start(ogura[0], "author"));
  click("次の番へ");
  expect(location.pathname).toBe(hub + "/2/author");
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
});

test("今日の一首からSpaceで進むとかな入力を保ち、琴なしで次の第一句を読む", async () => {
  const { host, click, requests } = await typingWithSlowAudio("kana");
  click("今日の一首");
  const today = todayPoem();
  beforeLastKey(host, start(today, "full", "kana"))();
  const count = requests().length;
  expect(space()).toBe(true);
  const next = ogura[today.number % ogura.length];
  expect(location.pathname).toBe(hub + "/" + next.number);
  expect(requests().slice(count)).toEqual([[next.number + "/1", false]]);
  expect(document.activeElement).toBe(kanaBoard(host));
  beforeLastKey(host, start(next, "full", "kana"))();
  expectResult(host, next, "full", "手本使用", { recorded: true });
});

test("百首通しの直開き・履歴復帰は続きから一度だけ開始し、次へで履歴を増やさない", async () => {
  finishElsewhere(0);
  const prepare = vi.spyOn(soundEngine, "prepare");
  const { host, click, cleanup } = await mount(hub + "/all", true);
  onTestFinished(cleanup);
  const length = history.length;
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
  enterExample(host, start(ogura[1], "hundred"));
  expect(loadProgress().progress.completed).toBe(2);
  click("次へ");
  expect(history.length).toBe(length);
  expect(location.href).toBe(location.origin + hub + "/all");
  typeKeys(host, "a");
  click("練習を閉じる");
  await moveHistory(-1);
  expect(host.querySelector("h3")?.textContent).toContain("第3番");
  expect(typed(host)).toBe("");
  expect(loadProgress().progress.completed).toBe(2);
});

test.each(["/all/", "/all", "/1", "/17/author"])("履歴を2つ戻る・進むと同じ %s でも出題し直す", async suffix => {
  const { host, click, cleanup } = await mount(hub + suffix, true);
  onTestFinished(cleanup);
  const hundred = suffix.startsWith("/all");
  const author = suffix === "/17/author";
  click("練習を閉じる");
  if (hundred) click("第1番から始める");
  else {
    if (author) click("次の10首");
    act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[author ? 6 : 0].click());
  }
  if (author) {
    click("答えを見る");
    typeKeys(host, "ari");
    expect(host.textContent).toContain(ogura[16].author);
  } else {
    enterExample(host, start(ogura[0], hundred ? "hundred" : "full"));
    expect(host.querySelector(".ogura-result")).not.toBeNull();
  }
  const saved = loadProgress().progress;
  const length = history.length;
  for (const step of [-2, 2]) {
    await moveHistory(step);
    expect(location.pathname).toBe(hub + (step < 0 ? suffix : suffix.replace(/\/$/, "")));
    expect(history.length).toBe(length);
    expect(host.querySelector("h3")?.textContent).toContain(hundred ? "第2番" : author ? "第17番" : "第1番");
    expect(typed(host)).toBe("");
    if (author) expect(host.innerHTML).not.toMatch(/在原業平|あり[はわ]ら/);
    // The normal start of poem 2 can add its first practicing entry, never another answer.
    expect(loadProgress().progress).toEqual(hundred ? record(saved, start(ogura[1], "hundred")) : saved);
    if (step < 0) {
      typeKeys(host, hundred ? "ha" : "a");
      expect(typed(host)).toBe(hundred ? "ha" : "a");
    }
  }
});

test("第100番の結果から別の /all に移動しても完走を保ち、新しい回を始めない", async () => {
  const previous = ogura.slice(0, 99).reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress());
  localStorage.setItem(progressKey, JSON.stringify(previous));
  const { host, click, cleanup } = await mount(hub + "/all", true);
  onTestFinished(cleanup);
  click("練習を閉じる");
  click("第100番から始める");
  enterExample(host, start(ogura[99], "hundred"));
  const saved = localStorage.getItem(progressKey);
  for (const step of [-2, 2]) {
    await moveHistory(step);
    expect(host.textContent).toContain("百首通しを完走しました");
    expect(host.querySelector(".ogura-result, .ogura-typing")).toBeNull();
    expect(localStorage.getItem(progressKey)).toBe(saved);
  }
});

function failInitialReads(count: number) {
  const get = Storage.prototype.getItem;
  return vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, name: string) {
    if (name === progressKey && count-- > 0) throw Error("unavailable");
    return get.call(this, name);
  });
}

test.each(["空の保存先に復旧", "初回書込失敗"])("%sで保存先を確認したら、別タブが進んでも未入力の第1番を保つ", async scenario => {
  const set = Storage.prototype.setItem;
  const failure = scenario === "空の保存先に復旧" ? failInitialReads(4)
    : vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, key, value) {
      if (key === progressKey) throw Error("unavailable");
      set.call(this, key, value);
    });
  const { host, cleanup } = await mount(hub + "/all");
  onTestFinished(cleanup);
  failure.mockRestore();
  const field = typingField(host);
  expect(localStorage.getItem(progressKey)).toBeNull();
  finishElsewhere(0);
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain("1 / 100首 完了");
  expect(host.querySelector("h3")?.textContent).toContain("第1番");
  expect(typingField(host)).toBe(field);
});

for (const method of ["roman", "kana"]) {
  test.each([0, 2, 4])(`/all（${method}）で先頭の読取例外が %i 回なら未入力のうちに第2番になる`, async failures => {
    if (method === "kana") rememberKana();
    finishElsewhere(0);
    const prepare = vi.spyOn(soundEngine, "prepare");
    failInitialReads(failures);
    const { host, cleanup } = await mount(hub + "/all");
    onTestFinished(cleanup);
    expect(host.querySelector("h3")?.textContent).toContain("第2番");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(entry(loadProgress().progress, ogura[1], "hundred")?.status).toBe("practicing");
    if (!failures) expect(prepare).toHaveBeenCalledTimes(1);
    if (method === "kana") typeKana(kanaBoard(host), "は");
    else typeKeys(host, "ha");
    expect(typed(host)).toBe(method === "kana" ? "は" : "ha");
  });

  test(`/all（${method}）で未入力のうちに完走記録が読めたら第1番を開かない`, async () => {
    if (method === "kana") rememberKana();
    const saved = JSON.stringify(ogura.reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress()));
    localStorage.setItem(progressKey, saved);
    failInitialReads(4);
    const { host, cleanup } = await mount(hub + "/all");
    onTestFinished(cleanup);
    expect(host.textContent).toContain("百首通しを完走しました");
    expect(host.querySelector(".ogura-typing")).toBeNull();
    expect(localStorage.getItem(progressKey)).toBe(saved);
  });

  test(`/all（${method}）で入力後に読めたら今の歌を終えてから保存先の続きへ進む`, async () => {
    if (method === "kana") rememberKana();
    finishElsewhere(0);
    finishElsewhere(1);
    const read = failInitialReads(Infinity);
    const { host, click, cleanup } = await mount(hub + "/all");
    onTestFinished(cleanup);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
    const kana = method === "kana";
    const input = kana ? kanaBoard(host) : typingField(host);
    const answer = kana ? ogura[0].segments.map(s => s.reading).join("") : example(start(ogura[0], "hundred"));
    const type = (text: string) => kana ? typeKana(input, text) : typeKeys(host, text);
    type(answer[0]);
    read.mockRestore();
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(host.querySelector("h3")?.textContent).toContain("第1番");
    expect(typed(host)).toBe(answer[0]);
    type(answer.slice(1));
    click("次へ");
    expect(host.querySelector("h3")?.textContent).toContain("第3番");
  });
}

test("完走済みの /all を開き直しても明示的に始めるまで完走記録を保つ", async () => {
  const finished = ogura.reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress());
  const saved = JSON.stringify(finished);
  localStorage.setItem(progressKey, saved);
  const { host, click, cleanup } = await mount(hub + "/all/", true);
  onTestFinished(cleanup);
  expect(host.querySelector("h1")?.textContent).toBe("百人一首　百首通し");
  expect(host.textContent).toContain("百首通しを完走しました");
  expect(typingField(host)).toBeNull();
  click("練習を閉じる");
  await moveHistory(-1);
  expect(localStorage.getItem(progressKey)).toBe(saved);
  const length = history.length;
  click("新しい回を始める");
  expect(history.length).toBe(length);
  expect(host.querySelector("h3")?.textContent).toContain("第1番");
  expect(loadProgress().progress.completed).toBe(0);
});

function kanaPress(board: HTMLElement, code: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    code, key: code === "Escape" ? code : "?", bubbles: true, cancelable: true, ...options,
  });
  // jsdom timestamps use the Unix epoch. Browser key events use the performance clock.
  Object.defineProperty(event, "timeStamp", { value: performance.now() });
  act(() => { board.dispatchEvent(event); });
}

function typeKana(board: HTMLElement, reading: string) {
  for (const ch of reading) {
    for (const key of kanaKeys(ch)!) kanaPress(board, key.code, { shiftKey: key.shift });
  }
}

function expectKanaLayout(board: HTMLElement) {
  const frame = board.querySelector(".typing-line.prompt-roman")!;
  expect(frame.querySelector(".prompt-guide")).not.toBeNull();
  expect(frame.querySelector(".kana-hint, [aria-live]")).toBeNull();
  expect(board.querySelector(".kana-hint")).not.toBeNull();
  expect(board.querySelector('[aria-live="polite"]')).not.toBeNull();
}

test("かな盤の操作だけを判定し、濁点を含む句の案内と本文が一緒に進む", async () => {
  rememberKana();
  const { host, click, cleanup } = await openSeventeen("full");
  onTestFinished(cleanup);
  const board = kanaBoard(host);
  const sound = vi.spyOn(soundEngine, "press");
  const hint = () => document.getElementById(board.getAttribute("aria-describedby")!)?.textContent;
  const current = () => host.querySelector('.classic-lines [aria-current="step"] .classic-reading')?.textContent;
  expect(document.activeElement).toBe(board);
  expectKanaLayout(board);
  expect(board.querySelector(".kana-hint")?.contains(document.getElementById(board.getAttribute("aria-describedby")!))).toBe(true);
  expect(hint()).toBe("次のキー　ち（A）");
  kanaPress(board, "KeyA", { repeat: true });
  kanaPress(board, "KeyA", { isComposing: true });
  expect(board.textContent).toContain("IMEをオフ");
  kanaPress(board, "Escape", { keyCode: 229 });
  kanaPress(board, "IntlBackslash");
  expect(board.textContent).toContain("このキーは使えません");
  const close = host.querySelector<HTMLButtonElement>(".classic-sheet .action-link")!;
  act(() => { close.focus(); window.dispatchEvent(new Event("focus")); });
  kanaPress(board, "KeyA");
  kanaPress(close, "Escape");
  expect(document.activeElement).toBe(close);
  expect(typed(host)).toBe("");
  expect(sound).not.toHaveBeenCalled();
  act(() => board.click());
  typeKana(board, "ちはやふ");
  expect(current()).toBe("ちはやぶる");
  expect(typed(host)).toBe("ちはやふ");
  expect(hint()).toContain("濁点");
  kanaPress(board, "Period");
  click("縦書き");
  expect(document.activeElement).toBe(board);
  expect(board.textContent).toContain("ミス");
  expect(hint()).toContain("濁点");
  kanaPress(board, "BracketLeft");
  expect(hint()).toBe("次のキー　る（.）");
  expect(current()).toBe("ちはやぶる");
  kanaPress(board, "Period");
  expect(current()).toBe("かみよもきかず");
  expect(board.querySelector(".prompt-guide")?.textContent).toBe("かみよもきかす゛");
  expect(typed(host)).toBe("");
  expect(hint()).toBe("次のキー　か（T）");
  expect(sound.mock.calls.slice(-3)).toEqual([
    ["Period", "Period", "miss"], ["BracketLeft", "BracketLeft", "hit"], ["Period", "Period", "hit"],
  ]);
  kanaPress(board, "Escape");
  expect(host.querySelector(".ogura-menu")).not.toBeNull();
  click("今日の一首");
  const today = todayPoem();
  typeKana(kanaBoard(host), today.segments.map(p => p.reading).join(""));
  expectResult(host, today, "full", "手本使用");
});

function concealedKana(host: HTMLElement, accepted: string) {
  const board = kanaBoard(host);
  expect(host.querySelector(".ogura-result")).toBeNull();
  expect(document.activeElement).toBe(board);
  expect(board.hasAttribute("aria-describedby")).toBe(false);
  expectKanaLayout(board);
  expect(board.querySelector(".typing-line")?.textContent).toBe(accepted);
  expect(board.querySelector(".prompt-guide")?.textContent).toBe(accepted);
  expect(typed(host)).toBe(accepted);
  expect(host.querySelector([
    "input", ".prompt-cursor", ".next-prompt", ".kana-hint b", "[aria-current=step]", "[maxlength]",
    "[placeholder]", "[aria-valuemax]", "[role=progressbar]", "progress",
  ].join(","))).toBeNull();
  expect(host.innerHTML).not.toMatch(/次のキー|濁点|残り|Shift ＋/);
}

for (const mode of ["lower", "kimari"] as const) {
  test(modes[mode] + "のかな盤は濁点待ちやミスでも答えを伏せ、最後の正打だけで記録する", async () => {
    rememberKana();
    const { host, click, cleanup, send } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click(modes[mode]);
    act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    const board = kanaBoard(host);
    const write = vi.spyOn(Storage.prototype, "setItem");
    const sound = vi.spyOn(soundEngine, "press");
    const hidden = (accepted: string) => {
      concealedKana(host, accepted);
      expect(host.innerHTML).not.toMatch(/わが衣手|わがころ|つゆにぬれ|露にぬれ|゛/);
      if (mode === "kimari") expect(host.innerHTML).not.toMatch(/第1番|天智天皇|秋の田の|ogura-001/);
    };
    hidden("");
    typeKana(board, "わか");
    hidden("わか");
    kanaPress(board, "KeyB");
    click("縦書き");
    hidden("わか");
    expect(board.textContent).toContain("ミス");
    expect(write).not.toHaveBeenCalled();
    const reveal = mode === "kimari";
    if (reveal) {
      click("答えを見る");
      expect(kanaBoard(host)).toBe(board);
      expect(typed(host)).toBe("わか");
      expect(board.querySelector(".prompt-cursor")?.textContent).toBe("゛");
      expect(board.textContent).toContain("濁点");
    }
    kanaPress(board, "BracketLeft");
    typeKana(board, "ころもではつゆにぬれつ");
    expect(typed(host)).toBe("わか゛ころもて゛はつゆにぬれつ");
    expect(write).toHaveBeenCalledTimes(reveal ? 1 : 0);
    sound.mockClear();
    typeKana(board, "つつつ");
    expect(sound).toHaveBeenCalledExactlyOnceWith("KeyZ", "KeyZ", "clear");
    expectResult(host, ogura[0], mode, reveal ? "手本使用" : "自力で正解");
    click("横書き");
    expect(host.querySelector(".classic-paper")?.getAttribute("data-vertical")).toBe("false");
    expect(write).toHaveBeenCalledTimes(reveal ? 2 : 1);
    for (const [key, value] of write.mock.calls) {
      expect(key).toBe(progressKey);
      expect(value).not.toMatch(/わか|わが|ころも|KeyZ|typed|reading|input|kana/);
    }
    expect(entry(loadProgress().progress, ogura[0], mode)?.status).toBe(reveal ? "helped" : "solo");
    click("もう一度");
    hidden("");
    expect(send).not.toHaveBeenCalled();
  });
}

test("作者当てのかなで選んだ第17番の別読みを、手本と縦横切替で保つ", async () => {
  rememberKana();
  const { host, click, cleanup } = await openSeventeen("author");
  onTestFinished(cleanup);
  const board = kanaBoard(host);
  typeKana(board, "ありわ");
  click("縦書き");
  concealedKana(host, "ありわ");
  expect(host.innerHTML).not.toMatch(/在原業平|ありはら|ありわら|なりひら|あそん/);
  click("答えを見る");
  click("横書き");
  expect(document.activeElement).toBe(board);
  expect(typed(host)).toBe("ありわ");
  expect(board.querySelector(".prompt-guide")?.textContent).toBe("ありわらのなりひらあそん");
  typeKana(board, "らのなりひらあそ");
  expect(typed(host)).toBe("ありわらのなりひらあそ");
  typeKana(board, "ん");
  expectResult(host, ogura[16], "author", "手本使用");
  click("もう一度");
  concealedKana(host, "");
});

test("復元待ちの方式はかなの百首通しや次の歌を変えず、一覧に戻るとローマ字で続きから打てる", async () => {
  rememberKana();
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  click("第1番から始める");
  const board = kanaBoard(host);
  const sound = vi.spyOn(soundEngine, "press");
  typeKana(board, "あき");
  sessionStorage.setItem(methodKey, "roman");
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  expect(kanaBoard(host)).toBe(board);
  expect(typed(host)).toBe("あき");
  typeKana(board, ogura[0].segments.map(p => p.reading).join("").slice(2));
  expect(sound).toHaveBeenCalledWith("Digit0", "+Digit0", "hit");
  expect(loadProgress().progress.completed).toBe(1);
  expectResult(host, ogura[0], "hundred", "手本使用");
  click("次へ");
  expect(host.querySelector(".ogura-result")).toBeNull();
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
  typeKana(kanaBoard(host), "は");
  expect(typed(host)).toBe("は");
  click("練習を閉じる");
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("英字・ローマ字");
  click("第2番から始める");
  expect(document.activeElement).toBe(typingField(host));
  enterExample(host, start(ogura[1], "hundred"));
  click("練習を閉じる");
  click("かな入力（JIS）");
  click("第3番から始める");
  expect(document.activeElement).toBe(kanaBoard(host));
});

function edit(field: HTMLInputElement, value: string, inputType = "insertText", isComposing = false) {
  act(() => {
    field.value = value;
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: value, isComposing }));
  });
}

function compose(field: HTMLInputElement, type: "compositionstart" | "compositionend", data = "") {
  act(() => { field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data })); });
}

function preedit(field: HTMLInputElement, value: string, physical = false) {
  if (physical) act(() => { press(field, "Process", { code: "Key" + value.slice(-1).toUpperCase(), keyCode: 229 }); });
  edit(field, value, "insertCompositionText", true);
}

function keyUp(field: HTMLInputElement, key: string, code: string) {
  field.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key, code }));
}

test("未収録の公開版は朗読操作を出さず、五句を打って結果を記録できる", async () => {
  const key = "dakenbu:ogura:voice";
  localStorage.setItem(key, "女性D");
  onTestFinished(() => localStorage.removeItem(key));
  vi.spyOn(oguraAudio, "oguraRecordings").mockReturnValue(undefined);
  const { host, click, cleanup, send } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  expect(host.textContent).not.toMatch(/自動読み上げ|練習設定|読み上げの声/);
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(host.textContent).not.toMatch(/聴く|停止|音声ファイルを読み込み中/);
  expect(host.querySelector(".ogura-actions, .ogura-loading")).toBeNull();
  enterExample(host, start(ogura[0], "full"));
  expect(host.textContent).not.toMatch(/聴く|停止|音声ファイルを読み込み中/);
  expect(host.querySelector(".ogura-actions, .ogura-loading")).toBeNull();
  expectResult(host, ogura[0], "full", "手本使用", { recorded: false });
  expect(localStorage.getItem(key)).toBe("女性D");
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("helped");
  expect(send).not.toHaveBeenCalled();
});

// Leave every request pending. The guide advances immediately, retaining
// only the unplayed opening and the new phrase.
async function typingWithSlowAudio(method: Round["method"] = "roman") {
  if (method === "kana") rememberKana();
  vi.spyOn(oguraAudio, "oguraRecordings").mockReturnValue({
    koto: "koto", voices: ["男性A", "女性C", "女性D"],
    verse: (item, index, voice) => (voice === "女性C" ? "" : voice) + item.number + "/" + (index + 1),
  });
  vi.spyOn(soundEngine, "prepare").mockReturnValue(new Promise(() => {}));
  vi.spyOn(soundEngine, "press").mockImplementation(() => {});
  const { host, click, cleanup, send } = await mount("/practice/hyakunin-isshu", true);
  onTestFinished(cleanup);
  vi.stubGlobal("AudioContext", class { state = "running"; async close() {} });
  send.mockImplementation(() => new Promise(() => {}));
  click("一人練習　開く");
  click("自動読み上げ");
  function select(number: number) {
    for (let i = 10; i < number; i += 10) click("次の10首");
    act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[(number - 1) % 10].click());
  }
  const requests = () => send.mock.calls.map(([url, { signal }]) => [url, signal.aborted]);
  return { host, click, select, requests };
}

test("同じ作者当てのURLへ戻ると、開いた答えと入力、手動で読み込み中の和歌を消す", async () => {
  const { host, click, requests } = await typingWithSlowAudio();
  click("作者当て");
  const choose = () => act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  choose();
  click("練習を閉じる");
  choose();
  click("答えを見る");
  typeKeys(host, "te");
  click("聴く");
  expect(typed(host)).toBe("te");
  expect(host.textContent).toContain("音声ファイルを読み込み中です。");
  const clips = ["koto", "1/1", "1/2", "1/3", "1/4", "1/5"];
  expect(requests()).toEqual([["koto", true], ...clips.map(url => [url, false])]);
  await moveHistory(-2);
  expect(location.pathname).toBe(hub + "/1/author");
  expect(typed(host)).toBe("");
  expect(host.innerHTML).not.toMatch(/天智天皇|てんじてんのう|音声ファイルを読み込み中/);
  expect(requests()).toEqual(["koto", ...clips].map(url => [url, true]));
});

test("同じ一首通しのURLへの履歴移動とキャッシュ復帰は無音で、次の句と再挑戦は自動で読む", async () => {
  const { host, click, select, requests } = await typingWithSlowAudio();
  select(1);
  click("練習を閉じる");
  select(1);
  typeKeys(host, "ak");
  await moveHistory(-2);
  expect(location.pathname).toBe(hub + "/1");
  expect(typed(host)).toBe("");
  const previous = ["koto", "1/1", "koto", "1/1"].map(url => [url, true]);
  expect(requests()).toEqual(previous);
  typeKeys(host, "akinotano");
  expect(requests()).toEqual([...previous, ["1/2", false]]);
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  expect(typed(host)).toBe("");
  expect(requests()).toEqual([...previous, ["1/2", true]]);
  expect(host.textContent).not.toContain("音声ファイルを読み込み中です。");
  enterExample(host, start(ogura[0], "full"));
  click("もう一度");
  expect(requests().at(-1)).toEqual(["1/1", false]);
  expect(requests().filter(([url]) => url === "koto")).toHaveLength(2);
});

test("百首通しの履歴キャッシュ復帰は出題中のかな盤だけを保ち、結果から次の歌へ戻っても無音", async () => {
  const { host, click, requests } = await typingWithSlowAudio("kana");
  const restore = () => act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  click("百首通し");
  click("第1番から始める");
  const board = kanaBoard(host);
  typeKana(board, "あき");
  expect(requests()).toEqual([["koto", false], ["1/1", false]]);
  restore();
  expect(kanaBoard(host)).toBe(board);
  expect(typed(host)).toBe("あき");
  expect(host.textContent).not.toContain("音声ファイルを読み込み中です。");
  expect(requests()).toEqual([["koto", true], ["1/1", true]]);
  typeKana(board, ogura[0].segments.map(part => part.reading).join("").slice(2));
  click("一首を聴く");
  expect(requests().slice(-5)).toEqual([1, 2, 3, 4, 5].map(i => ["1/" + i, false]));
  const before = requests();
  restore();
  expect(typed(host)).toBe("");
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
  expect(requests()).toEqual(before.map(([url]) => [url, true]));
  click("聴く");
  expect(requests().filter(([, aborted]) => !aborted)).toEqual([["2/1", false]]);
  click("停止");
  expect(host.textContent).not.toContain("音声ファイルを読み込み中です。");
  typeKana(kanaBoard(host), ogura[1].segments.map(part => part.reading).join(""));
  click("次へ");
  expect(requests().at(-1)).toEqual(["3/1", false]);
  expect(requests().filter(([url]) => url === "koto")).toHaveLength(1);
});

test("古い再開ボタンから完走画面に移ったら、開始操作を次の履歴移動に持ち越さない", async () => {
  const { host, click, requests } = await typingWithSlowAudio();
  click("百首通し");
  const finished = ogura.reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress());
  localStorage.setItem(progressKey, JSON.stringify(finished));
  click("第1番から始める");
  expect(location.pathname).toBe(hub + "/all");
  expect(host.textContent).toContain("百首通しを完走しました");
  expect(requests()).toEqual([]);
  await moveHistory(-1);
  localStorage.removeItem(progressKey);
  await moveHistory(1);
  expect(host.querySelector("h3")?.textContent).toContain("第1番");
  expect(requests()).toEqual([]);
  click("聴く");
  expect(requests()).toEqual([["1/1", false]]);
  const read = failInitialReads(Infinity);
  enterExample(host, start(ogura[0], "hundred"));
  expect(host.textContent).toContain("進捗を読み込めませんでした");
  expect(host.textContent).not.toContain("音声ファイルを読み込み中です。");
  expect(requests().every(([, aborted]) => aborted)).toBe(true);
  read.mockRestore();
  click("進捗を再読み込み");
  expect(location.pathname).toBe(hub);
  expect(requests().some(([url]) => url === "koto")).toBe(false);
});

test("百首通しの初回読込ができなくても出題時に琴を鳴らし、完走が判明したら琴と声の待機を取り消す", async () => {
  const finished = ogura.reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress());
  const saved = JSON.stringify(finished);
  localStorage.setItem(progressKey, saved);
  const read = failInitialReads(Infinity);
  const { host, click, requests } = await typingWithSlowAudio();
  click("百首通し");
  click("第1番から始める");
  expect(host.textContent).toContain("現在、進捗を保存できません");
  expect(document.activeElement).toBe(typingField(host));
  expect(requests()).toEqual([["koto", false], ["1/1", false]]);
  read.mockRestore();
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain("百首通しを完走しました");
  expect(host.textContent).not.toContain("音声ファイルを読み込み中です。");
  expect(requests()).toEqual([["koto", true], ["1/1", true]]);
  expect(localStorage.getItem(progressKey)).toBe(saved);
});

test("百首通しの履歴復帰後に初めて進捗が読めても、補正した歌は次の句に進むまで読まない", async () => {
  finishElsewhere(0);
  const read = failInitialReads(Infinity);
  const { host, click, requests } = await typingWithSlowAudio();
  click("百首通し");
  click("第1番から始める");
  await moveHistory(-1);
  await moveHistory(1);
  expect(host.querySelector("h3")?.textContent).toContain("第1番");
  read.mockRestore();
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
  expect(requests()).toEqual([["koto", true], ["1/1", true]]);
  typeKeys(host, "harusugite");
  expect(requests().at(-1)).toEqual(["2/2", false]);
});

test("録音ありの結果では「練習を閉じる」の次に「一首を聴く」が並ぶ", async () => {
  const { host, select, requests } = await typingWithSlowAudio();
  select(1);
  expect(host.textContent).toContain("音声ファイルを読み込み中です。");
  enterExample(host, start(ogura[0], "full"));
  expect(requests()).toEqual([["koto", true], ["1/1", true]]);
  expect(host.textContent).not.toContain("読み込み中");
  expectResult(host, ogura[0], "full", "手本使用", { recorded: true });
});

test.each(["n", "nn", "n'", "xn"])("第56番の句末 %s で案内が移った時だけ朗読を切り替える", async spelling => {
  const { host, click, select, requests } = await typingWithSlowAudio();
  select(56);
  typeKeys(host, "arazara" + (spelling === "xn" ? "x" : ""));
  expect(requests()).toEqual([["koto", false], ["56/1", false]]);
  typeKeys(host, "n");
  expect(requests()).toEqual([["koto", false], ["56/1", true], ["56/2", false]]);
  typeKeys(host, spelling.startsWith("n") ? spelling.slice(1) : "");
  typeKeys(host, "!k");
  click("縦書き");
  const field = typingField(host);
  act(() => { field.blur(); window.dispatchEvent(new Event("storage")); });
  act(() => field.focus());
  expect(typed(host)).toBe("k");
  expect(requests()).toEqual([["koto", false], ["56/1", true], ["56/2", false]]);
  click("練習を閉じる");
  expect(requests()).toEqual([["koto", true], ["56/1", true], ["56/2", true]]);
});

test("IMEで句をまたいで二打を判定した時も現在の句だけを聴く", async () => {
  const { host, select, requests } = await typingWithSlowAudio();
  select(1);
  typeKeys(host, "akinotan");
  const field = typingField(host);
  compose(field, "compositionstart");
  preedit(field, "o");
  expect(requests()).toEqual([["koto", false], ["1/1", false]]);
  preedit(field, "ok");
  compose(field, "compositionend", "ok");
  edit(field, "ok");
  expect(typed(host)).toBe("k");
  expect(requests()).toEqual([["koto", false], ["1/1", true], ["1/2", false]]);
  typeKeys(host, "arionoionotoma");
  expect(requests()).toEqual([["koto", false], ["1/1", true], ["1/2", true], ["1/3", false]]);
});

test.each(["男性A", "女性C", "女性D"])("JISかなで保存済みの%sだけを五句・聴き直し・結果・再挑戦で使う", async voice => {
  const key = "dakenbu:ogura:voice";
  localStorage.setItem(key, voice);
  onTestFinished(() => localStorage.removeItem(key));
  const { host, click, select, requests } = await typingWithSlowAudio("kana");
  const item = ogura[16];
  const verses = item.segments.map((_, i) => (voice === "女性C" ? "" : voice) + "17/" + (i + 1));
  select(17);
  const board = kanaBoard(host);
  for (const [i, part] of item.segments.entries()) {
    expect(requests().at(-1)).toEqual([verses[i], false]);
    click("停止");
    click("聴く");
    expect(document.activeElement).toBe(board);
    typeKana(board, part.reading);
  }
  expectResult(host, item, "full", "手本使用", { recorded: true });
  const previous = ["koto", ...verses.flatMap(url => [url, url])].map(url => [url, true]);
  expect(requests()).toEqual(previous);
  click("一首を聴く");
  expect(requests()).toEqual([...previous, ...verses.map(url => [url, false])]);
  click("もう一度");
  expect(requests()).toEqual([...previous, ...verses.map(url => [url, true]), [verses[0], false]]);
  expect(document.activeElement).toBe(kanaBoard(host));
});

test("JISかなは句末の濁点や小書きを含む正打がそろってから朗読を切り替える", async () => {
  const { host, click, select, requests } = await typingWithSlowAudio("kana");
  select(17);
  const board = kanaBoard(host);
  typeKana(board, "ちはやぶるかみよもきかす");
  expect(requests()).toEqual([["koto", false], ["17/1", true], ["17/2", false]]);
  kanaPress(board, "Period");
  click("縦書き");
  expect(requests()).toHaveLength(3);
  kanaPress(board, "BracketLeft");
  expect(requests()).toEqual([["koto", false], ["17/1", true], ["17/2", true], ["17/3", false]]);
  click("練習を閉じる");
  click("一首通し");
  select(41);
  typeKana(kanaBoard(host), "こいすちょ");
  expect(requests().slice(-2)).toEqual([["koto", false], ["41/1", false]]);
  typeKana(kanaBoard(host), "う");
  expect(requests().slice(-3)).toEqual([["koto", false], ["41/1", true], ["41/2", false]]);
});

test("打鍵音は判定した実キーに一度だけ対応し、結果表示後も最後のキーを離せる", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const sound = vi.spyOn(soundEngine, "press");
  const release = vi.spyOn(soundEngine, "release");
  const cancel = vi.spyOn(soundEngine, "cancelPending");
  const field = typingField(host);
  act(() => { press(field, "k", { repeat: true }); });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  typeKeys(host, "k");
  hidden.mockRestore();
  act(() => { field.blur(); });
  typeKeys(host, "k");
  expect(typed(host)).toBe("");
  expect(sound).not.toHaveBeenCalled();

  act(() => {
    field.focus();
    press(field, "k", { code: "KeyV" });
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "k", code: "KeyV" }));
    press(field, "x");
  });
  expect(typed(host)).toBe("k");
  expect(sound.mock.calls).toEqual([["KeyV", "k", "hit"], ["KeyX", "x", "miss"]]);
  expect(release).toHaveBeenCalledExactlyOnceWith("KeyV");
  const keys = example(start(ogura[16], "lower"));
  typeKeys(host, keys.slice(1, -1));
  expect(typed(host)).toBe(keys.slice(0, -1));
  sound.mockClear();
  typeKeys(host, "aaa");
  expectResult(host, ogura[16], "lower", "自力で正解");
  expect(sound).toHaveBeenCalledExactlyOnceWith("KeyA", "a", "clear");
  expect(cancel).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA" }));
  expect(release.mock.calls).toEqual([["KeyV"], ["KeyA"]]);
});

test("IMEで未確定のaを消して打ち直すと、確定した一打だけをKeyQで鳴らして離せる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  const field = typingField(host);
  const sound = vi.spyOn(soundEngine, "press");
  const release = vi.spyOn(soundEngine, "release");
  const down = () => act(() => { press(field, "a", { code: "KeyQ", keyCode: 229 }); });
  down();
  compose(field, "compositionstart");
  preedit(field, "a");
  keyUp(field, "a", "KeyQ");
  edit(field, "", "deleteCompositionText", true);
  expect(sound).not.toHaveBeenCalled();
  down();
  preedit(field, "a");
  compose(field, "compositionend", "a");
  keyUp(field, "a", "KeyQ");
  expect(typed(host)).toBe("a");
  expect(sound.mock.calls).toEqual([["KeyQ", "a", "hit"]]);
  expect(release.mock.calls).toEqual([["KeyQ"], ["KeyQ"]]);
});

test("IMEでkからkaに伸びた後も、押下中の文字が分かるときだけ実キーで鳴らす", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  const sound = vi.spyOn(soundEngine, "press");
  const release = vi.spyOn(soundEngine, "release");
  compose(field, "compositionstart");
  for (const [key, code, value] of [
    ["k", "KeyV", "k"], ["a", "KeyQ", "ka"], ["r", "KeyW", "kar"], ["Process", "KeyQ", "kara"],
  ]) {
    act(() => { press(field, key, { code, isComposing: true }); });
    preedit(field, value);
    keyUp(field, key, code);
  }
  expect(typed(host)).toBe("kara");
  expect(sound.mock.calls).toEqual([
    ["KeyK", "k", "hit"], ["KeyQ", "a", "hit"], ["KeyW", "r", "hit"], ["KeyA", "a", "hit"],
  ]);
  expect(release.mock.calls).toEqual([["KeyV"], ["KeyQ"], ["KeyW"], ["KeyQ"]]);
});

test("keyupのcodeが空かUnidentifiedのときだけ入力文字から押下時と同じコードを補う", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  const sound = vi.spyOn(soundEngine, "press");
  const release = vi.spyOn(soundEngine, "release");
  const up = (key: string, code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { key, code }));
  for (const [key, code] of [["k", ""], ["A", "Unidentified"]]) {
    act(() => { press(field, key, { code }); });
    edit(field, key);
    up(key, code);
  }
  expect(sound.mock.calls).toEqual([["KeyK", "k", "hit"], ["KeyA", "a", "hit"]]);
  up("q", "KeyN");
  up("n", "KeyQ");
  up("", "");
  up("Unidentified", "Unidentified");
  up("Process", "");
  expect(release.mock.calls).toEqual([["KeyK"], ["KeyA"], ["KeyN"], ["KeyQ"]]);
});

test("打鍵音の保留はblurと離脱で取り消し、閉じた後や再訪時にリスナーを残さない", async ({ onTestFinished }) => {
  const { host, click, show, cleanup } = await mount();
  onTestFinished(cleanup);
  const sound = vi.spyOn(soundEngine, "press");
  const release = vi.spyOn(soundEngine, "release");
  const cancel = vi.spyOn(soundEngine, "cancelPending");
  const interrupt = () => {
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyK" }));
    window.dispatchEvent(new Event("blur"));
  };
  click("一人練習　開く");
  interrupt();
  expect(release).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  for (const leave of ["閉じる", "ページ移動"]) {
    click("今日の一首");
    const field = typingField(host);
    preedit(field, "k", true);
    preedit(field, "ka", true);
    expect(sound.mock.calls.map(([code]) => code)).toEqual(["KeyK", "KeyA"]);
    interrupt();
    expect(release).toHaveBeenCalledExactlyOnceWith("KeyK");
    expect(cancel).toHaveBeenCalledTimes(1);
    if (leave === "閉じる") click("練習を閉じる");
    else await show("/karuta");
    interrupt();
    expect(release).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(2);
    sound.mockClear();
    release.mockClear();
    cancel.mockClear();
  }
});

test.each(["音OFF", "ミス音なし"])("%sでも共通設定に任せてミスを表示し、打ち直しと保存ができる", async setting => {
  const { enabled, miss } = soundEngine.getSettings();
  const off = setting === "音OFF";
  const key = off ? "dakenbu_sound_enabled" : "dakenbu_sound_miss";
  const previous = localStorage.getItem(key);
  onTestFinished(() => {
    if (off) soundEngine.setEnabled(enabled);
    else void soundEngine.selectMissSound(miss);
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });
  if (off) soundEngine.setEnabled(false);
  else void soundEngine.selectMissSound("silent");
  const audio = vi.fn(class { constructor() { throw new Error("音声出力なし"); } });
  vi.stubGlobal("AudioContext", audio);
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const sound = vi.spyOn(soundEngine, "press");
  typeKeys(host, "x");
  expect(sound).toHaveBeenCalledExactlyOnceWith("KeyX", "x", "miss");
  expect(host.textContent).toContain("ミス！ もう一度");
  enterExample(host, start(ogura[16], "lower"));
  expect(host.textContent).toContain("自力で正解");
  expect(entry(loadProgress().progress, ogura[16], "lower")?.status).toBe("solo");
  if (off) expect(audio).not.toHaveBeenCalled();
  else expect(audio).toHaveBeenCalled();
});

for (const mode of ["lower", "kimari"] as const) {
  test(mode + " 第17番で正打と確定したかなだけを表示し、ミスがあっても自力で正解できる", async ({ onTestFinished }) => {
    const { host, send, click, cleanup } = await openSeventeen(mode);
    onTestFinished(cleanup);
    const write = vi.spyOn(Storage.prototype, "setItem");
    const field = typingField(host);
    const row = host.querySelector(".ogura-typing")!;
    const status = () => host.querySelector('[role="status"]')?.textContent;
    const keys = example(start(ogura[16], mode));
    function check(roman: string, kana: string) {
      expect(typingField(host)).toBe(field);
      expect(field.value).toBe("");
      expect(row.querySelector(".prompt-guide")?.textContent).toBe(roman);
      expect(row.querySelector(".ogura-reading")?.textContent).toBe(kana);
      expect(row.querySelectorAll(".prompt-guide > span")).toHaveLength(1);
      expect(host.querySelector(".prompt-cursor, .next-prompt, [maxlength], [placeholder], progress")).toBeNull();
      expect(host.innerHTML).not.toMatch(/から紅|くれない|水くくる|みずくくる|kure|mizuku|残り|次のキー/);
      if (mode === "kimari") expect(host.innerHTML).not.toMatch(/第17番|ogura-017|在原業平|ちはやぶる/);
      expect(write).not.toHaveBeenCalled();
    }
    check("", "");
    for (const [key, roman, kana] of [
      ["k", "k", ""], ["a", "ka", "か"], ["x", "ka", "か"], ["r", "kar", "か"], ["a", "kara", "から"],
    ]) {
      typeKeys(host, key);
      if (key === "x") click("縦書き");
      check(roman, kana);
      expect(status()?.includes("ミス")).toBe(key === "x");
    }
    typeKeys(host, keys.slice(4, -1));
    act(() => { press(field, "Enter"); });
    expect(typed(host)).toBe(keys.slice(0, -1));
    expect(write).not.toHaveBeenCalled();
    typeKeys(host, keys.slice(-1).repeat(3));
    expectResult(host, ogura[16], mode, "自力で正解");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toBe(progressKey);
    expect(write.mock.calls[0][1]).not.toMatch(/kara|くれない|typedRomaji|reading|input/);
    expect(entry(loadProgress().progress, ogura[16], mode)?.status).toBe("solo");
    click("もう一度");
    expect(typed(host)).toBe("");
    expect(confirmed(host)).toBe("");
    expect(host.querySelector(".prompt-cursor")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
}

for (const [name, kana] of [["arihara", "ありはら"], ["ariwara", "ありわら"]]) {
  test(name + " の入力途中で手本を開き、長押しを除外して連続する同じキーを打てる", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await openSeventeen("author");
    onTestFinished(cleanup);
    const field = typingField(host);
    const write = vi.spyOn(Storage.prototype, "setItem");
    typeKeys(host, name.slice(0, 4));
    expect(confirmed(host)).toBe("あり");
    expect(host.innerHTML).not.toMatch(/在原業平|ありはら|ありわら|なりひら|asonn/);
    expect(host.querySelector(".prompt-cursor")).toBeNull();
    click("答えを見る");
    expect(write).toHaveBeenCalledTimes(1);
    expect(typingField(host)).toBe(field);
    expect(host.querySelector(".ogura-reading")?.textContent).toBe(kana + "のなりひらあそん");
    expect(host.querySelector(".prompt-guide")?.textContent).toBe(name + "nonarihiraasonn");
    expect(host.querySelector(".prompt-cursor")?.textContent).toBe("a");
    typeKeys(host, "aranonarihira");
    act(() => { press(field, "a", { repeat: true }); });
    expect(typed(host)).toBe(name + "nonarihira");
    typeKeys(host, "ason");
    act(() => { press(field, "n", { repeat: true }); });
    expect(confirmed(host)).toBe(kana + "のなりひらあそ");
    expect(typed(host)).toBe(name + "nonarihiraason");
    expect(write).toHaveBeenCalledTimes(1);
    typeKeys(host, "n");
    expectResult(host, ogura[16], "author", "手本使用");
    expect(write).toHaveBeenCalledTimes(2);
    click("もう一度");
    expect(host.innerHTML).not.toMatch(/在原業平|ありはら|ありわら|なりひら|asonn/);
    expect(host.querySelector(".prompt-cursor")).toBeNull();
    expect(typed(host)).toBe("");
  });
}

test("別の要素を操作中は入力しない。方向の変更と開示では入力に戻り、Escで閉じる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  typeKeys(host, "k");
  compose(field, "compositionstart");
  edit(field, "a", "insertCompositionText", true);
  act(() => {
    press(field, "Tab");
    host.querySelector<HTMLButtonElement>(".classic-sheet .action-link")!.focus();
  });
  // A keyboard may deliver its final edit after blur has cleared the preedit.
  compose(field, "compositionend", "a");
  edit(field, "a");
  expect(typed(host)).toBe("k");
  for (const target of host.querySelectorAll<HTMLElement>(".classic-sheet button, .classic-sheet a")) {
    act(() => {
      target.focus();
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("storage"));
      for (const key of ["a", " ", "Enter", "Escape"]) expect(press(target, key).defaultPrevented).toBe(false);
    });
    expect(document.activeElement).toBe(target);
    expect(typed(host)).toBe("k");
  }
  click("縦書き");
  expect(document.activeElement).toBe(field);
  edit(field, "a");
  click("答えを見る");
  expect(document.activeElement).toBe(field);
  expect(typed(host)).toBe("ka");
  expect(host.querySelector(".prompt-cursor")?.textContent).toBe("r");
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { ctrlKey: true }, { shiftKey: true }]) {
    act(() => { press(field, "Escape", options); });
    expect(typingField(host)).toBe(field);
  }
  act(() => { press(field, "Escape"); });
  expect(typingField(host)).toBeNull();
  expect(host.querySelector(".ogura-menu")).not.toBeNull();
  expect(entry(loadProgress().progress, ogura[16], "lower")).toMatchObject({ status: "practicing", usedModel: true });
});

test("再挑戦の2クリック目が出典に重なっても入力を保ち、別の操作では本文の選択やリンクを妨げない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("author");
  onTestFinished(cleanup);
  const mouse = (target: Element, type: string, detail: number) => {
    const event = new MouseEvent(type, { detail, bubbles: true, cancelable: true });
    act(() => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  enterExample(host, start(ogura[16], "author"));
  const retry = Array.from(host.querySelectorAll(".classic-sheet button")).find(b => b.textContent === "もう一度")!;
  mouse(retry, "mousedown", 1);
  mouse(retry, "click", 1);
  const link = host.querySelector(".classic-sources a")!;
  expect(mouse(link, "mousedown", 2)).toBe(true);
  expect(mouse(link, "click", 2)).toBe(true);
  expect(document.activeElement).toBe(typingField(host));
  typeKeys(host, "a");
  expect(typed(host)).toBe("a");
  expect(host.innerHTML).not.toMatch(/在原業平|ありはら|ありわら|asonn/);
  for (const target of [host.querySelector(".classic-lines p")!, link]) {
    expect(mouse(target, "mousedown", 1)).toBe(false);
    expect(mouse(target, "mousedown", 2)).toBe(false);
    expect(mouse(target, "click", 2)).toBe(false);
  }
  const vertical = host.querySelectorAll(".classic-sheet [aria-pressed]")[1];
  mouse(vertical, "mousedown", 1);
  mouse(vertical, "click", 2);
  expect(vertical.getAttribute("aria-pressed")).toBe("true");
  expect(typed(host)).toBe("a");
});

function mockResizes() {
  const observed = new Set<Element>();
  let notify: (entries: { target: Element }[]) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe(target: Element) { observed.add(target); }
    disconnect() { observed.clear(); }
  });
  return (...targets: Element[]) => {
    if (!targets.every(target => observed.has(target))) return false;
    notify(targets.map(target => ({ target })));
    return true;
  };
}

test("暗記中は折り返しとミス通知で見切れた分だけ動かし、通常の正打では測り直さない", async ({ onTestFinished }) => {
  const resize = mockResizes();
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const resized = () => resize(host.querySelector(".ogura-typing")!);
  vi.stubGlobal("scrollY", 100);
  vi.stubGlobal("visualViewport", { pageTop: 112, height: 395 });
  let moved = 0;
  vi.stubGlobal("scrollBy", ({ top }: ScrollToOptions) => { moved += top!; });
  const input = typingField(host);
  let height = 83;
  const measure = vi.spyOn(input, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 300 - moved, 200, height));
  vi.spyOn(host.querySelector('[role="status"]')!, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 413 - moved, 200, 28));
  resized();
  for (const key of "kara") typeKeys(host, key);
  expect(measure).toHaveBeenCalledTimes(1);
  expect(moved).toBe(0);
  height = 109;
  resized();
  expect(moved).toBe(2);
  typeKeys(host, "1");
  expect(moved).toBe(34);
  act(() => { host.querySelector<HTMLButtonElement>(".classic-sheet .action-link")!.focus(); });
  height += 100;
  resized();
  expect(moved).toBe(34);
  expect(document.activeElement).not.toBe(input);
});

async function fontNotice(height = 395, keys = "ka", offset = 0) {
  const resize = mockResizes();
  const { host, click, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const status = host.querySelector<HTMLParagraphElement>('.ogura-typing p[role="status"]')!;
  vi.stubGlobal("visualViewport", { get pageTop() { return window.scrollY + offset; }, height: height - offset });
  const scroll = vi.fn();
  vi.stubGlobal("scrollBy", scroll);
  const field = vi.spyOn(typingField(host), "getBoundingClientRect");
  const text = vi.fn<() => DOMRect>();
  const range = Object.assign(document.createRange(), { getBoundingClientRect: text });
  vi.spyOn(document, "createRange").mockReturnValue(range);
  function layout([scrollY, top, textHeight]: readonly [number, number, number]) {
    vi.stubGlobal("scrollY", scrollY);
    field.mockReturnValue(new DOMRect(0, top - 125, 200, 100));
    text.mockReturnValue(new DOMRect(0, top, 160, textHeight));
  }
  typeKeys(host, keys);
  return { host, click, status, layout, scroll, field, text, resized: (...others: Element[]) => resize(status, ...others) };
}

test("第21番の下の句の実測値で、フォント読込前後ともかなよりローマ字末尾と折り返す通知を優先する", async () => {
  const { host, layout, scroll, field, resized } = await fontNotice(425, "ka", 107);
  function measure(y: number, romanBottom: number, textHeight: number, moved: number) {
    layout([y + moved, 457 - moved, textHeight]);
    field.mockReturnValue(new DOMRect(0, 100 - moved, 192, 340));
    for (const [selector, top] of [[".ogura-reading > span", 111], [".prompt-done", romanBottom - 40]] as const) {
      const lines = [new DOMRect(0, top - moved, 100, 40)];
      vi.spyOn(host.querySelector(selector)!, "getClientRects").mockReturnValue(Object.assign(lines, { item: (i: number) => lines[i] }));
    }
  }
  measure(1833, 425, 80, 0);
  typeKeys(host, "1");
  expect.soft(scroll).toHaveBeenCalledExactlyOnceWith({ top: 112, behavior: "instant" });
  scroll.mockClear();
  measure(1833, 425, 80, 112);
  window.dispatchEvent(new Event("scroll"));
  field.mockClear();
  typeKeys(host, "r");
  expect.soft(scroll).not.toHaveBeenCalled();
  expect.soft(field).not.toHaveBeenCalled();

  typeKeys(host, "1");
  scroll.mockClear();
  measure(1826, 435, 94, 112);
  resized();
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 14, behavior: "instant" });
});

for (const [height, y, romanTop, noticeTop] of [[220, 1469, 183, 249], [230, 1459, 193, 259]]) {
  test(`第21番の決まり字の実測値で、画面外の通知が2行から1行になるとローマ字末尾と一緒に見せる 高さ${height}px`, async () => {
    const { host, layout, scroll, resized } = await fontNotice(height, "ka", 100);
    const lines = [new DOMRect(0, romanTop, 100, 36)];
    vi.spyOn(host.querySelector(".prompt-done")!, "getClientRects")
      .mockReturnValue(Object.assign(lines, { item: (i: number) => lines[i] }));
    layout([y, noticeTop, 70]);
    typeKeys(host, "1");
    expect(scroll).not.toHaveBeenCalled();

    lines[0] = new DOMRect(0, romanTop + 3, 100, 41);
    layout([y - 6, noticeTop - 1, 40]);
    window.dispatchEvent(new Event("scroll"));
    resized();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 68, behavior: "instant" });
  });
}

test("暗記の1打目でミスしたときも通知が見える", async () => {
  const { host, layout, scroll } = await fontNotice(380, "");
  layout([1309, 409, 70]);
  typeKeys(host, "1");
  expect(typed(host)).toBe("");
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 99, behavior: "instant" });
});

test("第76番の折り返しで文字上端が5px動いても、フォント読込の自動スクロールを手動と扱わない", async () => {
  const { host, layout, scroll, resized } = await fontNotice(440);
  layout([2478, 359, 80]);
  typeKeys(host, "1");
  layout([2476, 354, 94]);
  window.dispatchEvent(new Event("scroll"));
  resized();
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 8, behavior: "instant" });
});

test("折り返す通知と親の高さが同時に変わっても手動スクロールを戻さず、通知が消えても測り直さない", async () => {
  const { host, status, layout, scroll, field, resized } = await fontNotice(440);
  layout([2478, 359, 80]);
  typeKeys(host, "1");
  layout([2448, 389, 80]);
  window.dispatchEvent(new Event("scroll"));
  expect(resized(status.parentElement!)).toBe(true);
  expect(scroll).not.toHaveBeenCalled();
  typeKeys(host, "r");
  field.mockClear();
  resized(status.parentElement!);
  expect(field).not.toHaveBeenCalled();
});

test("キーボード再表示でcompactが変わると共有入力の中央寄せの後に補正し、初回と正打では追加計測しない", async () => {
  vi.stubGlobal("innerHeight", 800);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  const field = vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 110, 192, 480));
  click("一人練習　開く");
  click("下の句当て");
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(field).toHaveBeenCalledTimes(1); // 共有入力の初回計測のみ
  field.mockClear();
  typeKeys(host, example(start(ogura[0], "lower"))[0]);
  expect(field).not.toHaveBeenCalled();

  const scroll = vi.fn();
  vi.stubGlobal("scrollBy", scroll);
  vi.stubGlobal("scrollY", 1671);
  const status = vi.spyOn(host.querySelector('[role="status"]')!, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 612, 192, 94));
  typeKeys(host, "1");
  const center = vi.fn(() => {
    vi.stubGlobal("scrollY", 1781);
    field.mockReturnValue(new DOMRect(0, 0, 192, 480));
    status.mockReturnValue(new DOMRect(0, 502, 192, 94));
  });
  Object.assign(typingField(host), { scrollIntoView: center });
  vi.stubGlobal("innerHeight", 425);
  act(() => { window.dispatchEvent(new Event("resize")); });
  expect(center).toHaveBeenCalledExactlyOnceWith({ block: "center", behavior: "instant" });
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 171, behavior: "instant" });
});

// [scrollY, 通知文字の上端, 文字の高さ]。入力欄と親の高さは変わらない。
for (const { height, before, after, extra } of [
  { height: 395, before: [244, 390.77, 16], after: [256, 374.77, 24], extra: 4 },
  { height: 410, before: [337, 393.17, 16], after: [333, 392.17, 24], extra: 7 },
  { height: 274, before: [775, 351.61, 20], after: [906, 252.61, 29], extra: 8 },
  { height: 274, before: [816, 347.34, 20.6], after: [906, 253.15, 28.96], extra: 9 },
  { height: 395, before: [299, 416.21, 17.08], after: [335, 377.18, 23.17], extra: 6 },
] as const) {
  test(`暗記中のフォント読込で自動スクロールがあっても通知の不足分 ${extra}px だけ補正する`, async () => {
    const { host, layout, scroll, resized } = await fontNotice(height);
    layout(before);
    typeKeys(host, "1");
    const first = Math.max(0, Math.ceil(before[1] + before[2] - height));
    expect(scroll.mock.calls).toEqual(first ? [[{ top: first, behavior: "instant" }]] : []);
    scroll.mockClear();
    layout(after);
    if (after[0] !== before[0] + first) window.dispatchEvent(new Event("scroll"));
    resized();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: extra, behavior: "instant" });
  });
}

test("フォント読込で手動スクロールを戻さず、別の要素に移したフォーカスも保つ", async () => {
  const { host, layout, scroll, field, resized } = await fontNotice();
  layout([256, 378.77, 16]);
  typeKeys(host, "1");
  layout([244, 386.77, 24]);
  window.dispatchEvent(new Event("scroll"));
  resized();
  expect(scroll).not.toHaveBeenCalled();
  const button = host.querySelector<HTMLButtonElement>(".classic-sheet .action-link")!;
  act(() => { button.focus(); });
  layout([256, 374.77, 24]);
  field.mockClear();
  resized();
  expect(field).not.toHaveBeenCalled();
  expect(scroll).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);
});

test("フォント読込後に直近の正打と通知が一緒に収まらなければ動かさない", async () => {
  const { host, layout, scroll, resized } = await fontNotice(125);
  const lines = [new DOMRect(0, 1, 100, 20)];
  vi.spyOn(host.querySelector(".prompt-done")!, "getClientRects")
    .mockReturnValue(Object.assign(lines, { item: (i: number) => lines[i] }));
  layout([256, 108, 16]);
  typeKeys(host, "1");
  layout([256, 104, 24]);
  resized();
  expect(scroll).not.toHaveBeenCalled();
});

test("通知が収まるときは動かず、通知のない間と離脱後は幅の変化で測らない", async () => {
  const { host, click, status, layout, scroll, field, text, resized } = await fontNotice();
  expect(status.style.width).toBe("fit-content");
  expect(status.style.lineHeight).toBe("normal");
  layout([256, 360, 16]);
  expect(resized()).toBe(true);
  expect(field).not.toHaveBeenCalled();
  typeKeys(host, "1");
  layout([256, 356, 24]);
  resized();
  expect(scroll).not.toHaveBeenCalled();
  field.mockClear();
  text.mockClear();
  typeKeys(host, "r");
  expect(status.textContent).toBe("");
  resized();
  expect(field).not.toHaveBeenCalled();
  expect(text).not.toHaveBeenCalled();
  typeKeys(host, "1");
  // 再び幅が変わっても、その間に手で動かした分を戻さない。
  layout([240, 372, 24]);
  window.dispatchEvent(new Event("scroll"));
  resized();
  expect(scroll).not.toHaveBeenCalled();
  click("練習を閉じる");
  field.mockClear();
  expect(resized()).toBe(false);
  expect(field).not.toHaveBeenCalled();
  expect(scroll).not.toHaveBeenCalled();
});

test("第76番の作者当てで通知の余白だけが収まらないときは直近のかなとミスの文字を両方見せる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  for (let i = 0; i < 7; i++) click("次の10首");
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[5].click());
  beforeLastKey(host, start(ogura[75], "author"));
  vi.stubGlobal("visualViewport", { pageTop: 90, height: 184 });
  const scroll = vi.fn();
  vi.stubGlobal("scrollBy", scroll);
  vi.spyOn(typingField(host), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 70, 200, 210));
  for (const [selector, y] of [[".ogura-reading > span", 146.375], [".prompt-done", 240]] as const) {
    const lines = [new DOMRect(0, y, 100, 24)];
    vi.spyOn(host.querySelector(selector)!, "getClientRects").mockReturnValue(Object.assign(lines, { item: (i: number) => lines[i] }));
  }
  vi.spyOn(host.querySelector('[role="status"]')!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 284, 200, 47));
  const range = Object.assign(document.createRange(), { getBoundingClientRect: () => new DOMRect(0, 290, 160, 35) });
  vi.spyOn(document, "createRange").mockReturnValue(range);
  typeKeys(host, "1");
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 51, behavior: "instant" });
  expect(range.toString()).toBe("ミス！ もう一度");
});

test("長い手本では未入力の末尾を追わず、ミス案内が入りきらないときもカーソルと直近の正解を優先する", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("full");
  onTestFinished(cleanup);
  typeKeys(host, "chi");
  vi.stubGlobal("visualViewport", { pageTop: 20, height: 254 });
  const scroll = vi.fn();
  vi.stubGlobal("scrollBy", scroll);
  const rect = (selector: string, y: number, height = 20) =>
    vi.spyOn(host.querySelector(selector)!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, y, 100, height));
  const phrase = rect('.classic-lines > p[aria-current="step"]', 50, 36);
  rect(".ogura-typing input", 90, 310);
  rect('[role="status"]', 405);
  const cursor = rect(".prompt-cursor", 220);
  const lines = [new DOMRect(0, 90, 100, 20), new DOMRect(0, 150, 100, 20)];
  vi.spyOn(host.querySelector(".prompt-done")!, "getClientRects").mockReturnValue(Object.assign(lines, { item: (i: number) => lines[i] }));
  typeKeys(host, "1");
  expect(phrase).toHaveBeenCalled();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("ミス");
  expect(scroll).not.toHaveBeenCalled();
  cursor.mockReturnValue(new DOMRect(0, 276, 100, 20));
  typeKeys(host, "h");
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 22, behavior: "instant" });
});

test("タップ入力の1文字は一度だけ反映。変換、長押し、貼り付け、ドロップで進まない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  for (const type of ["paste", "drop"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    act(() => { field.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
  }
  for (const type of ["insertFromPaste", "insertFromDrop", "insertReplacementText"]) edit(field, "k", type);
  edit(field, "kara");
  for (const options of [{ repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    act(() => { press(field, "k", options); });
  }
  expect(typed(host)).toBe("");
  act(() => { press(field, "Process", { code: "KeyK", keyCode: 229 }); });
  compose(field, "compositionstart");
  edit(field, "k", "insertCompositionText", true);
  act(() => { press(field, "Escape"); });
  expect(typingField(host)).toBe(field);
  edit(field, "か", "insertCompositionText", true);
  compose(field, "compositionend", "か");
  expect(typed(host)).toBe("");
  expect(host.textContent).toContain("半角英字");
  edit(field, "k");
  expect(typed(host)).toBe("k");
  expect(host.textContent).not.toContain("半角英字");
  compose(field, "compositionstart");
  edit(field, "a", "insertCompositionText", true);
  compose(field, "compositionend", "a");
  edit(field, "a");
  expect(typed(host)).toBe("ka");
  expect(confirmed(host)).toBe("か");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("");
  act(() => { expect(press(field, "r").defaultPrevented).toBe(true); });
  edit(field, "a");
  expect(typed(host)).toBe("kara");
  expect(field.value).toBe("");
});

test("変換開始の通知がないIMEでも仮の子音や変換中のEscで進行・離脱しない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  edit(field, "k", "insertCompositionText", true);
  expect(typed(host)).toBe("");
  act(() => { press(field, "Escape"); });
  expect(typingField(host)).toBe(field);
  edit(field, "か", "insertCompositionText", true);
  compose(field, "compositionend", "か");
  expect(typed(host)).toBe("");
  edit(field, "k", "insertCompositionText", true);
  edit(field, "ka", "insertCompositionText", true);
  expect([typed(host), confirmed(host)]).toEqual(["ka", "か"]);
  compose(field, "compositionend", "ka");
  expect(typed(host)).toBe("ka");
  expect(host.textContent).not.toContain("ミス");
});

for (const physical of [false, true]) {
  test("英字の伸びだけを逐次判定し、誤打を除いた位置から続ける code=" + physical, async ({ onTestFinished }) => {
    const { host, click, cleanup } = await openSeventeen("lower");
    onTestFinished(cleanup);
    const field = typingField(host);
    const status = () => host.querySelector('[role="status"]')?.textContent;
    compose(field, "compositionstart");
    for (const [value, roman, kana] of [
      ["k", "", ""], ["ka", "ka", "か"], ["kax", "ka", "か"], ["kaxr", "kar", "か"], ["kaxra", "kara", "から"],
    ]) {
      preedit(field, value, physical);
      expect([typed(host), confirmed(host)]).toEqual([roman, kana]);
      expect(status()?.includes("ミス")).toBe(value === "kax");
      if (value === "ka") click("縦書き");
    }
    click("答えを見る");
    expect(host.querySelector(".prompt-cursor")?.textContent).toBe("k");
    preedit(field, "kaxrak", physical);
    compose(field, "compositionend", "kaxrak");
    edit(field, "kaxrak");
    expect(typed(host)).toBe("karak");
    expect(status()).toBe("");
  });

  test("作者の先頭で同じ入力の正打や確定がミスを消さない code=" + physical, async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen("author");
    onTestFinished(cleanup);
    const field = typingField(host);
    const status = () => host.querySelector('[role="status"]')?.textContent;
    compose(field, "compositionstart");
    preedit(field, "k", physical);
    preedit(field, "ka", physical);
    expect.soft([typed(host), confirmed(host), status()]).toEqual(["a", "あ", "ミス！ もう一度"]);
    compose(field, "compositionend", "ka");
    expect([typed(host), confirmed(host), status()]).toEqual(["a", "あ", "ミス！ もう一度"]);
    edit(field, "r");
    expect([typed(host), confirmed(host), status()]).toEqual(["ar", "あ", ""]);
  });

  for (const mode of ["full", "lower", "kimari", "author", "hundred"] as const) {
    test(mode + " 変換中の最終打で一度だけ完了し、次の回に持ち越さない code=" + physical, async ({ onTestFinished }) => {
      const { host, click, cleanup, send } = await mount();
      onTestFinished(cleanup);
      const prepare = vi.spyOn(soundEngine, "prepare").mockReturnValue(new Promise<void>(() => {}));
      const sound = vi.spyOn(soundEngine, "press").mockImplementation(() => {});
      click("一人練習　開く");
      click(modes[mode]);
      expect(prepare).not.toHaveBeenCalled();
      if (mode === "hundred") click("第1番から始める");
      else {
        click("次の10首");
        act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[6].click());
      }
      const round = start(ogura[mode === "hundred" ? 0 : 16], mode);
      expect(prepare).toHaveBeenCalledTimes(1);
      const keys = example(round);
      const field = typingField(host);
      const write = vi.spyOn(Storage.prototype, "setItem");
      // Some keyboards omit compositionstart, including on the first key.
      for (let i = 1; i < keys.length; i++) preedit(field, keys.slice(0, i), physical);
      expectBeforeLastKey(host, round, keys);
      expect(write).not.toHaveBeenCalled();
      preedit(field, keys, physical);
      expectResult(host, round.item, mode, round.usedModel ? "手本使用" : "自力で正解");
      expect(write).toHaveBeenCalledTimes(1);
      compose(field, "compositionend", keys);
      edit(field, keys);
      click("縦書き");
      expect(host.querySelector(".classic-paper")?.getAttribute("data-vertical")).toBe("true");
      expect(write).toHaveBeenCalledTimes(1);
      expect(sound.mock.calls).toEqual([...keys].map((key, i) =>
        ["Key" + key.toUpperCase(), key, i === keys.length - 1 ? "clear" : "hit"]));
      click(mode === "hundred" ? "次へ" : "もう一度");
      expect(host.querySelector(".ogura-result")).toBeNull();
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(typingField(host)).not.toBe(field);
      edit(field, keys.slice(-1));
      expect(typed(host)).toBe("");
      expect(host.querySelector('[role="status"]')?.textContent).toBe("");
      expect(sound).toHaveBeenCalledTimes(keys.length);
      const first = mode === "hundred" ? example(start(ogura[1], mode))[0] : keys[0];
      typeKeys(host, first);
      expect(sound).toHaveBeenLastCalledWith("Key" + first.toUpperCase(), first, "hit");
      expect(sound).toHaveBeenCalledTimes(keys.length + 1);
      expect(send).not.toHaveBeenCalled();
    });
  }
}

for (const mode of ["lower", "kimari", "author"] as const) {
  test(mode + " 未判定の x を入力欄にも残さず、取消と確定を区別する", async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen(mode);
    onTestFinished(cleanup);
    const field = typingField(host);
    for (const end of ["", "x"]) {
      compose(field, "compositionstart");
      preedit(field, "x");
      expect(field.value).toBe("");
      expect(field.type).toBe("text");
      expect(field.readOnly).toBe(false);
      expect(field.closest("[aria-hidden=true]")).toBeNull();
      expect(field.getAttribute("aria-label")).toBe("ローマ字入力");
      expect(document.activeElement).toBe(field);
      expect(host.textContent).not.toContain("ミス");
      compose(field, "compositionend", end);
      expect([typed(host), confirmed(host), field.value]).toEqual(["", "", ""]);
      expect(host.textContent?.includes("ミス")).toBe(!!end);
    }
  });
}

test("同じ入力でミスの直後に打ち終えたら結果にも知らせ、記録には含めない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  const keys = example(start(ogura[16], "lower"));
  typeKeys(host, keys.slice(0, -1));
  const write = vi.spyOn(Storage.prototype, "setItem");
  const sound = vi.spyOn(soundEngine, "press");
  const cancel = vi.spyOn(soundEngine, "cancelPending");
  preedit(field, "k");
  expect(typed(host)).toBe(keys.slice(0, -1));
  expect(sound).not.toHaveBeenCalled();
  preedit(field, "ka");
  expect(sound.mock.calls).toEqual([["KeyK", "k", "miss"], ["KeyA", "a", "clear"]]);
  expect(cancel).not.toHaveBeenCalled();
  expectResult(host, ogura[16], "lower", "自力で正解", { missed: true });
  expect(host.textContent).not.toContain("ミス！ もう一度");
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][1]).not.toMatch(/miss|typedRomaji|からくれない/i);
  click("もう一度");
  expect(host.textContent).not.toContain("ミス");
});

test("かなの候補だった sh を確定してまとめて判定したときも s のミスを残す", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  const keys = example(start(ogura[16], "lower"));
  typeKeys(host, keys.slice(0, -2));
  preedit(field, "s");
  preedit(field, "sh");
  expect(typed(host)).toBe(keys.slice(0, -2));
  compose(field, "compositionend", "sh");
  edit(field, "sh");
  expect(typed(host)).toBe(keys.slice(0, -1));
  expect(host.textContent).toContain("ミス");
  edit(field, "a");
  expectResult(host, ogura[16], "lower", "自力で正解");
  expect(host.textContent).not.toContain("ミス");
});

test("最後の1文字だけが新しい変換で届くと確定まで保留する", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  const keys = example(start(ogura[16], "lower"));
  typeKeys(host, keys.slice(0, -1));
  const write = vi.spyOn(Storage.prototype, "setItem");
  compose(field, "compositionstart");
  preedit(field, keys.slice(-1));
  expect(typed(host)).toBe(keys.slice(0, -1));
  expect(write).not.toHaveBeenCalled();
  compose(field, "compositionend", keys.slice(-1));
  expectResult(host, ogura[16], "lower", "自力で正解");
  expect(write).toHaveBeenCalledTimes(1);
});

test("欄を空にすると毎回変換が始まり、終了通知なしで確定しても英字を重ねない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  for (const value of ["k", "ka", "kar", "kara"]) {
    compose(field, "compositionstart");
    preedit(field, value);
    expect(typed(host)).toBe(value === "k" ? "" : value);
    expect(field.value).toBe("");
  }
  edit(field, "kara");
  expect([typed(host), confirmed(host)]).toEqual(["kara", "から"]);
  expect(host.textContent).not.toContain("ミス");
  // No compositionend or final input on cancellation. A new key or tap is independent.
  compose(field, "compositionstart");
  preedit(field, "x");
  typeKeys(host, "k");
  expect(typed(host)).toBe("karak");
  compose(field, "compositionstart");
  preedit(field, "u");
  preedit(field, "ur");
  edit(field, "e");
  expect(typed(host)).toBe("karakure");
  expect(host.textContent).not.toContain("ミス");
});

for (const [mode, prefix, next] of [["lower", "ka", "r"], ["kimari", "ka", "r"], ["author", "ar", "i"]] as const) {
  test(mode + " 変換中に手本を開いても終了通知なしで次の1打を受け付ける", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await openSeventeen(mode);
    onTestFinished(cleanup);
    const field = typingField(host);
    compose(field, "compositionstart");
    preedit(field, prefix[0]);
    preedit(field, prefix);
    click("答えを見る");
    expect(typed(host)).toBe(prefix);
    edit(field, next);
    expect(typed(host)).toBe(prefix + next);
    expect(host.textContent).not.toContain("ミス");
  });
}

test("変換の先頭で手本を開いても次の開始通知で仮の子音を失わない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  compose(field, "compositionstart");
  preedit(field, "k");
  click("答えを見る");
  compose(field, "compositionstart");
  preedit(field, "ka");
  expect([typed(host), confirmed(host)]).toEqual(["ka", "か"]);
  expect(host.querySelector(".prompt-cursor")?.textContent).toBe("r");
});

test("英字の終了通知がなくても次の日本語変換を英字の続きとして判定しない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("author");
  onTestFinished(cleanup);
  const field = typingField(host);
  const prefix = "ariharanonarihiraaso";
  for (let i = 1; i <= prefix.length; i++) preedit(field, prefix.slice(0, i));
  expect(typed(host)).toBe(prefix);
  for (const value of ["n", "nn", "ん"]) {
    compose(field, "compositionstart");
    preedit(field, value);
  }
  edit(field, "ん");
  expect(typed(host)).toBe(prefix);
});

test("変換中も候補の一括挿入や長押しを判定しない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  for (const type of ["insertReplacementText", "insertFromPaste", "insertFromDrop"]) {
    compose(field, "compositionstart");
    edit(field, "k", type, true);
    compose(field, "compositionend", "k");
    expect(typed(host)).toBe("");
  }
  for (const values of [["kara"], ["k", "kara"]]) {
    compose(field, "compositionstart");
    for (const value of values) preedit(field, value, true);
    compose(field, "compositionend", "kara");
    edit(field, "kara", "insertReplacementText");
    expect(typed(host)).toBe("");
  }
  compose(field, "compositionstart");
  preedit(field, "k", true);
  act(() => { press(field, "Process", { code: "KeyK", keyCode: 229, repeat: true }); });
  preedit(field, "kk");
  expect(typed(host)).toBe("");
  expect(field.value).toBe("");
  preedit(field, "kka", true);
  compose(field, "compositionend", "kka");
  expect(typed(host)).toBe("ka");
  expect(host.textContent).not.toContain("ミス");
});

for (const physical of [false, true]) {
  test("変換開始の欠落や再発火でも k→か、ky→きょ は採点しない code=" + physical, async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen("lower");
    onTestFinished(cleanup);
    const field = typingField(host);
    for (const restart of [false, true]) {
      for (const [letters, kana] of [["k", "か"], ["ky", "きょ"]]) {
        for (let i = 1; i <= letters.length; i++) {
          if (restart) compose(field, "compositionstart");
          preedit(field, letters.slice(0, i), physical);
        }
        if (restart) compose(field, "compositionstart");
        preedit(field, kana);
        if (restart) edit(field, kana);
        else compose(field, "compositionend", kana);
        expect(typed(host)).toBe("");
        expect(host.textContent).toContain("半角英字");
      }
    }
  });
}

for (const left of ["n", "N"]) {
  test(`第3番の末尾で e→en→${left} と短縮して確定しても残った1字を再判定しない`, async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click(modes.full);
    act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[2].click());
    const field = typingField(host);
    const round = start(ogura[2], "full");
    const keys = example(round);
    typeKeys(host, keys.slice(0, -3));
    const write = vi.spyOn(Storage.prototype, "setItem");
    compose(field, "compositionstart");
    for (const value of ["e", "en", left]) preedit(field, value);
    compose(field, "compositionend", left);
    expectBeforeLastKey(host, round, keys);
    expect(write).not.toHaveBeenCalled();
    typeKeys(host, "n");
    expectResult(host, round.item, round.mode, "手本使用");
    expect(write).toHaveBeenCalledTimes(1);
  });
}

for (const [deletion, first, left] of [
  ["deleteContentBackward", "n", "n"],
  ["insertCompositionText", "n", "n"],
  ["insertCompositionText", "N", "n"],
  ["insertCompositionText", "N", "N"],
]) {
  for (const [end, input] of [
    ["n", ""], ["N", ""], ["", "n"], ["", "N"],
    ["n", "n"], ["N", "N"], ["n", "N"], ["N", "n"], ["", ""],
  ]) {
    const next = [end && `compositionend(${end})`, input && `insertText(${input})`].filter(Boolean).join("→") || left + "n";
    test(`作者末尾の ${first}→${first}x→${left} で残った1字を再判定しない ${deletion} → ${next}`, async ({ onTestFinished }) => {
      const { host, cleanup } = await openSeventeen("author");
      onTestFinished(cleanup);
      const field = typingField(host);
      const prefix = "ariharanonarihiraaso";
      typeKeys(host, prefix);
      const write = vi.spyOn(Storage.prototype, "setItem");
      compose(field, "compositionstart");
      preedit(field, first);
      preedit(field, first + "x");
      edit(field, left, deletion, true);
      if (end) compose(field, "compositionend", end);
      if (input) edit(field, input);
      expect(typed(host)).toBe(prefix + "n");
      expect(field.value).toBe("");
      expect(write).not.toHaveBeenCalled();
      if (!end && !input) preedit(field, left + "n");
      else typeKeys(host, "n");
      expectResult(host, ogura[16], "author", "自力で正解");
      expect(write).toHaveBeenCalledTimes(1);
    });
  }
}

test("下の句で kp を k に戻して a を足すと「か」に進みミスが消える", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  const field = typingField(host);
  for (const value of ["k", "kp", "k"]) preedit(field, value);
  expect(typed(host)).toBe("k");
  expect(host.textContent).toContain("ミス");
  preedit(field, "ka");
  expect([typed(host), confirmed(host)]).toEqual(["ka", "か"]);
  expect(host.textContent).not.toContain("ミス");
});

for (const [values, expected, miss] of [
  [["k", "ku", "k", "ku"], "ku", true],
  [["k", "ku", "k", "k", "ku"], "ku", true],
  [["k", "ku", "k", "", "k", "ku"], "kuku", false],
] as const) {
  test(`「くく」の直前で ${values.map(v => v || "空").join("→")} は ${expected} まで進む`, async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen("lower");
    onTestFinished(cleanup);
    const field = typingField(host);
    const prefix = "karakurenainimizu";
    typeKeys(host, prefix);
    for (const value of values) preedit(field, value);
    expect(typed(host)).toBe(prefix + expected);
    expect(host.querySelector('[role="status"]')?.textContent?.includes("ミス")).toBe(miss);
  });
}

for (const late of ["なし", "input", "compositionend"]) {
  test(`「くく」の直前で残り1字をBackspaceで消して打ち直せる 空の通知=${late}`, async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen("lower");
    onTestFinished(cleanup);
    const field = typingField(host);
    const prefix = "karakurenainimizu";
    typeKeys(host, prefix);
    for (const value of ["k", "ku", "k"]) {
      compose(field, "compositionstart");
      preedit(field, value);
    }
    act(() => {
      press(field, "Backspace");
      field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "deleteContentBackward" }));
      field.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Backspace", code: "Backspace" }));
    });
    if (late === "input") edit(field, "", "deleteContentBackward");
    if (late === "compositionend") compose(field, "compositionend");
    expect(typed(host)).toBe(prefix + "ku");
    expect(host.textContent).not.toContain("ミス");
    for (const value of ["k", "ku"]) {
      compose(field, "compositionstart");
      preedit(field, value);
    }
    expect(typed(host)).toBe(prefix + "kuku");
    expect(host.textContent).not.toContain("ミス");
  });
}

for (const [action, options] of [
  ["ku を k に戻す", undefined], ["変換中", { isComposing: true }], ["IME", { keyCode: 229 }],
  ["Shift", { shiftKey: true }], ["Ctrl", { ctrlKey: true }], ["Alt", { altKey: true }], ["Meta", { metaKey: true }],
] as const) {
  test(`「くく」の直前でBackspace後も k が残れば u だけを判定する ${action}`, async ({ onTestFinished }) => {
    const { host, cleanup } = await openSeventeen("lower");
    onTestFinished(cleanup);
    const field = typingField(host);
    const prefix = "karakurenainimizu";
    typeKeys(host, prefix);
    preedit(field, "k");
    preedit(field, "ku");
    if (options) preedit(field, "k");
    act(() => { press(field, "Backspace", options); });
    if (!options) edit(field, "k", "deleteContentBackward", true);
    preedit(field, "ku");
    expect(typed(host)).toBe(prefix + "ku");
    expect(host.textContent).toContain("ミス");
  });
}

test("作者の末尾で変換中の nn が「ん」に変わっても正解を記録しない", async ({ onTestFinished }) => {
  const { host, cleanup } = await openSeventeen("author");
  onTestFinished(cleanup);
  const field = typingField(host);
  const prefix = "ariharanonarihiraaso";
  typeKeys(host, prefix);
  const write = vi.spyOn(Storage.prototype, "setItem");
  for (const physical of [false, true]) {
    for (const start of ["once", "missing", "each"]) {
      if (start === "once") compose(field, "compositionstart");
      for (const value of ["n", "nn", "ん"]) {
        if (start === "each") compose(field, "compositionstart");
        preedit(field, value, physical && value !== "ん");
        expect(typed(host)).toBe(prefix);
      }
      if (start === "each") edit(field, "ん");
      else compose(field, "compositionend", "ん");
      expect(write).not.toHaveBeenCalled();
      expect(host.innerHTML).not.toContain("在原業平");
    }
  }
  edit(field, "n");
  edit(field, "n");
  expect(write).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("自力で正解");
});

test("長文の原稿が空でも百人一首を選べる。下の句の未開示、誤打、再挑戦と記録の分離", async ({ onTestFinished }) => {
  const { host, send, click, cleanup } = await mount();
  onTestFinished(cleanup);
  expect(host.textContent).not.toContain("ただいま原稿を準備しています。");
  const save = vi.spyOn(Storage.prototype, "setItem");
  const item = ogura[0];
  const keys = example(start(item, "lower"));
  function checkHidden() {
    for (const part of item.segments.slice(3)) {
      expect(host.innerHTML).not.toContain(part.text);
      expect(host.innerHTML).not.toContain(part.reading);
    }
    expect(host.innerHTML).not.toContain(keys);
    expect(host.innerHTML).not.toMatch(/maxlength|ローマ字例|残り|正解/);
  }
  click("一人練習　開く");
  click("下の句当て");
  expect(save).not.toHaveBeenCalled();
  const rows = () => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button");
  expect(rows()).toHaveLength(10);
  act(() => rows()[0].click());
  checkHidden();
  const field = typingField(host);
  expect(document.activeElement).toBe(field);
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).not.toContain("確定");
  typeKeys(host, "wag");
  for (const extra of [{}, { repeat: true }, { isComposing: true }]) {
    act(() => { press(field, "Enter", extra); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("");
  }
  typeKeys(host, "xyz");
  click("縦書き");
  expect(typingField(host)).toBe(field);
  expect([typed(host), confirmed(host), field.value]).toEqual(["wag", "わ", ""]);
  expect(host.textContent).toContain("ミス");
  checkHidden();
  click("答えを見る");
  click("横書き");
  expect(typingField(host)).toBe(field);
  expect(typed(host)).toBe("wag");
  expect(host.querySelector(".prompt-cursor")?.textContent).toBe(keys[3]);
  expect(host.querySelector(".prompt-guide")?.textContent).toBe(keys);
  typeKeys(host, keys.slice(3));
  expect(host.textContent).not.toContain("ミス");
  expect(host.textContent).toContain("手本使用");
  expect(host.textContent).not.toContain("自力");
  click("もう一度");
  expect(typed(host)).toBe("");
  expect(confirmed(host)).toBe("");
  checkHidden();
  click("練習を閉じる");
  expect(save.mock.calls.every(([key]) => key === progressKey)).toBe(true);
  expect(entry(loadProgress().progress, item, "lower")?.status).toBe("helped");
  click("次の10首");
  expect(rows()[0].textContent).toContain("第11番");
  const filter = (label: string, value: string) => act(() => {
    const input = Array.from(host.querySelectorAll(".ogura-filters label")).find(l => l.textContent === label)!.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  filter("作者名・読み", "ありわらのなりひら");
  expect(rows()).toHaveLength(1);
  click("作者当て");
  expect(rows()).toHaveLength(10);
  expect(host.innerHTML).not.toMatch(/作者名・読み|ありわら|清少納言|天智天皇/);
  filter("歌番号", "17");
  const hiddenAuthor = () => expect(host.innerHTML).not.toMatch(/在原業平|あり[はわ]ら|ari[hw]ara/);
  hiddenAuthor();
  act(() => rows()[0].click());
  typeKeys(host, "x");
  expect(host.textContent).toContain("ミス");
  hiddenAuthor();
  click("答えを見る");
  expect(host.textContent).toContain(ogura[16].authorReading);
  expect(entry(loadProgress().progress, ogura[16], "author")).toMatchObject({ status: "practicing", usedModel: true });
  click("練習を閉じる");
  click("決まり字");
  expect(host.innerHTML).not.toMatch(/作者名・読み|上の句・読み|天智天皇|秋の田の/);
  act(() => rows()[0].click());
  expect(host.innerHTML).not.toMatch(/第1番|ogura-001|天智天皇|秋の田の/);
  expect(host.querySelector(".classic-lines")?.textContent).toBe(kimariji(1));
  checkHidden();
  expect(send).not.toHaveBeenCalled();
});

test("全100首の五句・下二句・作者を判定し、決まり字は全首から求める", () => {
  expect(ogura).toHaveLength(100);
  for (const item of ogura) {
    for (const mode of ["full", "lower", "author", "kimari", "hundred"] as const) {
      const round = start(item, mode);
      const parts = mode === "lower" || mode === "kimari" ? item.segments.slice(3) : item.segments;
      const reading = mode === "author" ? item.authorReading : parts.map(part => part.reading).join("");
      const keys = new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;
      if (mode === "kimari") expect(promptFor(round).segments).toEqual([{ text: kimariji(item.number), reading: "" }]);
      const { engine } = createOguraTyping(round);
      expect(oguraGuide(engine.getDisplayState(), round.usedModel).remaining).toBe(round.usedModel ? keys : undefined);
      expect(engine.isCompleted()).toBe(false);
      for (const key of keys.slice(0, -1)) {
        const result = engine.inputKey(key);
        if (!result.accepted || result.wordCompleted) throw Error(item.id + " " + mode + " " + key);
      }
      expect(engine.inputKey("!").accepted).toBe(false);
      expect(engine.inputKey(keys.slice(-1))).toMatchObject({ accepted: true, wordCompleted: true });
      expect(engine.inputKey("a").accepted).toBe(false);
      expect(engine.getDisplayState()).toMatchObject({ typedRomaji: keys, reading, kanaIndex: reading.length });
    }
  }
});

test("第17番は肩書を含む両読みを受理する", () => {
  const round = start(ogura[16], "author");
  for (const name of ["arihara", "ariwara"]) {
    const { engine } = createOguraTyping(round);
    for (const key of name + "nonarihira") expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.isCompleted()).toBe(false);
    for (const key of "asonn") expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.isCompleted()).toBe(true);
  }
});

test("完走後に明示した新しい回だけを再開し、歌別の練習記録と苦手を残す", async ({ onTestFinished }) => {
  const shown = update(start(ogura[3], "author"), { type: "show" });
  let progress = record(emptyProgress(), shown);
  for (const item of ogura.slice(0, 99)) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  const first = await mount();
  try {
    first.click("一人練習　開く");
    first.click("百首通し");
    expect(first.host.textContent).not.toContain("再開できるのは新しい回だけ");
    first.click("第100番から始める");
    enterExample(first.host, start(ogura[99], "hundred"));
    expect(first.host.textContent).toContain("百首通しを完走しました");
    expect(first.host.textContent).toContain("新しい回を始める");
    expect(space()).toBe(false);
    expect(first.host.textContent).not.toContain("次へ");
    expect(loadProgress().progress.completed).toBe(100);
  } finally {
    first.cleanup();
  }
  const second = await mount();
  onTestFinished(second.cleanup);
  second.click("一人練習　開く");
  second.click("百首通し");
  expect(second.host.textContent).toContain("百首通しを完走しました");
  expect(second.host.textContent).toContain("再開できるのは新しい回だけです。歌ごとの記録と「苦手な歌」は残ります。");
  expect(loadProgress().progress.completed).toBe(100);
  second.click("新しい回を始める");
  expect(second.host.querySelector("h3")?.textContent).toContain("第1番");
  const fresh = loadProgress().progress;
  expect(fresh.completed).toBe(0);
  expect(fresh.lap).not.toBe(progress.lap);
  expect(entry(fresh, ogura[99], "hundred")?.status).toBe("helped");
  expect(selectPoems(fresh, "author", { weak: true })).toEqual([ogura[3]]);
  enterExample(second.host, start(ogura[0], "hundred"));
  second.click("練習を閉じる");
  expect(loadProgress().progress.completed).toBe(1);
  expect(second.host.textContent).not.toContain("新しい回を始める");
  second.click("第2番から始める");
  expect(second.host.querySelector("h3")?.textContent).toContain("第2番");
});

test("破損時は開始前に知らせ、画面内では続けられる", async ({ onTestFinished }) => {
  localStorage.setItem(progressKey, "broken");
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  click("下の句当て");
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  click("答えを見る");
  click("練習を閉じる");
  expect(host.querySelector(".ogura-menu li")?.textContent).toContain("練習中");
  act(() => host.querySelector<HTMLInputElement>('.ogura-filters input[type="checkbox"]')!.click());
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
  expect(localStorage.getItem(progressKey)).toBe("broken");
});

function finishElsewhere(index: number) {
  saveCurrent(loadProgress(), { ...start(ogura[index], "hundred"), status: "done" });
}

test("別タブで第1番を完了後、開いたままの一覧から通知前に開始しても第2番になる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  finishElsewhere(0);
  click("第1番から始める");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
  expect(entry(loadProgress().progress, ogura[1], "hundred")?.status).toBe("practicing");

  const field = typingField(host);
  typeKeys(host, "har");
  finishElsewhere(1);
  act(() => {
    for (const name of ["storage", "focus", "pageshow"]) window.dispatchEvent(new Event(name));
  });
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
  expect(typingField(host)).toBe(field);
  expect(typed(host)).toBe("har");
  click("練習を閉じる");
  expect(host.textContent).toContain("第3番から始める");
});

for (const event of ["storage", "focus", "pageshow", "再展開"]) {
  test(event + "で別タブで答えを見た歌が未挑戦から消える", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    if (event === "再展開") click("一人練習　閉じる");
    const shown = update(start(ogura[0], "author"), { type: "show" });
    localStorage.setItem(progressKey, JSON.stringify(record(emptyProgress(), shown)));
    if (event === "再展開") click("一人練習　開く");
    else act(() => { window.dispatchEvent(new Event(event)); });
    click("作者当て");
    const status = host.querySelector<HTMLSelectElement>(".ogura-filters select")!;
    act(() => {
      status.value = "fresh";
      status.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector(".ogura-menu li")?.textContent).toContain("第2番");
  });
}

async function finishHundredInOtherTab() {
  let progress = emptyProgress();
  for (const item of ogura.slice(0, 98)) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  const view = await mount();
  onTestFinished(view.cleanup);
  view.click("一人練習　開く");
  view.click("百首通し");
  view.click("第99番から始める");
  enterExample(view.host, start(ogura[98], "hundred"));
  finishElsewhere(99);
  expect(loadProgress().progress.completed).toBe(100);
  return view;
}

test.each(["反映前", "反映後"])("別タブの完走%sに本文でSpaceを押しても第99番の結果と完走記録を保つ", async timing => {
  const { host } = await finishHundredInOtherTab();
  if (timing === "反映後") act(() => { window.dispatchEvent(new Event("focus")); });
  const result = host.querySelector(".ogura-result")!;
  expect(result.textContent).toContain(timing === "反映後" ? "100 / 100首 完了" : "99 / 100首 完了");
  expect(document.activeElement).toBe(document.body);
  const saved = localStorage.getItem(progressKey);
  const text = result.textContent;
  space();
  expect(host.querySelector(".ogura-result")).toBe(result);
  expect(result.textContent).toBe(text);
  expect(localStorage.getItem(progressKey)).toBe(saved);
});

test("別タブの完走後も次へにフォーカスしたSpaceで一度だけ完走画面へ進む", async () => {
  const { host } = await finishHundredInOtherTab();
  act(() => { window.dispatchEvent(new Event("focus")); });
  const next = Array.from(host.querySelectorAll<HTMLButtonElement>(".ogura-result button"))
    .find(button => button.textContent === "次へ")!;
  next.focus();
  const clicked = vi.fn();
  next.addEventListener("click", clicked);
  const saved = localStorage.getItem(progressKey);
  expect(space({ repeat: true })).toBe(true);
  expect(clicked).not.toHaveBeenCalled();
  expect(next.isConnected).toBe(true);
  expect(space()).toBe(true);
  space({ repeat: true });
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("新しい回を始める");
  expect(localStorage.getItem(progressKey)).toBe(saved);
});

test("完了画面の次へでは別タブの完走をリセットしない", async () => {
  const { host, click } = await finishHundredInOtherTab();
  act(() => { window.dispatchEvent(new Event("focus")); });
  click("次へ");
  expect(host.textContent).toContain("新しい回を始める");
  expect(loadProgress().progress.completed).toBe(100);
});

async function openAuthor() {
  const view = await mount();
  view.click("一人練習　開く");
  view.click("作者当て");
  act(() => view.host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  return view;
}

function revealElsewhere(index: number) {
  saveCurrent(loadProgress(), update(start(ogura[index], "author"), { type: "show" }));
}

for (const filter of ["苦手", "練習中"]) {
  test(filter + "の最後の歌を別タブで自力正解後、通知前に選んでも出題しない", async ({ onTestFinished }) => {
    revealElsewhere(0);
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("作者当て");
    act(() => {
      if (filter === "苦手") host.querySelector<HTMLInputElement>('.ogura-filters input[type="checkbox"]')!.click();
      else {
        const status = host.querySelector<HTMLSelectElement>(".ogura-filters select")!;
        status.value = "practicing";
        status.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    const row = host.querySelector<HTMLButtonElement>(".ogura-menu li button")!;
    expect(row.textContent).toContain("第1番");
    const saved = saveCurrent(loadProgress(), { ...start(ogura[0], "author"), status: "done" }).previous;
    const write = vi.spyOn(Storage.prototype, "setItem");
    act(() => row.click());
    expect(host.querySelector(".classic-sheet")).toBeNull();
    expect(host.textContent).toContain("条件に合う歌はありません。");
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem(progressKey)).toBe(saved);
    click("今日の一首");
    expect(host.querySelector(".classic-sheet h3")?.textContent).toContain(`第${todayPoem().number}番`);
  });
}

test("未挑戦の歌は開始記録で練習中に変わっても出題する", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  const status = host.querySelector<HTMLSelectElement>(".ogura-filters select")!;
  act(() => {
    status.value = "fresh";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  });
  revealElsewhere(1);
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("practicing");
});

test("作者当て中に別タブが通しを進めたら開示後は第2番から再開する", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  finishElsewhere(0);
  click("答えを見る");
  click("練習を閉じる");
  click("百首通し");
  expect(host.textContent).toContain("第2番から始める");
  click("第2番から始める");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
});

test("作者当て中に別タブで開示した第2番も未挑戦から外れる", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  revealElsewhere(1);
  click("答えを見る");
  click("練習を閉じる");
  const status = host.querySelector<HTMLSelectElement>(".ogura-filters select")!;
  act(() => {
    status.value = "fresh";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector(".ogura-menu li")?.textContent).toContain("第3番");
  expect(selectPoems(loadProgress().progress, "author", { weak: true })).toEqual(ogura.slice(0, 2));
});

test("作者当て中に別タブと同じ答えを開示しても次の第2番の正解が再読込後に残る", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  revealElsewhere(0);
  click("答えを見る");
  click("練習を閉じる");
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
  enterExample(host, start(ogura[1], "author"));
  expect(host.textContent).toContain("自力で正解");
  expect(entry(loadProgress().progress, ogura[1], "author")?.status).toBe("solo");
});

for (const completed of [5, 100]) {
  test("通し第1番の入力中に別タブが" + completed + "首完了したら次へで最新位置を使う", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("百首通し");
    click("第1番から始める");
    for (let i = 0; i < completed; i++) finishElsewhere(i);
    enterExample(host, start(ogura[0], "hundred"));
    expect(loadProgress().progress.completed).toBe(completed);
    expect(host.querySelector(".classic-sheet")?.textContent).toContain(`${completed} / 100首 完了`);
    click("次へ");
    if (completed === 100) expect(host.textContent).toContain("新しい回を始める");
    else expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第6番");
  });
}

for (const restored of ["最終打前", "最終打後"]) {
  test("別タブが第1番を保存した翌日、通し未開始の記録を確認済みのタブで読込が復旧する " + restored, async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date("2026-12-30T14:59:59Z"));
    revealElsewhere(1);
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("百首通し");
    let blocked = true;
    const get = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, key: string) {
      if (blocked && key === progressKey) throw Error("unavailable");
      return get.call(this, key);
    });
    act(() => { window.dispatchEvent(new Event("focus")); });
    click("第1番から始める");
    const alert = () => host.querySelector('[role="alert"]')?.textContent;
    expect(alert()).toContain("保存できません");
    expect(alert()).not.toMatch(/続けられます|再読み込み/);
    blocked = false;
    finishElsewhere(0);
    const other = loadProgress();
    expect(entry(other.progress, ogura[0], "hundred")?.day).toBe("2026-12-30");
    const write = vi.spyOn(Storage.prototype, "setItem");
    blocked = true;
    const notify = () => act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, newValue: other.previous }));
    });
    notify();
    vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
    const finish = beforeLastKey(host, start(ogura[0], "hundred"));
    blocked = restored === "最終打後";
    finish();
    if (blocked) {
      expect(alert()).toContain("進捗を読み込めませんでした。そのため、今回の回答は記録していません。");
      expect(host.textContent).toContain("進捗を読み込めたら、一覧から再開できます。");
      expect(host.textContent).not.toMatch(/縦書き|続けられます|手本使用|次へ|練習を閉じる/);
      click("進捗を再読み込み");
      expect(alert()).toContain("まだ進捗を読み込めません");
      click("進捗を再読み込み");
      blocked = false;
      notify();
      act(() => {
        for (const name of ["focus", "pageshow"]) window.dispatchEvent(new Event(name));
      });
      const reload = host.querySelector<HTMLButtonElement>(".classics button")!;
      act(() => {
        reload.dispatchEvent(new MouseEvent("click", { detail: 2, bubbles: true }));
        const repeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
        reload.dispatchEvent(repeat);
        expect(repeat.defaultPrevented).toBe(true);
      });
      expect(host.querySelector(".ogura-menu")).toBeNull();
      expect(alert()).toContain("そのため、今回の回答は記録していません。");
      click("進捗を再読み込み");
      expect(alert()).toBeUndefined();
      expect(location.pathname).toBe(hub);
      expect(write).not.toHaveBeenCalled();
      expect(localStorage.getItem(progressKey)).toBe(other.previous);
      expect(host.textContent).toContain("第2番から始める");
      click("第2番から始める");
    } else {
      expect(host.textContent).toContain("手本使用");
      expect(loadProgress().progress).toMatchObject({ completed: 1, lap: other.progress.lap });
      click("次へ");
    }
    expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
    expect(entry(loadProgress().progress, ogura[0], "hundred")?.day).toBe(restored === "最終打後" ? "2026-12-30" : "2026-12-31");
  });
}

for (const mode of ["full", "lower", "author", "kimari", "hundred"] as const) {
  test.each(["roman", "kana"] as const)(modes[mode] + "（%s）で最終打時に初めて読めなくなったら、答えを出さずに止まり、同じ記録を読み直せる", async method => {
    if (method === "kana") rememberKana();
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click(modes[mode]);
    if (mode === "hundred") click("第1番から始める");
    else act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    const item = ogura[0];
    const original = localStorage.getItem(progressKey);
    const finish = beforeLastKey(host, start(item, mode, method));
    const input = typed(host)!;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    finish();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("そのため、今回の回答は記録していません。");
    expect(host.querySelector(".ogura-typing, .classic-paper, .ogura-menu, .classic-sources")).toBeNull();
    expect(host.textContent).not.toMatch(/自力で正解|手本使用|次へ|もう一度|答えを見る/);
    for (const value of [item.author, item.authorReading, input, item.id, ...item.segments.flatMap(p => [p.text, p.reading])]) {
      expect(host.innerHTML).not.toContain(value);
    }
    act(() => { window.dispatchEvent(new Event("focus")); });
    read.mockRestore();
    click("進捗を再読み込み");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('.ogura-menu [aria-pressed="true"]')?.textContent).toBe(modes[mode]);
    expect(host.textContent).toContain(mode === "hundred" ? "第1番から始める" : "練習中");
    expect(localStorage.getItem(progressKey)).toBe(original);
  });
}

test("手動の再読み込みで未保存の手本使用だけを残し、停止した回答は保存しない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  const first = start(ogura[0], "author");
  const original = localStorage.getItem(progressKey);
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
  click("答えを見る");
  enterExample(host, first);
  read.mockRestore();
  click("進捗を再読み込み");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("未保存の記録があります");
  expect(localStorage.getItem(progressKey)).toBe(original);
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(entry(loadProgress().progress, first.item, first.mode)).toMatchObject({ status: "practicing", usedModel: true });
});

test("作者当てで保存直前の照合だけが読めないときも、停止した回答を次の開始で保存しない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  const first = start(ogura[0], "author");
  const finish = beforeLastKey(host, first);
  const original = localStorage.getItem(progressKey);
  const read = vi.spyOn(Storage.prototype, "getItem").mockReturnValueOnce(original)
    .mockImplementationOnce(() => { throw Error("unavailable"); });
  finish();
  read.mockRestore();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("そのため、今回の回答は記録していません。");
  expect(host.innerHTML).not.toContain(ogura[0].author);
  click("進捗を再読み込み");
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
  expect(entry(loadProgress().progress, first.item, first.mode)).toMatchObject({ status: "practicing", usedModel: false });
});

for (const failure of ["破損", "書込失敗"]) {
  test.each(["roman", "kana"])("作者当て中（%s）の" + failure + "でも保存値を変えず画面内で続行できる", async method => {
    if (method === "kana") rememberKana();
    const { host, click, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    if (failure === "破損") localStorage.setItem(progressKey, "{");
    else vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
    const raw = localStorage.getItem(progressKey);
    click("答えを見る");
    if (method === "kana") typeKana(kanaBoard(host), ogura[0].authorReading);
    else enterExample(host, start(ogura[0], "author"));
    expectResult(host, ogura[0], "author", "手本使用");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
    click("練習を閉じる");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
    expect(host.querySelector(".ogura-menu li")?.textContent).toContain("手本使用で完走");
    expect(localStorage.getItem(progressKey)).toBe(raw);
  });
}

test("一覧を開いた後で保存値が壊れたら、書き込む前に知らせて今の進捗を残す", async ({ onTestFinished }) => {
  finishElsewhere(0);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  expect(host.textContent).toContain("第2番から始める");
  localStorage.setItem(progressKey, "{");
  act(() => { window.dispatchEvent(new Event("storage")); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  click("第2番から始める");
  enterExample(host, start(ogura[1], "hundred"));
  click("次へ");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第3番");
  expect(localStorage.getItem(progressKey)).toBe("{");
});

test("百首通しの正解画面を閉じる直前に別タブで進んだ分も一覧に反映する", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  click("第1番から始める");
  enterExample(host, start(ogura[0], "hundred"));
  expect(loadProgress().progress.completed).toBe(1);
  finishElsewhere(1);
  click("練習を閉じる");
  expect(host.textContent).toContain("第3番から始める");
});

test("重複した項目がある進捗を上書きせず、最初に警告する", async ({ onTestFinished }) => {
  const progress = record(emptyProgress(), { ...start(ogura[0], "lower"), status: "done" });
  const raw = JSON.stringify(progress).replace('"edition":', '"entries":{},"edition":');
  localStorage.setItem(progressKey, raw);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  click("百首通し");
  click("第1番から始める");
  enterExample(host, start(ogura[0], "hundred"));
  click("練習を閉じる");
  expect(host.textContent).toContain("第2番から始める");
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("初周で第1番の完了前に第2番を記録した値を上書きしない", async ({ onTestFinished }) => {
  const first = record(emptyProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const broken = record(first, start(ogura[1], "hundred"));
  delete broken.entries["hundred:ogura-001:1"];
  const raw = JSON.stringify({ ...broken, completed: 0 });
  localStorage.setItem(progressKey, raw);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  click("第1番から始める");
  enterExample(host, start(ogura[0], "hundred"));
  click("練習を閉じる");
  expect(host.textContent).toContain("第2番から始める");
  expect(localStorage.getItem(progressKey)).toBe(raw);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
});

test("別タブの開示通知が届く前に未挑戦で絞り込んでも最新の候補を使う", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  const reveal = revealElsewhere;
  const status = host.querySelector<HTMLSelectElement>(".ogura-filters select")!;
  reveal(0);
  act(() => {
    status.value = "fresh";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const first = () => host.querySelector(".ogura-menu li")?.textContent;
  expect(first()).toContain("第2番");
  reveal(1);
  click("次の10首");
  expect(first()).toContain("第13番");
  reveal(2);
  click("前の10首");
  expect(first()).toContain("第4番");
  finishElsewhere(0);
  click("百首通し");
  expect(host.textContent).toContain("第2番から始める");
});

test("初回読込失敗から復旧し通知前に再開しても別タブの続きから出題する", async ({ onTestFinished }) => {
  const get = Storage.prototype.getItem;
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, key: string) {
    if (key === progressKey) throw Error("unavailable");
    return get.call(this, key);
  });
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  read.mockRestore();
  finishElsewhere(0);
  click("第1番から始める");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
  expect(entry(loadProgress().progress, ogura[0], "hundred")?.status).toBe("helped");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("通し再開で1回だけ読込に失敗しても、別タブが完了した歌を出題しない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  finishElsewhere(0);
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  click("第1番から始める");
  read.mockRestore();
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
  const latest = loadProgress().progress;
  expect(entry(latest, ogura[0], "hundred")?.status).toBe("helped");
  expect(entry(latest, ogura[1], "hundred")?.status).toBe("practicing");
});

test("初回に読込不能でも歌を始める前に共有を知らせ、復旧時は保存する", async ({ onTestFinished }) => {
  const get = Storage.prototype.getItem;
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, key: string) {
    if (key === progressKey) throw Error("unavailable");
    return get.call(this, key);
  });
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  expect(host.textContent).toContain("同じブラウザを使う人と共有");
  read.mockRestore();
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("practicing");
  click("練習を閉じる");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("同じブラウザを使う人と共有");
});

test("初版初周に100首の完走記録があるのに10首完了に戻った破損値を上書きしない", async ({ onTestFinished }) => {
  let progress = emptyProgress();
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  const raw = JSON.stringify({ ...progress, completed: 10 });
  localStorage.setItem(progressKey, raw);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  click("練習を閉じる");
  expect(host.querySelector(".ogura-menu li")?.textContent).toContain("練習中");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("入力中に別の回へ移ったら、進捗だけを更新して前の回の正解は数えない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  click("第1番から始める");
  const finish = beforeLastKey(host, start(ogura[0], "hundred"));
  let progress = emptyProgress();
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  act(() => { window.dispatchEvent(new Event("storage")); });
  expect(host.querySelector(".classic-sheet")?.textContent).toContain("100 / 100首 完了");
  const next = JSON.stringify({ ...progress, completed: 0, lap: 2 });
  localStorage.setItem(progressKey, next);
  act(() => { window.dispatchEvent(new Event("storage")); });
  finish();
  expect(host.textContent).toContain("手本使用");
  expect(host.querySelector(".classic-sheet")?.textContent).toContain("0 / 100首 完了");
  expect(localStorage.getItem(progressKey)).toBe(next);
  click("次へ");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
});

test("完走の通知前に再開を二度押ししても新しい回にしない", async ({ onTestFinished }) => {
  let progress = emptyProgress();
  for (const item of ogura.slice(0, 99)) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  finishElsewhere(99);
  const activate = (detail: number) => act(() => {
    host.querySelector(".classics .btn-keycap:not(dialog *)")!
      .dispatchEvent(new MouseEvent("click", { detail, bubbles: true }));
  });
  activate(1);
  activate(2);
  expect(loadProgress().progress.completed).toBe(100);
  expect(host.textContent).toContain("新しい回を始める");
  activate(1);
  expect(loadProgress().progress).toMatchObject({ completed: 0, lap: expect.any(String) });
});

for (const key of [progressKey, null]) {
  test((key ? "進捗削除" : "全消去") + "の通知後は同じ従来形式で再開しても以前の回答を数えない", async ({ onTestFinished }) => {
    const first = start(ogura[0], "hundred");
    const raw = JSON.stringify(record(emptyProgress(), first));
    localStorage.setItem(progressKey, raw);
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("百首通し");
    click("第1番から始める");
    const finish = beforeLastKey(host, first);
    localStorage.removeItem(progressKey);
    localStorage.setItem(progressKey, raw);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage })); });
    finish();
    expect(localStorage.getItem(progressKey)).toBe(raw);
    click("次へ");
    expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
    enterExample(host, first);
    expect(loadProgress().progress.completed).toBe(1);
  });
}

for (const mode of ["hundred", "author"] as const) {
  test("削除の通知が新規開始より遅くてもその歌の正解を保存する " + mode, async ({ onTestFinished }) => {
    const prior = JSON.stringify(record(emptyProgress(), start(ogura[1], "author")));
    localStorage.setItem(progressKey, prior);
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    localStorage.removeItem(progressKey);
    click(mode === "hundred" ? "百首通し" : "作者当て");
    if (mode === "hundred") click("第1番から始める");
    else act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue: prior })); });
    enterExample(host, start(ogura[0], mode));
    const saved = loadProgress().progress;
    expect(entry(saved, ogura[0], mode)?.status).toBe(mode === "hundred" ? "helped" : "solo");
    if (mode === "hundred") expect(saved.completed).toBe(1);
  });
}

for (const key of [progressKey, null]) {
  test((key ? "削除" : "全消去") + "の通知が遅れても、初期の破損中の手本使用で別タブの自力正解を上書きしない", async ({ onTestFinished }) => {
    localStorage.setItem(progressKey, "{");
    const { host, click, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    click("答えを見る");
    expect(localStorage.getItem(progressKey)).toBe("{");

    if (key) localStorage.removeItem(progressKey);
    else localStorage.clear();
    const first = start(ogura[0], "author");
    const started = saveCurrent(loadProgress(), first);
    const solo = saveCurrent(started, { ...first, status: "done" });
    for (const change of [
      { key, oldValue: key ? "{" : null, newValue: null },
      { key: progressKey, oldValue: null, newValue: started.previous },
      { key: progressKey, oldValue: started.previous, newValue: solo.previous },
    ]) {
      act(() => { window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, ...change })); });
    }
    click("練習を閉じる");
    expect(host.querySelector(".ogura-menu li")?.textContent).toContain("ヒントなしで正解");
    act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
    const { progress } = loadProgress();
    expect(entry(progress, ogura[0], "author")).toEqual(entry(solo.progress, ogura[0], "author"));
    expect(entry(progress, ogura[1], "author")?.status).toBe("practicing");
  });
}

for (const when of ["最終打前", "最終打後"]) {
  test(`空の一覧から破損中に第1番を開き、${when}に削除したら第2番から保存する`, async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("作者当て");
    expect(localStorage.getItem(progressKey)).toBeNull();
    localStorage.setItem(progressKey, "{");
    act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
    if (when === "最終打前") localStorage.removeItem(progressKey);
    enterExample(host, start(ogura[0], "author"));
    expect(host.querySelector(".classic-sheet")?.textContent).toContain("もう一度");
    if (when === "最終打後") {
      expect(localStorage.getItem(progressKey)).toBe("{");
      localStorage.removeItem(progressKey);
    }
    expect(localStorage.getItem(progressKey)).toBeNull();
    click("練習を閉じる");
    act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
    const { progress } = loadProgress();
    expect(entry(progress, ogura[0], "author")).toBeUndefined();
    expect(entry(progress, ogura[1], "author")?.status).toBe("practicing");
  });
}

test("破損前に開いた歌で破損中に手本を見たら、同じ記録に復旧しても再挑戦から保存する", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  const first = start(ogura[0], "author");
  const original = localStorage.getItem(progressKey)!;
  localStorage.setItem(progressKey, "{");
  click("答えを見る");
  expect(localStorage.getItem(progressKey)).toBe("{");
  localStorage.setItem(progressKey, original);
  act(() => { window.dispatchEvent(new Event("focus")); });
  enterExample(host, first);
  expect(localStorage.getItem(progressKey)).toBe(original);
  click("もう一度");
  enterExample(host, first);
  expect(entry(loadProgress().progress, first.item, first.mode)?.status).toBe("solo");
});

test("初期の破損中に開いた歌は復旧後に手本を見て打ち終えても記録せず、再挑戦から保存する", async ({ onTestFinished }) => {
  localStorage.setItem(progressKey, "{");
  const { host, click, cleanup } = await openAuthor();
  onTestFinished(cleanup);
  localStorage.removeItem(progressKey);
  const first = start(ogura[0], "author");
  const solo = saveCurrent(loadProgress(), { ...first, status: "done" });
  act(() => { window.dispatchEvent(new Event("focus")); });
  click("答えを見る");
  expect(localStorage.getItem(progressKey)).toBe(solo.previous);
  enterExample(host, first);
  expect(localStorage.getItem(progressKey)).toBe(solo.previous);
  click("もう一度");
  expect(localStorage.getItem(progressKey)).toBe(solo.previous);
  click("答えを見る");
  expect(entry(loadProgress().progress, first.item, first.mode)).toMatchObject({ status: "practicing", usedModel: true });
});

for (const oldHelp of [false, true]) {
  test("削除前の作者当ての回答で別タブの新しい記録を変えない 手本=" + oldHelp, async ({ onTestFinished }) => {
    const { host, click, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    if (oldHelp) click("答えを見る");
    const first = start(ogura[0], "author");
    const finish = beforeLastKey(host, first);
    const oldValue = localStorage.getItem(progressKey);
    localStorage.removeItem(progressKey);
    const result = oldHelp ? { ...first, status: "done" } as const : update(first, { type: "show" });
    const next = JSON.stringify(record(emptyProgress(), result));
    localStorage.setItem(progressKey, next);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue })); });
    finish();
    expect(localStorage.getItem(progressKey)).toBe(next);
    click("もう一度");
    enterExample(host, first);
    expect(entry(loadProgress().progress, ogura[0], "author")?.status).toBe("solo");
  });
}

test("削除後の第1番の開始だけが書けずそれから削除の通知を受けても正解を残す", async ({ onTestFinished }) => {
  const prior = JSON.stringify(record(emptyProgress(), start(ogura[0], "author")));
  localStorage.setItem(progressKey, prior);
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  localStorage.removeItem(progressKey);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  click("第1番から始める");
  write.mockRestore();
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue: prior })); });
  enterExample(host, start(ogura[0], "hundred"));
  expect(loadProgress().progress.completed).toBe(1);
});

test("作者当ての開始時に書けず開示時に保存した回答も、削除後の自力正解を変えない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  write.mockRestore();
  click("答えを見る");
  expect(entry(loadProgress().progress, ogura[0], "author")?.usedModel).toBe(true);
  const first = start(ogura[0], "author");
  const finish = beforeLastKey(host, first);
  localStorage.removeItem(progressKey);
  const saved = saveCurrent(loadProgress(), { ...first, status: "done" });
  finish();
  expect(localStorage.getItem(progressKey)).toBe(saved.previous);
});

test("開始の書込が失敗して別タブで保存と削除を受信したら、再作成後の苦手は解除しない", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  write.mockRestore();
  const first = start(ogura[0], "author");
  const notify = (newValue?: string | null) => act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, newValue }));
  });
  notify(saveCurrent(loadProgress(), first).previous);
  localStorage.removeItem(progressKey);
  notify(null);
  const saved = saveCurrent(loadProgress(), update(first, { type: "show" }));
  notify(saved.previous);
  enterExample(host, first);
  expect(localStorage.getItem(progressKey)).toBe(saved.previous);
});

for (const key of [progressKey, null]) {
  test("初回読込不能で始めた作者当ては、復旧前の" + (key ? "削除" : "全消去") + "の通知後も正解を残す", async ({ onTestFinished }) => {
    const get = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, name: string) {
      if (name === progressKey) throw Error("unavailable");
      return get.call(this, name);
    });
    const { host, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage })); });
    read.mockRestore();
    enterExample(host, start(ogura[0], "author"));
    expect(entry(loadProgress().progress, ogura[0], "author")?.status).toBe("solo");
  });
}

for (const key of [progressKey, null]) {
  test("記録を読めない間に" + (key ? "削除" : "全消去") + "を受けてから始めた正解を残す", async ({ onTestFinished }) => {
    const oldValue = saveCurrent(loadProgress(), start(ogura[1], "author")).previous;
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("作者当て");
    localStorage.removeItem(progressKey);
    const get = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, name: string) {
      if (name === progressKey) throw Error("unavailable");
      return get.call(this, name);
    });
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, oldValue: key ? oldValue : null, storageArea: localStorage })); });
    act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    read.mockRestore();
    enterExample(host, start(ogura[0], "author"));
    const { progress } = loadProgress();
    expect(entry(progress, ogura[0], "author")?.status).toBe("solo");
    expect(entry(progress, ogura[1], "author")).toBeUndefined();
  });
}

test("空の保存先に書けず、作者当てだけを最初に確認した後、同じ記録の最初の通しに合流する", async ({ onTestFinished }) => {
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  click("第1番から始める");
  write.mockRestore();
  const notify = (newValue?: string | null) => act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: progressKey, newValue, storageArea: localStorage }));
  });
  notify(saveCurrent(loadProgress(), start(ogura[1], "author")).previous);
  const first = start(ogura[0], "hundred");
  const actual = saveCurrent(loadProgress(), first);
  notify(actual.previous);
  enterExample(host, first);
  expect(loadProgress().progress).toMatchObject({ completed: 1, lap: actual.progress.lap });
  click("次へ");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
});

test("localStorage自体を取得できない間の削除通知後に始めた回答を保存する", async ({ onTestFinished }) => {
  const oldValue = saveCurrent(loadProgress(), start(ogura[1], "author")).previous;
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("作者当て");
  const event = new StorageEvent("storage", { key: progressKey, oldValue, storageArea: localStorage });
  localStorage.removeItem(progressKey);
  const unavailable = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw Error("unavailable"); });
  try {
    act(() => { window.dispatchEvent(event); });
    act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  } finally { unavailable.mockRestore(); }
  enterExample(host, start(ogura[0], "author"));
  const { progress } = loadProgress();
  expect(entry(progress, ogura[0], "author")?.status).toBe("solo");
  expect(entry(progress, ogura[1], "author")).toBeUndefined();
});

for (const completed of [99, 97]) {
  test("開始済みの回の" + (completed + 1) + "番の保存が後から届いても新しい回の位置には入れない", async ({ onTestFinished }) => {
    const weak = update(start(ogura[0], "author"), { type: "show" });
    let previous = saveCurrent(loadProgress(), weak);
    for (const item of ogura.slice(0, completed)) previous = saveCurrent(previous, { ...start(item, "hundred"), status: "done" });
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("百首通し");
    click(`第${completed + 1}番から始める`);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
    finishAndRestart(host, click, completed);
    write.mockRestore();
    finishElsewhere(completed);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(host.querySelector(".classic-sheet p")?.textContent).toBe("0 / 100首 完了");
    checkFirstAnswer(host, click, 1);
    expect(loadProgress().progress.lap).not.toBe(previous.progress.lap);
  });
}

function finishAndRestart(host: HTMLElement, click: (label: string) => void, completed: number) {
  for (const item of ogura.slice(completed)) {
    enterExample(host, start(item, "hundred"));
    if (item.number !== 100) click("次へ");
  }
  click("練習を閉じる");
  click("新しい回を始める");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
}

function checkFirstAnswer(host: HTMLElement, click: (label: string) => void, completed: number) {
  enterExample(host, start(ogura[0], "hundred"));
  const { progress } = loadProgress();
  expect(progress.completed).toBe(completed);
  expect(selectPoems(progress, "hundred", { status: "helped" })).toHaveLength(100);
  expect(selectPoems(progress, "author", { weak: true })).toEqual([ogura[0]]);
  click("次へ");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain(`第${completed + 1}番`);
}

for (const completed of [0, 1, 3]) {
  test("初回照合後に別タブが通しを保存しても第1番の正解と先行する" + completed + "首を保つ", async ({ onTestFinished }) => {
    saveCurrent(loadProgress(), update(start(ogura[0], "author"), { type: "show" }));
    const get = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, name: string) {
      if (name === progressKey) throw Error("unavailable");
      return get.call(this, name);
    });
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("百首通し");
    click("第1番から始める");
    finishAndRestart(host, click, 0);
    read.mockRestore();
    act(() => { window.dispatchEvent(new Event("focus")); });
    const other = saveCurrent(loadProgress(), start(ogura[0], "hundred"));
    for (let i = 0; i < completed; i++) finishElsewhere(i);
    act(() => { window.dispatchEvent(new Event("focus")); });
    checkFirstAnswer(host, click, Math.max(1, completed));
    expect(loadProgress().progress.lap).toBe(other.progress.lap);
  });
}

function registerExamples() {
  vi.stubGlobal("__OGURA_COMMENTARY__", Object.fromEntries(ogura.map(item => [item.id, {
    id: item.id, number: item.number, poemRevision: item.revision, revision: 4,
    title: "架空の見出し", translation: "訳例" + item.id, commentary: ["鑑賞の例一", "鑑賞の例二"],
    words: [{ term: "例", reading: "れい", meaning: "語釈の例" }, { term: "語", meaning: "別の語釈" }],
    background: ["背景の例"], references: [{ title: "架空の文献", locator: "巻一", url: "https://example.org/book" }],
    poemSource: { title: "架空の底本", locator: "二頁" },
  }])));
}

function checkSections(host: HTMLElement, item: Round["item"]) {
  const saved = localStorage.getItem(progressKey);
  const box = host.querySelector(".ogura-commentary")!;
  expect(box.previousElementSibling?.textContent).toContain("練習を閉じる");
  expect(box.nextElementSibling?.matches(".classic-sources")).toBe(true);
  const summaries = Array.from(box.querySelectorAll<HTMLElement>(":scope > details:not([open]) > summary"));
  expect(summaries.map(s => s.textContent)).toEqual(["歌の解説", "言葉の解説", "歌の背景", "現代語訳と鑑賞の参考文献"]);
  expect(box.textContent).toContain("架空の見出し現代語訳訳例" + item.id + "鑑賞鑑賞の例一鑑賞の例二");
  expect(box.textContent).toContain("例（れい）語釈の例語別の語釈");
  expect(box.textContent).toContain("背景の例");
  expect(box.textContent).toContain("巻一五句の出典架空の底本　二頁");
  expect(box.querySelector("a")?.href).toBe("https://example.org/book");
  summaries[1].focus();
  expect(press(summaries[1], " ").defaultPrevented).toBe(false);
  summaries[1].click();
  summaries[0].click();
  expect(box.querySelectorAll("[open]")).toHaveLength(2);
  summaries[0].click();
  expect(box.querySelector("[open]")).toBe(summaries[1].parentElement);
  expect(localStorage.getItem(progressKey)).toBe(saved);
}

test.each(["full", "lower", "author", "kimari"] as const)("%s の最終打鍵で初めて解説を置き、再挑戦で閉じる", async mode => {
  registerExamples();
  const { host, click, cleanup } = await openSeventeen(mode);
  onTestFinished(cleanup);
  const item = ogura[16];
  const story = () => host.querySelectorAll(`a[href="${hub}/17/story"]`).length;
  if (mode !== "full") click("答えを見る");
  const finish = beforeLastKey(host, start(item, mode));
  expect(host.innerHTML).not.toMatch(/ogura-commentary|架空の文献|訳例/);
  expect(story()).toBe(mode === "full" ? 1 : 0);
  finish();
  expect(story()).toBe(1);
  checkSections(host, item);
  click("もう一度");
  expect(host.querySelector(".ogura-commentary")).toBeNull();
  enterExample(host, start(item, mode));
  checkSections(host, item);
  click("次の番へ");
  expect(host.querySelector(".ogura-commentary")).toBeNull();
  await moveHistory(-1);
  expect(host.querySelector(".ogura-commentary")).toBeNull();
});

test.each([17, 100])("百首通しの第%i番に対応した解説と再開位置を保つ", async number => {
  registerExamples();
  const previous = ogura.slice(0, number - 1).reduce((p, item) => record(p, { ...start(item, "hundred"), status: "done" }), emptyProgress());
  localStorage.setItem(progressKey, JSON.stringify(previous));
  const { host, click, cleanup } = await mount(hub + "/all", true);
  onTestFinished(cleanup);
  const item = ogura[number - 1];
  enterExample(host, start(item, "hundred"));
  checkSections(host, item);
  expect(loadProgress().progress.completed).toBe(number);
  if (number === 17) {
    click("次へ");
    expect(host.querySelector(".ogura-commentary")).toBeNull();
    click("練習を閉じる");
    click("第18番から始める");
    expect(host.querySelector(".ogura-commentary")).toBeNull();
    enterExample(host, start(ogura[17], "hundred"));
    checkSections(host, ogura[17]);
    expect(host.textContent).not.toContain("訳例ogura-017");
  }
});

test("今日の一首の完了後に解説を読み、ページを離れると閉じる", async () => {
  registerExamples();
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  expect(host.innerHTML).not.toContain("架空の文献");
  click("今日の一首");
  enterExample(host, start(todayPoem(), "full"));
  checkSections(host, todayPoem());
  window.dispatchEvent(new Event("pagehide"));
  expect(host.querySelector(".ogura-commentary [open]")).toBeNull();
});

test("登録の不備はその一首の解説だけに知らせ、物語と次の練習を残す", async () => {
  vi.stubGlobal("__OGURA_COMMENTARY__", { "ogura-017": null });
  const { host, click, cleanup } = await openSeventeen("lower");
  onTestFinished(cleanup);
  enterExample(host, start(ogura[16], "lower"));
  expect(host.textContent).toContain("第17番の解説を表示できません");
  expect(host.querySelectorAll(`a[href="${hub}/17/story"]`)).toHaveLength(1);
  click("次の番へ");
  enterExample(host, start(ogura[17], "lower"));
  expect(host.querySelector(".ogura-commentary")).toBeNull();
});
