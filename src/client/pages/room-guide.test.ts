// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { api } from "../lib/api";

afterEach(() => {
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderAt(path: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.replaceState({}, "", path);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(createElement(App)));
  return { host, unmount: () => act(() => root.unmount()) };
}

it("keeps the pre-entry ranking notice and links to help without API instructions", async () => {
  vi.spyOn(api, "getMe").mockResolvedValue({
    user: { id: "a", name: "管理者", email: "a@example.org", plan: "free" }, googleEnabled: false,
  });
  vi.spyOn(api, "listRooms").mockResolvedValue({ rooms: [] });
  const { host, unmount } = await renderAt("/dashboard");
  try {
    const form = host.querySelector("form")!;
    expect(form.textContent).not.toContain("番付API");
    expect(form.querySelector('a[href="/guide/room"]')?.getAttribute("target")).toBe("_blank");
    const notice = form.querySelector("[aria-describedby]")!.getAttribute("aria-describedby");
    expect(form.querySelector("#" + notice)?.textContent).toContain("番付は入室前でも閲覧できます");
  } finally {
    unmount();
  }
});

it.each(["/guide/room", "/guide/room/"])("explains each tab without requiring a room at %s", async path => {
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt(path);
  try {
    expect(document.title).toBe("ルーム設定ガイド | 打鍵部");
    expect(host.querySelector('footer a[href="/docs/api"] + a[href="/guide/room"]')?.textContent)
      .toBe("ルーム設定ガイド");
    const article = host.querySelector("article")!;
    expect(Array.from(article.querySelectorAll("h2"), h => h.textContent))
      .toEqual(["作成と招待", "操作回数の制限", "通知設定", "問題集", "基本設定"]);
    for (const a of article.querySelectorAll("nav a")) {
      expect(article.querySelector(a.getAttribute("href")!)).toBeTruthy();
    }
    expect(article.querySelector('a[href="/docs/api"]')).toBeTruthy();
    const limits = article.querySelector("#large-groups")!;
    expect(limits.textContent).toContain("グローバルIPアドレス");
    expect(Array.from(limits.querySelectorAll("tbody tr"), row => row.textContent))
      .toEqual(["入室60秒間に60回", "プレイ開始60秒間に60回", "スコア送信60秒間に60回"]);
    expect(limits.textContent).toContain("ルームをまたいで");
  } finally {
    unmount();
  }
});
