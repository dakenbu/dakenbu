// Optional LIVE_RECOVERY=1 checks for the local temporary-room browser run.
import assert from "node:assert/strict";

const socket = /\/api\/live\/[^/]+\/socket$/;
const visibility = (page, visible) => page.evaluate(shown => {
  Object.defineProperty(document, "hidden", { configurable: true, value: !shown });
  document.dispatchEvent(new Event("visibilitychange"));
}, visible);

// Keep the real sockets and Worker timers. Count only applications sent
// after the original 20 seats were ready. The next ping locates each socket.
export async function reconnectTogether(host, players, button) {
  assert.equal(players.length, 20);
  await Promise.all(players.map(async page => {
    await page.evaluate(() => {
      const send = WebSocket.prototype.send;
      window.joins = window.auths = 0;
      WebSocket.prototype.send = function(data) {
        const { type } = JSON.parse(data);
        if (type === "auth") window.auths++;
        if (type === "join") window.joins++;
        window.disconnectGuest = () => this.close();
        return send.call(this, data);
      };
    });
    await page.waitForFunction(() => !!window.disconnectGuest);
  }));
  const disconnect = () => Promise.all(players.map(page => page.evaluate(() => window.disconnectGuest())));
  const ready = (page, connections) => page.waitForFunction(n => window.auths >= n && window.joins === 0 &&
    document.body.textContent.includes("人数の表示後、3秒のカウントダウンが始まります。"), connections);
  await disconnect();
  await Promise.all(players.map(page => ready(page, 1)));
  await host.getByText("準備OK 20人／20人").waitFor();

  // Five guests stay offline past the ten-second grace period.
  const delayed = players.slice(0, 5);
  let offline = true;
  await Promise.all(delayed.map(page => page.route("**/api/live/*/ticket",
    route => offline ? route.abort() : route.continue())));
  await disconnect();
  await Promise.all(players.slice(5).map(page => ready(page, 2)));
  await host.getByText("準備OK 15人／15人").waitFor({ timeout: 20000 });
  offline = false;
  await Promise.all(delayed.map(async page => {
    await page.getByText("接続が切れたため席を解放しました。").waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => window.joins), 0);
    assert.equal(await page.getByLabel("ニックネーム", { exact: true }).count(), 0);
  }));
  await host.getByText("準備OK 15人／15人").waitFor();
  await Promise.all(delayed.map(async page => {
    await button(page, "参加して待機").click();
    await page.getByText("準備OK・開始待ち").waitFor();
    assert.equal(await page.evaluate(() => window.joins), 1);
  }));
  await host.getByText("準備OK 20人／20人").waitFor();
  console.log("20 clients recovered together. Only the 5 with longer outages needed an explicit retry.");
}

export async function holdFirstJoin(guest, button) {
  await guest.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).type !== "join") return send.call(this, data);
      WebSocket.prototype.send = send;
      window.releaseJoin = () => {
        const onReply = event => {
          const reply = JSON.parse(event.data);
          if (reply.type !== "error" || reply.requestedId !== JSON.parse(data).id) return;
          this.removeEventListener("message", onReply);
          window.oldJoinRejected = true;
        };
        this.addEventListener("message", onReply);
        send.call(this, data);
      };
    };
  });
  await guest.getByLabel("ニックネーム").fill("参加太郎");
  await button(guest, "参加して待機").click();
  await guest.waitForFunction(() => !!window.releaseJoin);
  return async () => {
    await guest.evaluate(() => window.releaseJoin());
    await guest.waitForFunction(() => window.oldJoinRejected);
    await guest.getByText(/問題集が「論文・レポート」に変わりました/).waitFor();
    assert.equal(await guest.getByText(/募集内容が変わりました/).count(), 0);
    assert.equal(await guest.getByLabel("ニックネーム").inputValue(), "参加太郎");
    console.log("Changing packs rejected the delayed join and preserved the nickname for a retry.");
  };
}

const expectExpiry = async promise => {
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("no host timeout")), 16000).unref());
  assert.equal(await Promise.race([promise, timeout]), 4001);
};

