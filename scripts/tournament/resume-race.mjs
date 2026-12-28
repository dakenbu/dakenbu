// Hold one real request before it reaches the Worker. A reload abandons
// that document, but its request may still arrive after a negative lookup.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, readLocalResponse, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const cases = [
  ["apply", "ゲスト申込"],
  ["return", "認証済みの席の復帰"],
  ["missing", "未成立の復帰を照会中に再読み込み"],
  ["committed", "成立済みの復帰を照会中に再読み込み"],
];
const isReturn = cmd => cmd.action === "return" || cmd.action === "return-status";

for (const webkit of [false, true]) for (const [scenario, label] of cases) {
  const rotating = scenario !== "apply";
  const repeat = scenario === "missing" || scenario === "committed";
  const committed = scenario === "committed";
  test(["再読み込み時の復帰が未着の操作を追い越す", webkit ? "WebKit" : "Chrome", label].join(" "),
    { timeout: 30000 }, async t => {
    const f = await fixture();
    const release = Promise.withResolvers();
    let browser, page;
    t.after(async () => {
      release.resolve();
      try { await page?.unrouteAll({ behavior: "wait" }); }
      finally {
        try { await browser?.close(); }
        finally { await f.dispose(); }
      }
    });
    const owner = await f.account();
    const actor = rotating ? await f.account() : null;
    const plan = await f.plan(owner, { loginRequired: rotating });
    const { socket } = await f.open(owner, plan);
    const invitation = f.origin + "/tournaments/join#" + socket.view.invite;
    const live = f.origin + "/api/tournaments/live";
    browser = await matchBrowser(f.origin, webkit);
    page = await browser.newPage();
    page.setDefaultTimeout(8000);
    if (actor) await page.context().addCookies([{
      name: "dakenbu_session", value: actor.token, url: f.origin, httpOnly: true, sameSite: "Lax",
    }]);

    const captured = Promise.withResolvers();
    const withheld = Promise.withResolvers();
    const seat = page.getByText("選手席", { exact: true });
    const tickets = [];
    const disconnected = () => socket.wait(v => v.roster.length === 1 && !v.roster[0].connected, "original socket closed");
    let held, lookup, late, recheck, fallback;
    await page.route(live, async route => {
      const cmd = route.request().postDataJSON();
      if (!held && cmd.action === (rotating ? "return" : "apply")) {
        held = cmd;
        if (committed) {
          // Rotate A→B at the Worker but withhold the successful reply.
          await disconnected();
          const response = await readLocalResponse(route);
          captured.resolve((await response.json()).status);
        } else captured.resolve();
        await release.promise;
        return route.abort().catch(() => {});
      }
      if (isReturn(cmd) && held && !lookup) {
        lookup = cmd;
        const response = await readLocalResponse(route);
        if (repeat) {
          // Reload a third time with neither A→B nor the B lookup answered.
          const reply = await response.json();
          withheld.resolve(reply.reason ?? reply.status);
          await release.promise;
          return route.abort().catch(() => {});
        }
        // Before the browser can retry A, deliver the abandoned apply(A) or A→B.
        late = await f.live(actor, held, ["denied", "seated", "pending"]);
        return route.fulfill({ response });
      }
      if (repeat && lookup && !recheck && isReturn(cmd)) recheck = cmd;
      if (cmd.action === "return" && lookup) fallback = cmd;
      if (cmd.action === "ticket" && cmd.role === "player") tickets.push(cmd);
      return route.continue();
    });

    const apply = async () => {
      await visitPrivatePage(page, invitation);
      await page.getByRole("checkbox", { name: /記録の保存/ }).check();
      await page.locator('[name="name"]').fill("春の選手");
      await page.locator('[name="team"]').selectOption("blue");
      await page.getByRole("button", { name: "参加を申し込む", exact: true }).click();
    };
    await apply();
    if (rotating) {
      await seat.waitFor();
      await socket.wait(v => v.roster.length === 1 && v.roster[0].connected, "first seat");
      await page.reload();
    }
    const first = await captured.promise;
    if (committed) assert.equal(first, "seated");
    if (rotating) await disconnected();
    if (repeat) {
      await page.reload();
      const result = await withheld.promise;
      await page.reload();
      release.resolve();
      await seat.or(page.getByText(/元の席に戻れません/)).first().waitFor();
      assert.equal(await seat.count(), 1, "the last valid seat must survive a second interrupted return");
      assert.equal(result, committed ? "uncommitted" : "invalid");
      assert.equal(lookup.action, "return-status");
      assert.equal(recheck.action, "return-status");
      assert.ok(recheck.returnProof === lookup.returnProof && recheck.operationId !== lookup.operationId);
    } else {
      const [answer] = await Promise.all([
        page.waitForResponse(res => res.url() === live && isReturn(res.request().postDataJSON())),
        page.reload(),
      ]);
      release.resolve();
      assert.equal((await answer.json()).status, "denied");
      assert.equal(late.status, "denied", "late request must not reserve or rotate the seat");
    }
    assert.ok(lookup.returnProof === (rotating ? held.nextReturnProof : held.returnProof));

    if (rotating) {
      await seat.waitFor();
      assert.ok(fallback && fallback.returnProof === (committed ? held.nextReturnProof : held.returnProof) &&
        fallback.operationId !== held.operationId && fallback.nextReturnProof !== held.nextReturnProof);
      assert.equal(tickets.length, 2);
      assert.ok(tickets[1].seatNumber === tickets[0].seatNumber &&
        tickets[1].seatVersion === tickets[0].seatVersion + (committed ? 2 : 1) &&
        tickets[1].returnProof === fallback.nextReturnProof);
    } else {
      await page.getByText(/招待リンクからもう一度申し込んでください/).waitFor();
      assert.equal(socket.view.roster.length, 0);
      assert.equal(tickets.length, 0);
      await apply();
      await seat.waitFor();
      assert.equal(tickets.length, 1);
      assert.ok(tickets[0].returnProof !== held.returnProof);
    }
    const state = await socket.wait(v => v.roster.length === 1 && v.roster[0].connected, "single connected player");
    assert.equal(state.roster[0].seatNumber, tickets.at(-1).seatNumber);
  });
}
