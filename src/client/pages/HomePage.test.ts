// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LIVE_CAPACITY } from "../../shared/room-live";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser } from "../../shared/types";
import { Navbar } from "../components/Navbar";
import { CHALLENGES, CHALLENGE_IDS } from "../lib/challenges";
import { HomePage } from "./HomePage";

const member: AuthUser = { id: "a", name: "部員", email: "member@example.org", plan: "free" };

function home(user: AuthUser | null) {
  const page = document.createElement("main");
  page.innerHTML = renderToStaticMarkup(createElement(HomePage, { user, focused: false, onFocusModeChange() {} }));
  return page;
}

describe("home practice navigation", () => {
  it.each([null, member])("別ページへのリンクに共通のアイコンを使い、ページ内移動と区別する (case %#)", user => {
    const page = home(user);
    const header = document.createElement("div");
    header.innerHTML = renderToStaticMarkup(createElement(Navbar, {
      user, onLogout() {}, home: { focused: false, reset() {} },
    }));
    const homeUrl = new URL("/", document.baseURI);
    const targets = new Set(Array.from(page.querySelectorAll("[id]"), el => el.id));
    const shortcuts: string[] = [];
    expect(page.textContent).not.toContain("新しいタブで開く");
    expect(page.querySelector('a[href="/training"]')).not.toBeNull();
    for (const a of [...page.querySelectorAll("a"), ...header.querySelectorAll("a")]) {
      const url = new URL(a.getAttribute("href") ?? "", homeUrl);
      // The home logo and an empty fragment both return to the top.
      const withinPage = url.href === homeUrl.href || url.href.startsWith(homeUrl.href + "#");
      if (withinPage) {
        const id = decodeURIComponent(url.hash.slice(1));
        if (id) expect(targets, a.href).toContain(id);
        expect(a.classList.contains("page-link-icon"), a.href).toBe(false);
        if (header.contains(a)) shortcuts.push(id);
      } else if (header.contains(a)) continue;
      expect(a.querySelectorAll(".page-link-icon"), a.href).toHaveLength(withinPage ? 0 : 1);
    }
    const required = user ? ["how-to"] : ["how-to", "room-guide"];
    expect(shortcuts).toEqual(expect.arrayContaining(required));
  });

  it("腕試しの読み込み前から、紹介・公開タイピング・ルーム・練習の順に案内する", () => {
    const page = home(null);
    expect(page.querySelector("p")?.textContent).toBe("打鍵部は、ひとりでもチームでも楽しめるタイピング練習サイトです。");
    expect(page.querySelector("h1")?.textContent).toBe(`${GAME_DURATION_SEC}秒タイピング、何問打てる？`);
    expect(page.querySelector("img")?.alt).toContain("キーボード");
    expect(Array.from(page.querySelectorAll("h2"), h => h.textContent)).toEqual([
      "今すぐ挑戦できる公開タイピング", "仲間と使う「ルーム」って？",
      "打鍵部へ入部", "使い方：打鍵部の作法", "ルームでできること",
    ]);
    expect(page.querySelector("h2:not(.home-heading)")).toBeNull();
    const courses = page.querySelector('[aria-labelledby="special-typing"]')!;
    expect(courses.textContent).toContain("登録不要・スマホ対応");
    expect(courses.textContent).toContain(`${GAME_DURATION_SEC}秒間、ローマ字またはJISかなで打ちます`);
    expect(courses.textContent).toContain("挑戦後、希望者はニックネームで公開ランキングに参加できます。");
    expect(courses.querySelector("a")?.pathname).toBe("/open/often");
    expect(courses.querySelector('a[href="/open/often"]')?.textContent).toContain("講義やゼミで耳にするひと言");
    expect(courses.querySelector('a[href="/open/quantum"]')?.textContent).toContain("打った用語を解説でおさらい");
    expect(courses.querySelector('a[href="/open/world"]')?.textContent).toContain("世界の国と地域全218問");
    for (const id of CHALLENGE_IDS) {
      const { path, label, sample, wordCount } = CHALLENGES[id];
      const links = page.querySelectorAll(`a[href="${path}"]`);
      expect(links).toHaveLength(1);
      expect(courses.contains(links[0])).toBe(true);
      expect(links[0].textContent).toContain(label);
      expect(links[0].textContent).toContain(`全${wordCount}問`);
      expect(links[0].textContent).toContain(`「${sample}」`);
    }
  });

  it.each([null, member])("入部案内とルームの機能紹介の間に使い方の目次を置く (case %#)", user => {
    const page = home(user);
    const guide = page.querySelector("#how-to")!;
    expect(guide.previousElementSibling?.getAttribute("aria-labelledby")).toBe("join-heading");
    expect(guide.nextElementSibling?.getAttribute("aria-labelledby")).toBe("room-features");
    expect(guide.querySelector("#how-to-title + p")?.textContent).toBe(
      "ローマ字の打ち方をいろいろ試したり、打鍵音や応援をその場で選んだりできます。",
    );
    expect(Array.from(guide.querySelectorAll('button[aria-haspopup="dialog"]'), item => item.textContent)).toEqual([
      "ローマ字の打ち方を試す", "打鍵音を変更する", "応援機能をオンにする",
    ]);
    expect(guide.querySelector("dialog")).toBeNull();
  });

  it.each([null, member])("shows an example room and distinguishes registration from guest play (case %#)", user => {
    const page = home(user);
    const section = page.querySelector("#room-guide")!;
    expect(section.textContent).toContain("研究室や職場の仲間で使う練習ページです。同じ問題集で毎週の最高得点を競えます。");
    const steps = Array.from(section.querySelectorAll("ol li"), li => li.textContent);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain("藤本研");
    expect(steps[1]).toMatch(/招待リンク.*ニックネーム/);
    expect(steps[2]).toMatch(/今週の番付.*順位/);
    expect(page.textContent).not.toContain("金曜ゼミ");
    const action = section.querySelector('a[aria-describedby="room-accounts"]')!;
    expect(action.getAttribute("href")).toBe(user ? "/dashboard" : "/login?mode=register");
    expect(action.textContent).toContain(user ? "管理画面を開く" : "ルームを作る");
    expect(section.querySelector("#room-accounts")?.textContent).toBe("登録は作る人だけ。参加者は登録不要です。");
    expect(section.textContent).toContain("みんなで一斉に打てる一時ルーム。");
    expect(section.querySelector('a[href="/live"]')?.textContent?.trim()).toBe("全体練習へ（全員登録不要）");
    expect(page.querySelector('a[href="/guide/room#live"]')).toBeTruthy();
    expect(page.querySelector("#ranking-example")?.textContent).toContain("藤本研");
    expect(page.querySelector("#room-invite")?.textContent).toMatch(/登録はルームを作る人だけ.*登録なしで参加/);
    expect(page.querySelector('a[aria-describedby="room-invite"]')?.getAttribute("href")).toBe(action.getAttribute("href"));
  });

  it("自主練の窓と打鍵例をリンクの読み上げから外す", () => {
    const card = home(null).querySelector('#practice-guide[href="/practice"]')!;
    expect(card.getAttribute("aria-labelledby")).toBe("practice-action");
    const preview = card.querySelector('div[aria-hidden="true"]')!;
    expect(preview.querySelector('img[alt=""][loading="lazy"]')).toBeTruthy();
    expect(preview.textContent).toContain("研究室の窓を開けると、涼しい風が入ってきた。");
    expect(preview.textContent).toContain("suzushiikazega");
  });

  it.each([null, member])("入部案内を一人とみんなの練習に分け、全体練習の参加方法と入口を表示する (case %#)", user => {
    const page = home(user);
    const join = page.querySelector('section[aria-labelledby="join-heading"]')!;
    expect(join.querySelector("h2#join-heading")?.textContent).toBe("打鍵部へ入部");
    const solo = join.querySelector('section[aria-labelledby="training"]')!;
    const group = join.querySelector('section[aria-labelledby="live"]')!;
    const room = page.querySelector("#room-guide")!;
    expect(room.compareDocumentPosition(solo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.querySelectorAll('a[href="/training"], a[href="/practice"]')).toHaveLength(2);
    expect(solo.nextElementSibling).toBe(group);
    expect(solo.querySelector("h3#training")?.textContent).toBe("一人で練習する");
    expect(group.querySelector("h3#live")?.textContent).toBe("みんなで練習する");
    expect(group.querySelector("#live-conditions")?.textContent).toBe("全員登録不要");
    const card = group.querySelector('a#live-guide[href="/live"]')!;
    expect(card.querySelector("strong")?.textContent).toBe("一時ルームで全体練習");
    expect(card.getAttribute("aria-labelledby")).toBe("live-action");
    expect(card.querySelector("#live-action")?.textContent?.trim()).toBe("全体練習を開く");
    expect(card.getAttribute("aria-describedby")).toBe("live-intro live-conditions");
    const intro = card.querySelector("#live-intro")!.textContent;
    expect(intro).toContain(`2〜${LIVE_CAPACITY}人で同じお題を${GAME_DURATION_SEC}秒間`);
    expect(intro).toMatch(/部屋番号と合言葉.*招待リンク/);
    expect(card.textContent).not.toContain("スタートまで");
    const preview = card.querySelector('div[aria-hidden="true"]')!;
    expect(preview.querySelector('img[alt=""][loading="lazy"]')).toBeTruthy();
    expect(Array.from(preview.querySelectorAll("span"), label => label.textContent)).toEqual([
      "田中（M1）", "佐藤（B4）", "鈴木（教員）",
    ]);
    expect(card.querySelector("a, button")).toBeNull();
    const karuta = group.querySelector('a#karuta-guide[href="/karuta"]')!;
    expect(card.nextElementSibling).toBe(karuta);
    expect(Array.from(join.querySelectorAll("a"), link => link.getAttribute("href")))
      .toEqual(["/training", "/practice", "/live", "/karuta"]);
    expect(karuta.querySelector("strong")?.textContent).toBe("打鍵かるた");
    expect(karuta.getAttribute("aria-labelledby")).toBe("karuta-action");
    expect(karuta.querySelector("#karuta-action")?.textContent).toBe("打鍵かるたを開く");
    expect(karuta.getAttribute("aria-describedby")).toBe("karuta-intro live-conditions");
    const karutaIntro = karuta.querySelector("#karuta-intro")!;
    expect(karutaIntro.textContent).toMatch(/2人.*百人一首.*3枚.*上の句.*下の句を先に打/);
    expect(karutaIntro.querySelector("br")?.previousSibling?.textContent).toBe("2人で挑む、百人一首の3枚勝負。");
    expect(Array.from(karutaIntro.querySelectorAll("span.inline-block"), part => part.textContent))
      .toEqual(["上の句を読み、", "下の句を先に打とう。"]);
    const image = karuta.querySelector<HTMLImageElement>('img.home-art[alt=""][loading="lazy"]')!;
    expect(image.src).toContain("karuta.webp");
    expect(image.classList.contains("brightness-110")).toBe(true);
    expect(image.width).toBe(image.height);
    expect(karuta.querySelector("a, button")).toBeNull();
  });

  it.each([null, member])("keeps practice, chat setup and the room guide accessible (case %#)", user => {
    const page = home(user);
    const training = page.querySelector('[aria-labelledby="training"]')!;
    expect(training.querySelector("#training-conditions")?.textContent).toContain("登録不要");
    const beginner = training.querySelector('#training-guide[href="/training"]')!;
    expect(beginner.querySelector("strong")?.textContent).toBe("はじめてのタイピング");
    expect(beginner.textContent).toMatch(/はじめてのタイピング.*タッチタイピング.*基礎練習を始める/);
    expect(beginner.querySelector("button")).toBeNull();
    const practice = training.querySelector('#practice-guide[href="/practice"]')!;
    expect(practice.querySelector("strong")?.textContent).toBe("自主練");
    expect(practice.textContent).toContain("自主練メニューを見る");
    const intro = practice.querySelector("#practice-intro")!.textContent;
    expect(intro).toContain("目的に合わせて練習メニューを選択。");
    expect(intro).toContain("練習後に自分の打鍵を振り返ろう！");
    expect(intro).not.toMatch(/長文|耐久練習|速さ|速度/);
    expect(training.textContent).not.toContain("時間制限なし");
    const links = Array.from(page.querySelectorAll("a"), a => a.getAttribute("href"));
    expect(links).toContain(user ? "/dashboard?next=webhook" : "/login?mode=register&next=webhook");
    expect(links.slice(-2)).toEqual([user ? "/dashboard" : "/login?mode=register", "/guide/start"]);
    expect(page.querySelector('a[href="/guide/start"]')?.textContent).toContain("もっと詳しく");
  });
});
