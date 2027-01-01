import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RankingKeySettings } from "./RankingKeySettings";
import RankingApiPage from "../pages/RankingApiPage";

function settings(hasPasscode: boolean, rankingApiEnabled: boolean) {
  return renderToStaticMarkup(createElement(RankingKeySettings, {
    room: { id: "room1", slug: "sample", hasPasscode, rankingApiEnabled, rankingKeyVersion: rankingApiEnabled ? "v1" : null },
    onChange() {},
    busy: false, blocked: false,
    setBusy() {},
    async onRefresh() { return { rankingApiEnabled: false, rankingKeyVersion: null }; },
  }));
}

it.each([false, true])("offers key management without revealing a saved key (hasPasscode=%s)", hasPasscode => {
  const off = settings(hasPasscode, false);
  expect(off).toContain("有効にしてキーを発行");
  expect(off).not.toContain("キーを再発行");
  const on = settings(hasPasscode, true);
  expect(on).toContain("キーを再発行");
  expect(on).toContain("無効にする");
  expect(on).toContain("/api/v1/rooms/sample/ranking");
  expect(on).not.toContain("<input");
  expect(on).toContain("合言葉を設定・変更・解除してもキーは引き続き使えます");
});

it("documents header authentication and distinguishes the in-app ranking", () => {
  const guide = renderToStaticMarkup(createElement(RankingApiPage));
  expect(guide).toContain("Authorization: Bearer $DAKENBU_RANKING_KEY");
  expect(guide).toContain("/api/v1/rooms/sample/ranking?scope=weekly");
  expect(guide).toContain("画面上の番付はキーなし");
  expect(guide).toContain("入室用の合言葉と専用キーは別です");
  expect(guide).toContain("Retry-After");
});
