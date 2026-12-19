import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RankingKeySettings } from "./RankingKeySettings";
import { RankingApiPage } from "../pages/RankingApiPage";

function settings(hasPasscode: boolean, rankingApiEnabled: boolean) {
  return renderToStaticMarkup(createElement(RankingKeySettings, {
    room: { id: "room1", slug: "sample", hasPasscode, rankingApiEnabled, rankingKeyVersion: rankingApiEnabled ? "v1" : null },
    onChange() {},
    busy: false,
    setBusy() {},
    async onRefresh() { return { rankingApiEnabled: false, rankingKeyVersion: null }; },
  }));
}

it("offers issue only for eligible rooms and never redisplays the key on load", () => {
  const off = settings(false, false);
  expect(off).toContain("有効にしてキーを発行");
  expect(off).not.toContain("キーを再発行");
  const on = settings(false, true);
  expect(on).toContain("キーを再発行");
  expect(on).toContain("無効にする");
  expect(on).toContain("/api/v1/rooms/sample/ranking");
  expect(on).not.toContain("<input");
  const protectedRoom = settings(true, false);
  expect(protectedRoom).toContain("合言葉を設定している間は利用できません");
  expect(protectedRoom).not.toContain("<button");
});

it("documents header authentication and distinguishes the in-app ranking", () => {
  const guide = renderToStaticMarkup(createElement(RankingApiPage));
  expect(guide).toContain("Authorization: Bearer $DAKENBU_RANKING_KEY");
  expect(guide).toContain("/api/v1/rooms/sample/ranking?scope=weekly");
  expect(guide).toContain("画面上の番付はキーなし");
  expect(guide).toContain("Retry-After");
});
