import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser } from "../../shared/types";
import { HomePage } from "./HomePage";

const member: AuthUser = { id: "a", name: "部員", email: "member@example.org", plan: "free" };

describe("home practice navigation", () => {
  it("places the beginner guide after the physics courses and before room setup", () => {
    const html = renderToStaticMarkup(createElement(HomePage, { user: null }));
    const headings = Array.from(html.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g), match => match[1]);
    expect(headings).toEqual([`${GAME_DURATION_SEC}秒の腕試し`, "物理の特別問題", "打鍵部へ入部", "ルームの使い方"]);
    expect(html).toContain('href="#training-guide"');
    expect(html).toContain('href="#room-guide"');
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