export async function checkReturningHost(host, button, mf) {
  // Keep the old close notification queued while the Worker times out the
  // host. Hold the second ticket so we can inspect the intermediate UI.
  let expired = Promise.withResolvers();
  let hold = false;
  let missedPings = 0;
  let connections = 0;
  const { origin, pathname } = new URL(host.url());
  const { webSocket: previous } = await mf.dispatchFetch(origin + "/api" + pathname + "/socket", {
    headers: { Origin: origin, Upgrade: "websocket" },
  });
  assert.ok(previous);
  const previousClosed = Promise.withResolvers();
  previous.addEventListener("close", event => previousClosed.resolve(event.code));
  previous.accept();
  await host.routeWebSocket(socket, client => {
    // A socket created by the page would be destroyed on navigation.
    // Relay the first transport through Miniflare so it stays alive on
    // the server after the client disappears, until heartbeat expiry.
    if (++connections === 1) {
      const forward = event => client.send(event.data);
      previous.addEventListener("message", forward);
      client.onMessage(data => previous.send(data));
      client.onClose(() => previous.removeEventListener("message", forward));
      return;
    }
    const backend = client.connectToServer();
    client.onMessage(data => {
      const msg = JSON.parse(data);
      if (hold && msg.type === "ping") {
        // Only intercept heartbeat frames. The page still thinks it has
        // a working link while the server no longer gets any heartbeats.
        missedPings++;
        client.send(JSON.stringify({ type: "pong", sent: msg.sent, now: Date.now() }));
      } else backend.send(data);
    });
    backend.onClose((code, reason) => {
      if (hold) expired.resolve(code);
      else void client.close({ code, reason });
    });
  });
  await host.reload();
  await button(host, "招待リンクをコピー").waitFor();
  const refusal = host.waitForResponse(r => r.url().endsWith("/ticket"));
  await host.reload();
  assert.equal((await refusal).status(), 429);
  await host.getByText(/再接続しています/).waitFor();
  // Navigate again before the retry fires. The replacement page must
  // keep the first deadline even though this one never authenticated.
  const again = host.waitForResponse(r => r.url().endsWith("/ticket"));
  await host.reload();
  assert.equal((await again).status(), 429);
  await host.getByText(/再接続しています/).waitFor();
  await button(host, "招待リンクをコピー").waitFor({ timeout: 16000 });
  await expectExpiry(previousClosed.promise);
  assert.equal(connections, 2);
  console.log("Two consecutive host reloads recovered automatically after the original socket expired.");
  hold = true;
  await visibility(host, false);
  await expectExpiry(expired.promise);
  assert.ok(missedPings > 0);
  hold = false;
  const grant = Promise.withResolvers();
  await host.route("**/ticket", async route => {
    await grant.promise;
    await route.continue();
  }, { times: 1 });
  const response = host.waitForResponse(r => r.url().endsWith("/status"));
  await visibility(host, true);
  assert.equal((await (await response).json()).view.owner, false);
  await host.getByText(/再接続しています/).waitFor();
  await host.getByText(/一時ルーム · 主催者/).waitFor();
  for (const label of ["自分も打つ", "参加して待機", "一時ルームを終了", "準備OKの人でスタート"]) {
    assert.equal(await button(host, label).count(), 0);
  }
  grant.resolve();
  await button(host, "招待リンクをコピー").waitFor();
  await button(host, "準備OKの人でスタート").waitFor();
  console.log("Host restored without a guest view before the old socket's close event.");

  // This time the first sign of expiry is a 403 on a host action.
  expired = Promise.withResolvers();
  hold = true;
  await expectExpiry(expired.promise);
  hold = false;
  const remove = button(host, "参加太郎を待機から外す");
  const rejected = host.waitForResponse(r => r.url().endsWith("/remove"));
  await remove.click();
  assert.equal((await rejected).status(), 403);
  await host.getByText(/再接続後にもう一度/).waitFor();
  await remove.waitFor();
  assert.equal(connections, 4);
  assert.doesNotMatch(await host.locator("main").innerText(), /主催者だけが操作/);
  console.log("A refused action rechecked the host role without repeating the removal.");

  return async () => {
    expired = Promise.withResolvers();
    hold = true;
    await expectExpiry(expired.promise);
    hold = false;
    const history = host.waitForResponse(r => r.url().endsWith("/history"));
    await button(host, "このルームの履歴").click();
    const response = await history;
    assert.equal(response.status(), 403);
    assert.equal((await response.json()).code, "host-recheck");
    const panel = host.getByRole("region", { name: "全体練習の履歴" });
    await panel.getByRole("button", { name: /第1回/ }).waitFor();
    assert.equal(connections, 5);
    await button(host, "このルームの履歴").click();
    console.log("History recovered through host reauthentication before the old close notification.");
  };
}

export async function delayGuestClosure(guest) {
  // Install before the guest's last reload. The HTTP response body is
  // buffered separately to exercise a transport that ignores cancellation.
  let hold = false;
  const delayed = [];
  await guest.routeWebSocket(socket, client => {
    const backend = client.connectToServer();
    backend.onMessage(data => {
      if (hold) delayed.push(() => client.send(data));
      else client.send(data);
    });
    backend.onClose((code, reason) => {
      if (hold) delayed.push(() => client.close({ code, reason }));
      else void client.close({ code, reason });
    });
  });

  return async close => {
    await guest.evaluate(() => {
      const request = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await request(...args);
        if (!response.url.endsWith("/status")) return response;
        const buffered = new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
        await new Promise(resolve => { window["release" + response.status] = resolve; });
        return buffered;
      };
    });
    await visibility(guest, false);
    await guest.locator("#live-results").waitFor({ state: "hidden" });
    await visibility(guest, true);
    await guest.waitForFunction(() => !!window.release200);
    await visibility(guest, false);
    hold = true;
    await close();
    await visibility(guest, true);
    await guest.waitForFunction(() => !!window.release410);
    await guest.evaluate(() => window.release200());
    await guest.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.doesNotMatch(await guest.locator("main").innerText(), /今回の番付|自己ベスト|このルームの履歴/);
    assert.equal(await guest.locator(".live-ranking").count(), 0);
    await guest.evaluate(() => window.release410());
    await guest.getByText("この一時ルームは終了しました").waitFor();
    assert.ok(delayed.length > 0);
    hold = false;
    for (const send of delayed) await send();
    console.log("The earlier HTTP response could not restore the closed room's results, best or history.");
  };
}
