// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { MatchView } from "../../shared/karuta";
import { kimariji, ogura } from "../../shared/ogura";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { emptyProgress, entry, loadProgress, progressKey, record, saveCurrent, selectPoems, todayPoem } from "./ogura-progress";
import PracticePage from "./PracticePage.tsx";
import { practiceRoute } from "./routes";
import { modes, promptFor, start, update, type Round } from "./classics.ts";

const confirm = (round: Round, input: string) =>
  update(update(round, { type: "edit", input }), { type: "confirm" });

for (const item of ogura.slice(0, 3)) {
  for (const mode of ["full", "lower"] as const) {
    test(item.id + " " + mode, () => {
      const initial = start(item, mode);
      const shown = update(initial, { type: "show" });
      const keys = promptFor(shown).example!;
      expect(keys).toBeTruthy();
      if (mode === "lower") {
        expect(promptFor(initial)).toEqual({ segments: item.segments.slice(0, 3), example: undefined });
      }
      for (const input of ["", keys.slice(0, -1), keys + "a", keys.slice(0, 3) + "!" + keys.slice(3)]) {
        const wrong = confirm(initial, input);
        expect(wrong).toEqual({ ...initial, status: "wrong", input });
        expect(promptFor(wrong)).toEqual(promptFor(initial));
        expect(update(wrong, { type: "edit", input: keys }).status).toBe("editing");
        const done = confirm(wrong, keys);
        expect(done.status).toBe("done");
        expect(done.usedModel).toBe(mode === "full");
        expect(promptFor(done).segments).toEqual(item.segments);
        expect(update(done, { type: "confirm" })).toBe(done);
        expect(update(done, { type: "show" })).toBe(done);
        const helped = update(wrong, { type: "show" });
        expect(helped.input).toBe(input);
        const result = confirm(helped, keys);
        expect(result).toMatchObject({ status: "done", usedModel: true });
        expect(update(result, { type: "retry" })).toEqual(initial);
      }
    });
  }
}

// 打鍵例は data/classics/SOURCES.md に従い CC BY-SA 4.0。
test("末尾のんは n だけでは未完了。しは si も許容する", () => {
  const round = start(ogura[2], "lower");
  const prefix = "naganagasiyowohitorikamone";
  expect(confirm(round, prefix + "n").status).toBe("wrong");
  expect(confirm(round, prefix + "nn").status).toBe("done");
  expect(confirm(round, prefix + "nnn").status).toBe("wrong");
});

vi.mock("virtual:passage-summaries", () => ({ default: [] }));

afterEach(() => { localStorage.removeItem(progressKey); });

async function mount(path = "/practice/hyakunin-isshu") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function cleanup() {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  async function show(url: string) {
    act(() => root.render(createElement(PracticePage, { route: practiceRoute(url)! })));
    await act(async () => { await vi.dynamicImportSettled(); });
  }
  await show(path);
  const click = (name: string) => act(() => {
    Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!.click();
  });
  return { host, send, click, cleanup, show };
}

