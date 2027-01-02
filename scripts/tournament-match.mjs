// Disposable D1 and browser contexts for a recorded match. Only local
// notifications, never a real invite, account or remote request.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { fixture, visitPrivatePage } from "./check-tournament-helpers.mjs";
import { matchBrowser } from "./live-browser.mjs";
import { typeKeys } from "./exchange-browser.mjs";

export const button = (page, name) => page.getByRole("button", { name, exact: true });
export const click = (page, name) => button(page, name).click();
export async function until(test, what, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await test()) return;
    await pause(50);
  }
  throw new Error("Timed out waiting for " + what);
}

export async function checkWidth(clients, stage) {
  for (const { page, n } of new Set(clients)) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, stage + " overflow on device " + n + ": " + overflow + "px");
  }
}

export async function competition(
  { mode, players, dual = true, configure, choose, watch, prepare, loginRequired = false, outcome = "completed" },
  play,
) {
  const f = await fixture();
  const browsers = [];
  const errors = new Set();
  try {
    browsers.push(await matchBrowser(f.origin), await matchBrowser(f.origin, true));
    const owner = await f.account(),
      other = await f.account(owner.id);
    const tour = await f.plan(owner, { loginRequired });
    const current = async () => (await f.manage(other, tour.id)).matches[0];
    const device = async (n, account) => {
      const page = await browsers[n % 2].newPage({
        locale: "ja-JP",
        viewport: { width: n === 1 ? 390 : 1120, height: 860 },
      });
      page.setDefaultTimeout(16000);
      if (account)
        await page
          .context()
          .addCookies([
            { name: "dakenbu_session", value: account.token, url: f.origin, httpOnly: true, sameSite: "Lax" },
          ]);
      page.on("pageerror", () => errors.add("page exception"));
      page.on("dialog", (dialog) => void dialog.accept());
      const client = { page, n };
      page.on("websocket", (socket) =>
        socket.on("framereceived", ({ payload }) => {
          const { type, view } = JSON.parse(payload);
          if (type !== "state") return;
          if (view.role === "director" && (view.game?.words || view.game?.order)) errors.add("director got prompts");
          if (view.role === "player" && (view.invite || view.roster.some((p) => p.affiliation)))
            errors.add("private fields in player view");
          if (view.phase !== "published" && view.result) errors.add("early result");
          if (watch) watch(view, client, errors);
          client[view.role] = view;
        }),
      );
      if (prepare) await prepare(client);
      return client;
    };
    const host = await device(0, owner);
    const page = host.page;
    await page.goto(f.origin + "/dashboard/tournaments/" + tour.id);
    await click(page, "編集");
    await page.locator('select[name="mode"]').selectOption(mode);
    await configure(page);
    await click(page, "試合の変更を保存");
    await until(async () => (await current()).config.mode === mode, "saved settings");
    await click(page, "開室する");
    await click(page, "確認して開室");
    await until(() => host.director?.invite, "open");
    const field = [];
    for (let i = 0; i < players; i++) {
      const self = dual && i === 0;
      const client = self ? host : await device(dual ? i : i + 1, loginRequired ? await f.account() : null);
      field.push(client);
      const tab = client.page;
      if (self) await click(tab, "自分も打つ");
      else await visitPrivatePage(tab, f.origin + "/tournaments/join#" + host.director.invite);
      await tab.getByText("大会記録あり", { exact: true }).waitFor();
      await tab.getByRole("checkbox", { name: /記録の保存/ }).check();
      await tab.locator('input[name="name"]').fill("選手" + (i + 1));
      await choose(tab, i);
      await click(tab, "参加を申し込む");
      await tab.getByText("選手席", { exact: true }).waitFor();
    }
    await until(
      () => host.director.roster.length === players && host.director.roster.every((p) => p.connected),
      "connections",
    );
    await click(page, "運営者として名簿を確認");
    for (const c of field) await click(c.page, "名簿を確認して準備OK");
    await until(() => host.director.canStart, "start");
    await checkWidth([host, ...field], "roster");
    const before = host.director;
    await click(page, "試合を始める");
    const records = await play({ f, host, field, current, before, tour });
    await until(
      () => host.director?.phase === "published" && field.every((c) => c.player?.phase === "published"),
      "publication",
      25000,
    );
    assert.equal(errors.size, 0, [...errors].join(", "));
    const during = await current();
    assert.equal(during.outcome, outcome);
    if (outcome === "void") {
      assert.equal(during.result, null);
      assert.deepEqual(host.director.result, { outcome: "void" });
    } else {
      assert.deepEqual(during.result, host.director.result);
      if (dual) assert.ok(!during.result.players);
    }
    await checkWidth([host, ...field], "results");
    await click(page, "結果を残して閉室");
    await until(async () => !!(await current()).closedAt, "closure");
    const closed = await current();
    assert.deepEqual(
      JSON.parse(
        await f.db
          .prepare("SELECT result_json FROM tournament_matches WHERE id=?")
          .bind(closed.id)
          .first("result_json"),
      ),
      closed.result,
    );
    if (records) await records(closed.result);
    for (const table of [
      "scores",
      "notification_logs",
      "room_members",
      "tournament_connections",
      "tournament_rooms",
    ]) {
      assert.equal(await f.db.prepare("SELECT count(*) n FROM " + table).first("n"), 0);
    }
    await f.manage(owner, tour.id, { op: "delete", confirmed: true });
    await f.manage(owner, tour.id, undefined, 404);
    console.log(
      "Verified",
      mode,
      players,
      "players, announcement, closed records, early deletion and no ordinary ranking writes",
    );
  } finally {
    await Promise.all(browsers.map((browser) => browser.close()));
    await f.dispose();
  }
}

export async function typeRound(group, count) {
  await Promise.all(
    group.map(async (client, i) => {
      await client.page.locator(".typing-stage .tracking-wider").waitFor();
      await typeKeys(client.page, count(i));
    }),
  );
}
