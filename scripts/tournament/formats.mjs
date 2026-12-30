// Move between formats in a single tournament. The match-specific checks
// exercise the actual typing rounds and the publication transaction.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";
import { button, click } from "../tournament-match.mjs";

const cases = [
  [{ mode: "total", teamSize: 2, signupMinutes: 1 }, "1分"],
  [{ mode: "wins", teamSize: 10, signupMinutes: 60 }, "60分"],
  [{ mode: "relay", teamSize: 10, teamCount: 2, signupMinutes: 60 }, "50分23秒"],
  [{ mode: "relay", teamSize: 2, teamCount: 10, signupMinutes: 60 }, "58分47秒"],
  [{ mode: "cup", size: 16, replySeconds: 300, signupMinutes: 24 }, "24分"],
  [{ mode: "series", teamSize: 3, signupMinutes: 60 }, "47分42秒"],
];

async function fits(page, mode) {
  for (const scale of [100, 200]) {
    const overflow = await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + "%";
      return document.documentElement.scrollWidth - innerWidth;
    }, scale);
    assert.ok(overflow <= 0, mode + " overflow at " + scale + "%: " + overflow + "px");
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

for (const webkit of [false, true])
  test("同じ大会に6方式を設定し、打鍵杯を再試合にする " + (webkit ? "WebKit" : "Chrome"), async (t) => {
    const f = await fixture();
    t.after(() => f.dispose());
    const browser = await matchBrowser(f.origin, webkit);
    t.after(() => browser.close());
    const owner = await f.account();
    const { id } = await f.plan(owner, { count: 0 });
    const page = await browser.newPage({ viewport: { width: 320, height: 840 }, locale: "ja-JP" });
    page.setDefaultTimeout(8000);
    await page
      .context()
      .addCookies([{ name: "dakenbu_session", value: owner.token, url: f.origin, httpOnly: true, sameSite: "Lax" }]);
    let temporaryScreen = false;
    page.on("request", (request) => {
      if (/\/TemporaryRoom-[^/]+\.js$/.test(new URL(request.url()).pathname)) temporaryScreen = true;
    });
    await page.goto(f.origin + "/tournaments/join");
    await page.getByRole("heading", { name: "大会の受付" }).waitFor();
    await page.goto(f.origin + "/dashboard/tournaments/" + id);
    const signup = page.getByRole("spinbutton", { name: /開始期限/ });
    const select = (name) => page.locator('select[name="' + name + '"]');
    const reply = page.locator('input[name="replySeconds"]');
    const heading = (name) => page.getByRole("heading", { name: new RegExp(name + "$") });
    const monitor = async () => f.manage(owner, id);
    for (const [index, [config, limit]] of cases.entries()) {
      await click(page, "試合を追加");
      await select("mode").selectOption(config.mode);
      const name = "交流戦" + (index + 1);
      await page.locator('input[name="name"]').fill(name);
      await signup.fill(String(config.signupMinutes));
      if (config.mode === "cup") {
        await select("size").selectOption(String(config.size));
        for (const invalid of ["29", "301", "30.5"]) {
          await reply.fill(invalid);
          assert.equal(await reply.evaluate((el) => el.checkValidity()), false);
        }
        await reply.fill(String(config.replySeconds));
      } else {
        if (config.mode === "relay") {
          await select("teamCount").selectOption(String(config.teamCount));
          assert.equal(await select("teamSize").locator("option").count(), Math.floor(20 / config.teamCount) - 1);
        }
        await select("teamSize").selectOption(String(config.teamSize));
      }
      await page
        .locator("form")
        .getByText(new RegExp("開室から" + limit + "後まで"))
        .waitFor();
      await fits(page, config.mode);
      await click(page, "試合を保存");
      await heading(name).waitFor();
    }
    await page.reload();
    await heading("交流戦6").waitFor();
    const before = await monitor();
    assert.deepEqual(
      before.matches.map((m) => m.config),
      cases.map(([c]) => c),
    );
    for (const [index, [config, limit]] of cases.entries()) {
      await button(page, "編集").nth(index).click();
      assert.equal(await signup.inputValue(), String(config.signupMinutes));
      assert.equal(await select("mode").inputValue(), config.mode);
      for (const name of ["teamSize", "teamCount", "size", "replySeconds"]) {
        const input = page.locator('[name="' + name + '"]');
        if (config[name] === undefined) assert.equal(await input.count(), 0);
        else assert.equal(await input.inputValue(), String(config[name]));
      }
      await page
        .locator("form")
        .getByText(new RegExp("開室から" + limit + "後まで"))
        .waitFor();
      await click(page, "キャンセル");
    }
    const cup = before.matches[4];
    await button(page, "開室する").nth(4).click();
    await click(page, "確認して開室");
    // Test both feedback paths without touching the system clipboard or
    // carrying an invitation out of the browser.
    await page.evaluate(() => {
      let rejected = false;
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async writeText(value) {
            const url = new URL(value);
            if (!rejected || url.pathname !== "/tournaments/join" || !url.hash) {
              rejected = true;
              throw new Error("unavailable");
            }
          },
        },
      });
      document.execCommand = () => false;
    });
    await click(page, "招待リンクをコピー");
    const manual = page.getByLabel("このリンクを選択してコピーしてください。");
    await manual.waitFor();
    assert.ok(await manual.evaluate((el) => el.readOnly && el.value.includes("/tournaments/join#")));
    await click(page, "招待リンクをコピー");
    const copied = page.getByText("コピーしました。", { exact: true });
    await copied.waitFor();
    assert.equal(await manual.count(), 0);
    await copied.waitFor({ state: "hidden" });
    page.once("dialog", (dialog) => void dialog.accept());
    await click(page, "中止して閉室");
    await page.getByText("閉室しました。", { exact: true }).waitFor();
    assert.equal(temporaryScreen, false, "Organizer and join pages should not load the temporary room");
    await click(page, "再試合を追加");
    await heading("交流戦5（再試合）").waitFor();
    const after = await monitor();
    const copy = after.matches.at(-1);
    assert.notEqual(copy.id, cup.id);
    assert.deepEqual(copy.config, cup.config);
    assert.equal(copy.result, null);
    assert.equal(copy.openedAt, null);
    assert.equal(after.matches.find((m) => m.id === cup.id).outcome, "cancelled");
    assert.equal(after.matches.length, cases.length + 1);
    await fits(page, "rematch");
  });
