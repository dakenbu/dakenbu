import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser } from "../../shared/types";
import { HomePage } from "./HomePage";

const member: AuthUser = { id: "a", name: "部員", email: "member@example.org", plan: "free" };

describe("home practice navigation", () => {
  it("別ページへのリンクに共通のアイコンを使い、ページ内移動と区別する", () => {
    const html = renderToStaticMarkup(createElement(HomePage, { user: null }));
    expect(html).not.toContain("新しいタブで開く");
    for (const [, href, content] of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs)) {
      expect(content.match(/\bpage-link-icon\b/g) ?? [], href).toHaveLength(href.startsWith("#") ? 0 : 1);
    }
  });

  it.each([null, member])("offers the same account-free room to everyone (case %#)", user => {
    const html = renderToStaticMarkup(createElement(HomePage, { user }));
    expect(html.match(/href="\/live"/g)).toHaveLength(1);
    const section = html.match(/<section\b[^>]*aria-labelledby="training"[^>]*>.*?<\/section>/s)?.[0] ?? "";
    expect([...section.matchAll(/<h3\b[^>]*>(.*?)<\/h3>/g)].map(m => m[1])).toEqual([
      "はじめてのタイピング", "自主練", "全体練習",
    ]);
    const card = section.match(/<a\b[^>]*href="\/live"[^>]*>.*?<\/a>/s)?.[0] ?? "";
    expect(card).toContain("一斉にスタート");
    expect(card).toContain("一時ルームを作る");
    expect(html).toContain('href="/guide/room#live"');
  });

  it("places the beginner guide between the timed demo and the physics courses", () => {
    const html = renderToStaticMarkup(createElement(HomePage, { user: null }));
    const headings = Array.from(html.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g), match => match[1]);
    expect(headings).toEqual([`${GAME_DURATION_SEC}秒の腕試し`, "打鍵部へ入部", "物理の特別問題", "ルームの使い方"]);
    expect(html).not.toContain('id="practice-conditions"');
    const header = html.match(/<header\b.*?<\/header>/s)?.[0] ?? "";
    expect(header).not.toContain('href="#training-guide"');
    expect(header).toContain('href="#room-guide"');
    const items = Array.from(header.matchAll(/<li>(.*?)<\/li>/gs), match => match[1].replace(/<[^>]+>/g, ""));
    expect(items[0]).toBe("登録はルームを作る人だけ。参加者は招待リンクから参加");
    expect(items[3]).toContain("タッチタイピング");
    expect(items[4]).toBe("「あとは自明である」など、物理あるあるで公開番付に挑戦");
  });

  it.each([null, member])("links from the timed demo heading to the physics challenge (case %#)", user => {
    const html = renderToStaticMarkup(createElement(HomePage, { user }));
    const demo = html.match(/<section\b[^>]*>.*?<\/section>/s)?.[0] ?? "";
    expect(demo).toMatch(/秒の腕試し<\/h2>\s*<a\b[^>]*href="\/open\/often"[^>]*>物理あるあるに挑戦/);
  });

  it("自主練の入口では個別の練習名を使わず、メニューに案内する", () => {
    const html = renderToStaticMarkup(createElement(HomePage, { user: null }));
    const card = html.match(/<a\b[^>]*id="practice-guide"[^>]*>.*?<\/a>/s)?.[0] ?? "";
    const section = html.match(/<section\b[^>]*aria-labelledby="training"[^>]*>.*?<\/section>/s)?.[0] ?? "";
    expect(section).toContain('id="training-conditions"');
    expect(section).toContain(">ログイン不要</span>");
    expect(section).not.toContain("時間制限なし");
    expect(card).toContain('href="/practice"');
    expect(card).toMatch(/<h3\b[^>]*>自主練<\/h3>/);
    const intro = card.match(/<p\b[^>]*id="practice-intro"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expect(intro).toContain("目的に合わせて練習メニューを選択。");
    expect(intro).toContain("練習後に自分の打鍵を振り返ろう！");
    expect(intro).not.toMatch(/長文|耐久練習|速さ|速度/);
    expect(card).toContain("自主練メニューを見る");
  });

  it.each([null, member])("links directly to personal training even before the demo loads (case %#)", user => {
    const html = renderToStaticMarkup(createElement(HomePage, { user }));
    const card = html.match(/<a\b[^>]*id="training-guide"[^>]*>.*?<\/a>/s)?.[0] ?? "";
    expect(card).toContain('href="/training"');
    expect(card).toContain("はじめてのタイピング");
    expect(card).toContain("基礎練習を始める");
    expect(card).not.toContain("<button");
    expect(html).toContain(user ? 'href="/dashboard?next=webhook"' : 'href="/login?mode=register&amp;next=webhook"');
  });
});

it.each([null, member])("keeps the introductory link next to the final room action (case %#)", user => {
  const html = renderToStaticMarkup(createElement(HomePage, { user }));
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs)].slice(-2);
  expect(links.map(match => match[1])).toEqual([user ? "/dashboard" : "/login?mode=register", "/guide/start"]);
  expect(links[1][2]).toContain("もっと詳しく");
});
