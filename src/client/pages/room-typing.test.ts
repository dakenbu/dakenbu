// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { RoomPlayPage } from "./RoomPlayPage";

const packs = ["甲", "乙"].map(id => ({
  id, roomId: null, title: id + "の問題集", description: "", visibility: "preset" as const,
  isActive: true, wordCount: 1, createdAt: 0,
}));
const pack = (i: number) => ({
  pack: packs[i], words: [{ id: packs[i].id, display: i ? "北" : "南", reading: i ? "きた" : "みなみ" }],
});
let root: Root;
let host: HTMLDivElement;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label));
const click = (label: string) => act(async () => { button(label)!.click(); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  localStorage.setItem("dakenbu_member_lab", JSON.stringify({ anonymousToken: "member", nickname: "部員" }));
  vi.spyOn(api, "getRoomPublic").mockResolvedValue({ room: {
    id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs, weeklyTotalKeys: 0, memberCount: 1,
  } });
  vi.spyOn(api, "joinRoom").mockResolvedValue({
    member: { id: "me", nickname: "部員", linkedUserId: null, training: { bestGrade: null, passes: [], notification: null } },
    anonymousToken: "member",
  });
  vi.spyOn(api, "getPackWords").mockResolvedValueOnce(pack(0)).mockResolvedValue(pack(1));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(RoomPlayPage, { slug: "lab" })); });
  expect(host.textContent).toContain("南");
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem("dakenbu_member_lab");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("removes stale words on load failure and retries when the pack is selected again", async () => {
  vi.mocked(api.getPackWords).mockRejectedValueOnce(new Error("offline"));
  await click("乙の問題集");
  expect(host.textContent).not.toContain("南");
  expect(button("で開始")).toBeUndefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("読み込めませんでした");
  await click("乙の問題集");
  expect(host.textContent).toContain("北");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
