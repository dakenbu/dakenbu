import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RoomSetup, setupStep } from "./RoomSetup";

const render = (step: "invite" | "notify" | "ready", hasPasscode = false) =>
  renderToStaticMarkup(createElement(RoomSetup, {
    room: { id: "abc", slug: "lab", name: "研究室", hasPasscode, webhookProvider: null, webhookUrlHint: null },
    inviteUrl: "https://example.org/r/lab",
    step,
  }));

it("keeps normal management separate from the creation flow", () => {
  expect(setupStep("?tab=webhook")).toBeNull();
  expect(setupStep("?setup=unknown")).toBeNull();
  expect(setupStep("?setup=notify&connected=discord")).toBe("notify");
});

it.each([true, false])("offers a selectable invitation and independent next action (passcode %s)", pass => {
  const html = render("invite", pass);
  expect(html).toMatch(/<textarea[^>]*>.*研究室.*https:\/\/example.org\/r\/lab<\/textarea>/s);
  expect(html.includes("合言葉は別途")).toBe(pass);
  expect(html).toContain("招待文をコピー");
  expect(html).toContain('href="/dashboard/rooms/abc?setup=notify"');
});

it("allows skipping notifications and entering the new room", () => {
  const notify = render("notify");
  expect(notify).toContain("通知なしでもすぐに練習できます。");
  expect(notify).toMatch(/href="\/dashboard\/rooms\/abc\?setup=ready"[^>]*>あとで設定/);
  expect(render("ready")).toMatch(/href="\/r\/lab"[^>]*>自分で打ってみる/);
});