test("かな入力を保って百人一首を開き、英字・ローマ字に切り替えたら練習できる", async ({ onTestFinished }) => {
  const key = "dakenbu_training_method_v1";
  for (const store of [localStorage, sessionStorage]) {
    const previous = store.getItem(key);
    onTestFinished(() => { if (previous === null) store.removeItem(key); else store.setItem(key, previous); });
    store.setItem(key, "kana");
  }
  const { host, click, send, cleanup } = await mount();
  onTestFinished(cleanup);
  expect(host.querySelector("h1")?.textContent).toBe("百人一首");
  expect(host.querySelector("nav a[href='/practice']")?.textContent).toBe("自主練");
  expect(host.querySelector("a[href^='/practice/long-text']")).toBeNull();
  expect(host.textContent).toContain("ログイン不要 · 一人練習は時間制限なし · 番付なし");
  const link = () => host.querySelector('a[href="/karuta"]');
  const story = () => host.querySelector('a[href="/practice/hyakunin-isshu/17"]');
  const section = host.querySelector(".classics")?.nextElementSibling;
  expect(section?.querySelector("h2")?.textContent).toBe("物語で学ぶ百人一首");
  expect(section?.textContent).toMatch(/読むところ.*打つところ.*絵が動きます/);
  expect(section?.querySelector("a")).toBe(story());
  expect(story()?.textContent).toBe("第17番　二本の指");
  expect(host.querySelectorAll('a[href^="/practice/hyakunin-isshu/"]')).toHaveLength(1);
  expect(section?.nextElementSibling).toBe(link());
  expect(link()?.textContent).toContain("打鍵かるた");
  expect(host.textContent).toContain("上の入力方式で「英字・ローマ字」を選んでください。");
  click("一人練習　開く");
  expect(link()).not.toBeNull();
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("かな入力（JIS）");
  expect(host.querySelectorAll(".ogura-menu li button:disabled")).toHaveLength(10);
  click("今日の一首");
  click("百首通し");
  click("第1番から始める");
  expect(host.querySelector("textarea")).toBeNull();
  expect(localStorage.getItem(progressKey)).toBeNull();
  for (const store of [localStorage, sessionStorage]) expect(store.getItem(key)).toBe("kana");
  click("英字・ローマ字");
  click("第1番から始める");
  expect(host.querySelector("textarea")).not.toBeNull();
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

test("長文の原稿が空でも百人一首を選べる。下の句の未開示、編集、再挑戦と記録の分離", async ({ onTestFinished }) => {
  const { host, send, click, cleanup } = await mount();
  onTestFinished(cleanup);
  expect(host.textContent).not.toContain("ただいま原稿を準備しています。");
  const save = vi.spyOn(Storage.prototype, "setItem");
  const item = ogura[0];
  const keys = promptFor(update(start(item, "lower"), { type: "show" })).example!;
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
  const field = host.querySelector("textarea")!;
  const edit = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  edit("xyz");
  for (const extra of [{ repeat: true }, { isComposing: true }]) {
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...extra })); });
    expect(host.textContent).not.toContain("もう一度");
  }
  click("確定");
  field.setSelectionRange(1, 2);
  click("縦書き");
  expect(host.querySelector("textarea")).toBe(field);
  expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(["xyz", 1, 2]);
  expect(host.textContent).toContain("もう一度");
  checkHidden();
  click("答えを見る");
  click("横書き");
  expect(field.value).toBe("xyz");
  edit(keys);
  expect(host.textContent).not.toContain("もう一度");
  click("確定");
  expect(host.textContent).toContain("手本使用");
  expect(host.textContent).not.toContain("自力");
  click("もう一度");
  expect(host.querySelector("textarea")!.value).toBe("");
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
  click("確定");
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
      expect(promptFor(round).example).toBe(round.usedModel ? keys : undefined);
      expect(confirm(round, keys).status, item.id + mode).toBe("done");
      expect(confirm(round, keys + "a").status).toBe("wrong");
      expect(confirm(round, "").status).toBe("wrong");
    }
  }
});

test("第17番は肩書を含む両読みを受理する", () => {
  const round = start(ogura[16], "author");
  for (const name of ["arihara", "ariwara"]) {
    expect(confirm(round, name + "nonarihiraasonn").status).toBe("done");
    expect(confirm(round, name + "nonarihira").status).toBe("wrong");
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
    const field = first.host.querySelector("textarea")!;
    const keys = promptFor(start(ogura[99], "hundred")).example!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, keys);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    first.click("確定");
    expect(first.host.textContent).toContain("百首通しを完走しました");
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
  second.click("確定");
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

  const field = host.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "xyz");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  finishElsewhere(1);
  act(() => {
    for (const name of ["storage", "focus", "pageshow"]) window.dispatchEvent(new Event(name));
  });
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第2番");
  expect(host.querySelector("textarea")?.value).toBe("xyz");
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

test("完了画面の次へでは別タブの完走をリセットしない", async ({ onTestFinished }) => {
  let progress = emptyProgress();
  for (const item of ogura.slice(0, 98)) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  const { host, click, cleanup } = await mount();
  onTestFinished(cleanup);
  click("一人練習　開く");
  click("百首通し");
  click("第99番から始める");
  enterExample(host, start(ogura[98], "hundred"));
  click("確定");
  finishElsewhere(99);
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

function enterExample(host: HTMLElement, round: Round) {
  const field = host.querySelector("textarea")!;
  act(() => {
    const keys = promptFor(update(round, { type: "show" })).example!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, keys);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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
  click("確定");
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
    click("確定");
    expect(loadProgress().progress.completed).toBe(completed);
    expect(host.querySelector(".classic-sheet")?.textContent).toContain(`${completed} / 100首 完了`);
    click("次へ");
    if (completed === 100) expect(host.textContent).toContain("新しい回を始める");
    else expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第6番");
  });
}

for (const restored of ["確定前", "確定後"]) {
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
    enterExample(host, start(ogura[0], "hundred"));
    blocked = restored === "確定後";
    click("確定");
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
    expect(entry(loadProgress().progress, ogura[0], "hundred")?.day).toBe(restored === "確定後" ? "2026-12-30" : "2026-12-31");
  });
}

for (const mode of ["full", "lower", "author", "kimari", "hundred"] as const) {
  test(modes[mode] + "で確定時に初めて読めなくなったら、答えを出さずに止まり、同じ記録を読み直せる", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click(modes[mode]);
    if (mode === "hundred") click("第1番から始める");
    else act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    const item = ogura[0];
    const original = localStorage.getItem(progressKey);
    enterExample(host, start(item, mode));
    const input = host.querySelector("textarea")!.value;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    click("確定");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("そのため、今回の回答は記録していません。");
    expect(host.querySelector("textarea, .classic-paper, .ogura-menu, .classic-sources")).toBeNull();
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
  click("確定");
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
  enterExample(host, first);
  const original = localStorage.getItem(progressKey);
  const read = vi.spyOn(Storage.prototype, "getItem").mockReturnValueOnce(original)
    .mockImplementationOnce(() => { throw Error("unavailable"); });
  click("確定");
  read.mockRestore();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("そのため、今回の回答は記録していません。");
  expect(host.innerHTML).not.toContain(ogura[0].author);
  click("進捗を再読み込み");
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[1].click());
  expect(entry(loadProgress().progress, first.item, first.mode)).toMatchObject({ status: "practicing", usedModel: false });
});

