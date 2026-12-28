// A new invitation replaces the tab's previous guest seat, even when the
// new room needs a login or the fragment is rejected before any request.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

for (const webkit of [false, true]) test("新しい招待を開いた後の再読み込み " + (webkit ? "WebKit" : "Chrome"), async t => {
  const f = await fixture();
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await f.dispose(); }
  });
  const open = async loginRequired => {
    const owner = await f.account();
    return f.open(owner, await f.plan(owner, { loginRequired }));
  };
  const first = await open(false);
  const other = await open(true);
  const join = f.origin + "/tournaments/join";
  browser = await matchBrowser(f.origin, webkit);
  for (const fresh of [false, true]) for (const invalid of [false, true]) {
    await t.test((fresh ? "別文書から" : "同じ文書で") + (invalid ? "無効な招待" : "ログイン必須の別大会"), async sub => {
      const page = await browser.newPage();
      sub.after(() => page.close());
      page.setDefaultTimeout(8000);
      const seat = page.getByText("選手席", { exact: true });
      const reopen = page.getByText(/招待リンクをもう一度開いてください/);
      const login = page.getByText("この大会はログインが必要です。", { exact: true });
      const saved = () => page.evaluate(() => !!sessionStorage.getItem("dakenbu_tournament_seat"));
      const actions = [];
      page.on("request", request => {
        if (request.url() !== f.origin + "/api/tournaments/live") return;
        const cmd = request.postDataJSON();
        if (cmd.tournamentId === first.auth.tournamentId && ["return", "return-status", "ticket"].includes(cmd.action)) {
          actions.push(cmd.action);
        }
      });

      await visitPrivatePage(page, join + "#" + first.socket.view.invite);
      await page.getByRole("checkbox", { name: /記録の保存/ }).check();
      await page.locator('[name="name"]').fill("春の選手");
      await page.locator('[name="team"]').selectOption(invalid ? "white" : "blue");
      await page.getByRole("button", { name: "参加を申し込む", exact: true }).click();
      await seat.waitFor();
      assert.ok(await saved());
      actions.length = 0;
      await page.reload();
      await seat.waitFor();
      assert.ok(actions.includes("return") && actions.includes("ticket"));
      actions.length = 0;

      // Use the same tab and sessionStorage across a full navigation too.
      const fragment = invalid ? "invalid%2Ffragment" : other.socket.view.invite;
      if (fresh) {
        await visitPrivatePage(page, "about:blank");
        await visitPrivatePage(page, join + "#" + fragment);
      } else {
        await page.evaluate(value => { location.hash = value; }, fragment);
      }
      await page.waitForFunction(() => !location.hash);
      // The old seat may still be mounted during the hashchange handler.
      await (invalid ? reopen : login).waitFor({ timeout: 4000 });
      assert.equal(await seat.count(), 0);
      assert.ok(page.url() === join);
      await page.reload();
      await reopen.or(seat).first().waitFor();
      assert.deepEqual(actions, []);
      assert.equal(await saved(), false);
      assert.equal(await seat.count(), 0);
      assert.equal(await page.getByText("出場名簿", { exact: true }).count(), 0);
      assert.equal(await login.count(), 0);
      assert.equal(await reopen.count(), 1);
    });
  }
});
