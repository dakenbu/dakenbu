// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser } from "../../shared/types";
import { HomePage } from "./HomePage";

const member: AuthUser = { id: "a", name: "部員", email: "member@example.org", plan: "free" };

function home(user: AuthUser | null) {
  const page = document.createElement("main");
  page.innerHTML = renderToStaticMarkup(createElement(HomePage, { user }));
  return page;
}

describe("home practice navigation", () => {
  it("別ページへのリンクに共通のアイコンを使い、ページ内移動と区別する", () => {
    const page = home(null);
    expect(page.textContent).not.toContain("新しいタブで開く");
    for (const a of page.querySelectorAll("a")) {
      expect(a.querySelectorAll(".page-link-icon"), a.href).toHaveLength(a.getAttribute("href")?.startsWith("#") ? 0 : 1);
    }
  });

  it("keeps the trial and public courses before the room guide", () => {
    const page = home(null);
    expect(Array.from(page.querySelectorAll("h2"), h => h.textContent?.trim())).toEqual([
      GAME_DURATION_SEC + "秒の腕試し", "物理の特別問題", "仲間と使う「ルーム」って？", "ひとりで練習する", "ルームでできること",
    ]);
    expect(page.querySelector('header a[href="#room-guide"]')).toBeTruthy();
    expect(page.querySelector('section a[href="/open/often"]')?.textContent).toContain("物理あるあるに挑戦");
  });

  it.each([null, member])("shows an example room and distinguishes registration from guest play (case %#)", user => {
    const page = home(user);
    const section = page.querySelector("#room-guide")!;
    expect(section.textContent).toContain("研究室や職場の仲間");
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
    expect(page.querySelectorAll('a[href="/live"]')).toHaveLength(1);
    expect(section.textContent).toMatch(/一時ルーム。招待リンクで参加/);
    expect(section.querySelector('a#live-guide[href="/live"]')?.textContent?.trim()).toBe("全体練習を開く（全員登録不要）");
    expect(page.querySelector('a[href="/guide/room#live"]')).toBeTruthy();
    expect(page.querySelector("#ranking-example")?.textContent).toContain("藤本研");
    expect(page.querySelector("#room-invite")?.textContent).toMatch(/登録はルームを作る人だけ.*登録なしで参加/);
    expect(page.querySelector('a[aria-describedby="room-invite"]')?.getAttribute("href")).toBe(action.getAttribute("href"));
  });

  it.each([null, member])("keeps practice, chat setup and the room guide accessible (case %#)", user => {
    const page = home(user);
    const training = page.querySelector('[aria-labelledby="training"]')!;
    expect(training.querySelector("#training-conditions")?.textContent).toContain("登録不要");
    const beginner = training.querySelector('#training-guide[href="/training"]')!;
    expect(beginner.textContent).toMatch(/はじめてのタイピング.*タッチタイピング.*基礎練習を始める/);
    expect(beginner.querySelector("button")).toBeNull();
    const practice = training.querySelector('#practice-guide[href="/practice"]')!;
    expect(practice.querySelector("h3")?.textContent).toBe("自主練");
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
