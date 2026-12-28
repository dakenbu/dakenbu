// A combined tab renders the director's roster, but submits the player's
// revision. Delay only state messages and keep the original clock replies.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { apply, director, fixture, scope, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const prepare = "名簿を確認して準備OK";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const line = (page, text) => page.getByText(text, { exact: true });

for (const webkit of [false, true]) test("兼任画面の表示名簿と準備する版 " + (webkit ? "WebKit" : "Chrome"),
  { timeout: 40000 }, async t => {
    const f = await fixture();
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally { await f.dispose(); }
    });
    const owner = await f.account();
    const plan = await f.plan(owner);
    const { socket, auth } = await f.open(owner, plan);
    const invite = socket.view.invite;
    const peer = await apply(f, null, invite, 1);
    await apply(f, null, invite, 2);
    browser = await matchBrowser(f.origin, webkit);
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.context().addCookies([{
      name: "dakenbu_session", value: owner.token, url: f.origin, httpOnly: true, sameSite: "Lax",
    }]);

    let hold, disconnect;
    const queue = [];
    const release = () => {
      hold = undefined;
      for (const send of queue.splice(0)) send();
    };
    await page.routeWebSocket("**/api/tournaments/live/*/socket", client => {
      const server = client.connectToServer();
      server.onMessage(data => {
        const frame = JSON.parse(data);
        if (frame.type === "state") {
          if (frame.view.role === "director") disconnect = () => Promise.all([client.close(), server.close()]);
          if (frame.view.role === hold) {
            queue.push(() => client.send(data));
            return;
          }
        }
        client.send(data);
      });
    });
    await visitPrivatePage(page, f.origin + "/dashboard/tournaments/" + plan.id);
    // Observe the frames that actually reach the document, storing only the
    // numeric revision per role. The player roster is normally not rendered.
    await page.evaluate(() => {
      window.rosterRevision = {};
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", event => {
            const frame = JSON.parse(event.data);
            if (frame.type === "state") window.rosterRevision[frame.view.role] = frame.view.revision;
          });
        }
      };
    });
    const received = async (role, revision) => {
      await page.waitForFunction(([role, version]) => window.rosterRevision[role] === version, [role, revision]);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const ready = button(page, prepare);
    const unsafe = [];
    const cannotPrepare = async reason => {
      await line(page, "選手席").waitFor();
      assert.equal(await line(page, "試合の時計を合わせています。").count(), 0);
      if (!await ready.isDisabled()) unsafe.push(reason);
    };
    const confirm = async revision => {
      const [response] = await Promise.all([
        page.waitForResponse(res => {
          if (res.url() !== f.origin + "/api/tournaments/live") return false;
          const cmd = res.request().postDataJSON();
          return cmd.role === "player" && cmd.action === "confirm";
        }),
        ready.click(),
      ]);
      assert.equal(response.request().postDataJSON().revision, revision);
      assert.equal((await response.json()).status, "ok");
      await button(page, "準備OK").waitFor();
      await peer.socket.wait(v => v.revision === revision && v.roster.some(p => p.organizer && p.confirmed),
        "player confirmation");
    };

    await button(page, "進行を引き取る").click();
    await button(page, "自分も打つ").click();
    await page.getByRole("checkbox", { name: /記録の保存/ }).check();
    await page.locator('[name="name"]').fill("春の選手");
    await page.locator('[name="team"]').selectOption("blue");
    await button(page, "参加を申し込む").click();
    await line(page, "選手席").waitFor();
    await line(page, "試合の時計を合わせています。").waitFor({ state: "detached" });
    const three = await peer.socket.wait(v => v.roster.length === 3 && v.roster.every(p => p.connected), "three players");
    await received("player", three.revision);
    await received("director", three.revision);
    assert.equal(await line(page, "出場名簿").count(), 1);
    assert.equal(await line(page, "確認待ち").count(), 3);

    // The player's first full roster arrives before the visible roster.
    hold = "director";
    const last = await apply(f, null, invite, 3);
    const full = last.socket.view.revision;
    await received("player", full);
    assert.ok(queue.length > 0);
    assert.equal(await line(page, "確認待ち").count(), 3);
    assert.equal(await line(page, "選手4").count(), 0);
    await cannotPrepare("進行側の表示が更新待ち");
    release();
    await line(page, "選手4").waitFor();
    await confirm(full);

    // Reverse the delay while replacing one full roster with another.
    // Counting players alone cannot tell these two revisions apart.
    await f.live(null, { ...last.seat, action: "leave" });
    const next = await apply(f, null, invite, 5);
    await line(page, "選手6").waitFor();
    await ready.click({ trial: true });
    hold = "player";
    await f.live(null, { ...next.seat, action: "leave" });
    const replacement = await apply(f, null, invite, 7);
    const revision = replacement.socket.view.revision;
    await received("director", revision);
    await line(page, "選手8").waitFor();
    assert.ok(queue.length > 0);
    assert.equal(await page.evaluate(() => window.rosterRevision.player), next.socket.view.revision);
    await cannotPrepare("選手側の受信が更新待ち");
    release();
    await received("player", revision);
    await ready.click({ trial: true });

    // No roster is visible while the director reconnects. The independent
    // player socket still has a full roster and a synchronized clock.
    hold = "director";
    await disconnect();
    await line(page, "進行画面の接続を確認中です。").waitFor();
    assert.equal(await line(page, "出場名簿").count(), 0);
    await cannotPrepare("進行側の再接続待ち");
    release();
    await line(page, "選手8").waitFor();
    await ready.click({ trial: true });

    // After a handoff the player's own copy is visible and sufficient.
    const other = await f.account(owner.id);
    const { controlGeneration } = (await f.manage(other, plan.id)).matches[0];
    const controlProof = randomUUID();
    const opened = await f.live(other, { ...scope(auth), action: "takeover", controlProof,
      operationId: randomUUID(), controlGeneration }, "opened");
    await f.connect(other, director(opened, controlProof));
    await line(page, "別の画面が進行を引き取りました。").waitFor();
    assert.equal(await line(page, "出場名簿").count(), 1);
    await line(page, "選手8").waitFor();
    await confirm(revision);
    assert.deepEqual(unsafe, []);
  });
