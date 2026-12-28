// Real HTTP refusals must retire the player's view even when both sockets
// miss the server's final notification. Never log credentials or URLs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { apply, fixture, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const prepare = "名簿を確認して準備OK";
const leave = "参加を取り消す";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const line = (page, text) => page.getByText(text, { exact: true });

const cases = [
  [false, "confirm", "login-required"],
  [false, "leave", "wrong-user"],
  [false, "confirm", "closed"],
  [true, "leave", "login-required"],
  [true, "confirm", "wrong-user"],
  [true, "leave", "closed"],
  [false, "confirm", "reconnect"],
];

for (const webkit of [false, true]) for (const [dual, action, cause] of cases) {
  test(["選手操作の応答が失効通知よりも早い場合", webkit ? "WebKit" : "Chrome",
    dual ? "兼任" : "一般", action, cause].join(" "), async t => {
    const f = await fixture();
    let browser, page;
    const release = Promise.withResolvers();
    t.after(async () => {
      release.resolve();
      try { await page?.unrouteAll({ behavior: "wait" }); }
      finally {
        try { await browser?.close(); }
        finally { await f.dispose(); }
      }
    });
    const owner = await f.account();
    const actor = dual ? owner : await f.account();
    const plan = await f.plan(owner, { loginRequired: true });
    browser = await matchBrowser(f.origin, webkit);
    page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.on("dialog", dialog => dialog.accept());
    const login = user => page.context().addCookies([{
      name: "dakenbu_session", value: user.token, url: f.origin, httpOnly: true, sameSite: "Lax",
    }]);
    await login(actor);

    let blocked = false, invite, control, disconnect;
    const live = f.origin + "/api/tournaments/live";
    const tickets = [];
    page.on("request", request => {
      if (request.url() !== live) return;
      const cmd = request.postDataJSON();
      if (cmd.action !== "ticket") return;
      if (cmd.role === "director") control = cmd;
      else tickets.push(cmd);
    });
    await page.routeWebSocket("**/api/tournaments/live/*/socket", client => {
      const server = client.connectToServer();
      client.onMessage(data => { if (!blocked) server.send(data); });
      server.onMessage(data => {
        if (blocked) return;
        const frame = JSON.parse(data);
        if (frame.view?.invite) invite = frame.view.invite;
        if (frame.view?.role === "player") disconnect = () => Promise.all([client.close(), server.close()]);
        client.send(data);
      });
      server.onClose(() => { if (!blocked) void client.close(); });
    });

    if (dual) {
      await visitPrivatePage(page, f.origin + "/dashboard/tournaments/" + plan.id);
      await button(page, "開室する").click();
      await button(page, "確認して開室").click();
      await button(page, "自分も打つ").click();
    } else {
      const { auth, socket } = await f.open(owner, plan);
      control = auth;
      invite = socket.view.invite;
      await visitPrivatePage(page, f.origin + "/tournaments/join#" + invite);
    }
    assert.ok(control && invite);
    for (const n of [1, 2, 3]) await apply(f, await f.account(), invite, n);
    await page.getByRole("checkbox", { name: /記録の保存/ }).check();
    await page.locator('[name="name"]').fill("春の選手");
    await page.locator('[name="team"]').selectOption("blue");
    await button(page, "参加を申し込む").click();
    await line(page, "選手席").waitFor();
    await line(page, "出場名簿").waitFor();
    await line(page, "選手2").waitFor();
    await button(page, prepare).click({ trial: true });
    if (dual) {
      await line(page, "この画面で進行中").waitFor();
      await button(page, "招待リンクをコピー").waitFor();
    }
    const key = "dakenbu_tournament_seat" + (dual ? ":" + plan.id : "");
    const saved = () => page.evaluate(key => {
      const value = sessionStorage.getItem(key);
      if (value === null) return "absent";
      const seat = JSON.parse(value);
      return seat.loginRequired && seat.returnProof ? "saved" : "invalid";
    }, key);
    assert.equal(await saved(), "saved");

    // A five-second dashboard refresh can independently revoke a combined
    // view. Delay it until the assertions, keeping session checks available.
    if (dual) await page.route(f.origin + "/api/tournaments/" + plan.id, async route => {
      if (route.request().method() === "GET") await release.promise;
      return route.continue();
    });
    blocked = cause !== "reconnect";
    if (cause === "login-required") await f.api(actor, "/api/auth/logout", {});
    if (cause === "wrong-user") await login(await f.account());
    if (cause === "closed") {
      await f.live(owner, { ...control, action: "close", phase: "lobby", operationId: randomUUID() }, "closed");
    }
    if (cause === "reconnect") {
      await disconnect();
      await page.getByText(/選手席の接続を確認中/).waitFor();
      assert.equal(await saved(), "saved");
      await line(page, "選手席").waitFor();
      assert.ok(tickets.length >= 2 && tickets.every(cmd => cmd.seatNumber === tickets[0].seatNumber &&
        cmd.seatVersion === tickets[0].seatVersion && cmd.returnProof === tickets[0].returnProof));
    }

    const [res] = await Promise.all([
      page.waitForResponse(response => {
        if (response.url() !== live) return false;
        const cmd = response.request().postDataJSON();
        return cmd.role === "player" && cmd.action === action;
      }),
      button(page, action === "confirm" ? prepare : leave).click(),
    ]);
    const reply = await res.json();
    if (cause === "reconnect") {
      assert.equal(reply.status, "ok");
      await button(page, "準備OK").waitFor();
      assert.equal(await saved(), "saved");
      return;
    }
    assert.equal(res.status(), cause === "closed" ? 200 : 403);
    assert.equal(reply.status, cause === "closed" ? "closed" : "denied");
    if (cause !== "closed") assert.equal(reply.reason, cause);
    // Finish well before either the session poll or the socket timeout.
    await line(page, "出場名簿").waitFor({ state: "detached", timeout: 3500 });
    const retained = cause === "login-required";
    if (retained) await line(page, "元の選手席に戻る").waitFor({ timeout: 3500 });
    assert.equal(await saved(), retained ? "saved" : "absent");
    for (const text of ["選手席", "選手2", "この画面で進行中"]) assert.equal(await line(page, text).count(), 0);
    for (const label of [prepare, leave, "招待リンクをコピー", "運営者として名簿を確認", "中止して閉室"]) {
      assert.equal(await button(page, label).count(), 0);
    }
  });
}