for (const failure of ["破損", "書込失敗"]) {
  test("作者当て中の" + failure + "でも保存値を変えず画面内で続行できる", async ({ onTestFinished }) => {
    const { host, click, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    if (failure === "破損") localStorage.setItem(progressKey, "{");
    else vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
    const raw = localStorage.getItem(progressKey);
    click("答えを見る");
    enterExample(host, start(ogura[0], "author"));
    click("確定");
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
  click("確定");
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
  click("確定");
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
  click("確定");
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
  click("確定");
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
  enterExample(host, start(ogura[0], "hundred"));
  let progress = emptyProgress();
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  act(() => { window.dispatchEvent(new Event("storage")); });
  expect(host.querySelector(".classic-sheet")?.textContent).toContain("100 / 100首 完了");
  const next = JSON.stringify({ ...progress, completed: 0, lap: 2 });
  localStorage.setItem(progressKey, next);
  act(() => { window.dispatchEvent(new Event("storage")); });
  click("確定");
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
    host.querySelector(".ogura-menu .btn-keycap")!.dispatchEvent(new MouseEvent("click", { detail, bubbles: true }));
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
    enterExample(host, first);
    localStorage.removeItem(progressKey);
    localStorage.setItem(progressKey, raw);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage })); });
    click("確定");
    expect(localStorage.getItem(progressKey)).toBe(raw);
    click("次へ");
    expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
    enterExample(host, first);
    click("確定");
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
    click("確定");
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

for (const when of ["確定前", "確定後"]) {
  test(`空の一覧から破損中に第1番を開き、${when}に削除したら第2番から保存する`, async ({ onTestFinished }) => {
    const { host, click, cleanup } = await mount();
    onTestFinished(cleanup);
    click("一人練習　開く");
    click("作者当て");
    expect(localStorage.getItem(progressKey)).toBeNull();
    localStorage.setItem(progressKey, "{");
    act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存できません");
    if (when === "確定前") localStorage.removeItem(progressKey);
    enterExample(host, start(ogura[0], "author"));
    click("確定");
    expect(host.querySelector(".classic-sheet")?.textContent).toContain("もう一度");
    if (when === "確定後") {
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
  click("確定");
  expect(localStorage.getItem(progressKey)).toBe(original);
  click("もう一度");
  enterExample(host, first);
  click("確定");
  expect(entry(loadProgress().progress, first.item, first.mode)?.status).toBe("solo");
});

test("初期の破損中に開いた歌は復旧後に手本を見て確定しても記録せず、再挑戦から保存する", async ({ onTestFinished }) => {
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
  click("確定");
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
    enterExample(host, first);
    const oldValue = localStorage.getItem(progressKey);
    localStorage.removeItem(progressKey);
    const result = oldHelp ? { ...first, status: "done" } as const : update(first, { type: "show" });
    const next = JSON.stringify(record(emptyProgress(), result));
    localStorage.setItem(progressKey, next);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue })); });
    click("確定");
    expect(localStorage.getItem(progressKey)).toBe(next);
    click("もう一度");
    enterExample(host, first);
    click("確定");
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
  click("確定");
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
  enterExample(host, first);
  localStorage.removeItem(progressKey);
  const saved = saveCurrent(loadProgress(), { ...first, status: "done" });
  click("確定");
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
  click("確定");
  expect(localStorage.getItem(progressKey)).toBe(saved.previous);
});

for (const key of [progressKey, null]) {
  test("初回読込不能で始めた作者当ては、復旧前の" + (key ? "削除" : "全消去") + "の通知後も正解を残す", async ({ onTestFinished }) => {
    const get = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function(this: Storage, name: string) {
      if (name === progressKey) throw Error("unavailable");
      return get.call(this, name);
    });
    const { host, click, cleanup } = await openAuthor();
    onTestFinished(cleanup);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage })); });
    read.mockRestore();
    enterExample(host, start(ogura[0], "author"));
    click("確定");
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
    click("確定");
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
  click("確定");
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
  click("確定");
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
    click("確定");
    if (item.number !== 100) click("次へ");
  }
  click("練習を閉じる");
  click("新しい回を始める");
  expect(host.querySelector(".classic-sheet h3")?.textContent).toContain("第1番");
}

function checkFirstAnswer(host: HTMLElement, click: (label: string) => void, completed: number) {
  enterExample(host, start(ogura[0], "hundred"));
  click("確定");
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
