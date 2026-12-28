// Disposable logins and D1 only. Keep application text, cookies and IDs out of reports.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { matchBrowser } from "../live-browser.mjs";
import { fixture, readLocalResponse, visitPrivatePage } from "../check-tournament-helpers.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const applyLink = page => link(page, "大会運営の申請・確認");
const login = (page, actor, origin) => page.context().addCookies([{
  name: "dakenbu_session", value: actor.token, url: origin, httpOnly: true, sameSite: "Lax",
}]);

async function fit(page, step) {
  for (const scale of [100, 200]) {
    const fits = await page.evaluate(size => {
      document.documentElement.style.fontSize = size + "%";
      return document.documentElement.scrollWidth <= innerWidth;
    }, scale);
    assert.ok(fits, step + ": horizontal overflow at " + scale + "%");
  }
  await page.evaluate(() => document.documentElement.style.fontSize = "");
}

for (const webkit of [false, true]) test("大会運営の申請から承認・取消まで " + (webkit ? "WebKit" : "Chrome"), async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const browser = await matchBrowser(f.origin, webkit);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 850 } });
  page.setDefaultTimeout(7500);
  let errors = 0;
  page.on("pageerror", () => errors++);
  page.on("dialog", dialog => void dialog.accept());
  const owner = await f.account();
  await login(page, owner, f.origin);
  const list = f.origin + "/dashboard/tournaments";
  const form = page.getByLabel("利用目的（200字以内）", { exact: true });
  const send = button(page, "申請を送る");
  const pending = page.getByText("審査中", { exact: true });
  const preview = async name => {
    if (!webkit && process.env.TOURNAMENT_PREVIEW === "1") {
      await page.screenshot({ path: ".preview-organizer-" + name + ".png", fullPage: true });
    }
  };
  const apply = async (lostReply = false) => {
    await form.fill("研究室の交流戦で\n結果を記録するため");
    let submissions = 0;
    const path = "**/api/tournaments/organizer";
    if (lostReply) await page.route(path, async route => {
      if (route.request().method() !== "POST") return route.continue();
      submissions++;
      const response = await readLocalResponse(route);
      if (response.status() !== 200) return route.fulfill({ response });
      await route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    });
    await send.click();
    if (lostReply) {
      await page.getByText(/申請状況を確認できませんでした/).waitFor();
      await button(page, "もう一度確認").click();
    }
    await pending.waitFor();
    if (lostReply) {
      assert.equal(submissions, 1);
      await page.unroute(path);
    }
    assert.equal(await form.count(), 0);
    assert.equal(await link(page, "大会一覧へ").count(), 0);
  };
  // A self-hosted operator decides outside the public app, by current request ID.
  const decide = async status => {
    const { applicationId } = await f.api(owner, "/organizer");
    const result = await f.db.prepare(`UPDATE tournament_organizers SET status=?,purpose=NULL,decided_at=?
      WHERE application_id=? AND status=? RETURNING 1`)
      .bind(status, Date.now(), applicationId, status === "revoked" ? "approved" : "pending").first();
    assert.ok(result);
  };

  await visitPrivatePage(page, list);
  await applyLink(page).waitFor();
  assert.equal(await button(page, "大会を作る").count(), 0);
  await applyLink(page).click();
  await form.waitFor();
  await fit(page, "application");
  await preview("application");
  assert.ok(await send.isDisabled());
  await apply(true);
  await fit(page, "waiting");
  await preview("pending");
  await button(page, "取り下げる").click();
  await page.getByText(/申請を取り下げました/).waitFor();
  await button(page, "大会運営を申請").click();
  await apply();
  await decide("rejected");
  await button(page, "申請状況を確認").click();
  await button(page, "再申請する").click();
  await apply();
  await decide("approved");
  await button(page, "申請状況を確認").click();
  await link(page, "大会一覧へ").waitFor();
  await fit(page, "approval");
  await preview("approved");
  await link(page, "大会一覧へ").click();
  await button(page, "大会を作る").waitFor();

  // Revocation reaches an open director screen without costing the same
  // person their independent player seat.
  const plan = await f.plan(owner, { loginRequired: true });
  await page.setViewportSize({ width: 1024, height: 850 });
  await visitPrivatePage(page, list + "/" + plan.id);
  await button(page, "開室する").click();
  await button(page, "確認して開室").click();
  await button(page, "自分も打つ").click();
  await page.getByRole("checkbox", { name: /記録の保存/ }).check();
  await page.locator('[name="name"]').fill("青の選手");
  await page.locator('[name="team"]').selectOption("blue");
  await button(page, "参加を申し込む").click();
  const seat = page.getByText("選手席", { exact: true });
  await seat.waitFor();
  await decide("revoked");
  await applyLink(page).waitFor();
  assert.equal(await button(page, "招待リンクをコピー").count(), 0);
  assert.equal(await button(page, "進行を引き取る").count(), 0);
  assert.equal(await page.getByText(plan.name, { exact: true }).count(), 0);
  await seat.waitFor();
  await f.manage(owner, plan.id, undefined, 403);
  await visitPrivatePage(page, list);
  await applyLink(page).waitFor();
  assert.equal(await button(page, "大会を作る").count(), 0);

  const room = randomUUID();
  await f.db.prepare(`INSERT INTO rooms(id, owner_id, slug, name, notify_config_json, created_at)
    VALUES (?, ?, 'lab', '研究室', '{}', 0)`).bind(room, owner.id).run();
  await visitPrivatePage(page, f.origin + "/dashboard/rooms/" + room + "?tab=settings");
  await applyLink(page).click();
  await page.getByText(/承認が取り消されました/).waitFor();
  await form.waitFor();

  // A form still open in another tab must not apply for a different login.
  const other = await f.account();
  await form.fill("交流戦を企画します");
  await login(page, other, f.origin);
  await send.click();
  await page.getByText(/ログイン中のアカウントが変わりました/).waitFor();
  assert.equal(await form.count(), 0);
  assert.equal((await f.api(other, "/organizer")).status, "none");
  assert.equal((await f.api(owner, "/organizer")).status, "revoked");
  assert.equal(errors, 0);
});
