// A tiny independent Worker keeps this regression check off the app's clock.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { Miniflare } from "miniflare";
import { matchBrowser } from "./live-browser.mjs";

test("the live browser admits only the test Worker and can submit without Playwright", async t => {
  let connections = 0;
  const other = createServer(socket => { connections++; socket.destroy(); });
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  const blocked = "http://127.0.0.1:" + other.address().port;
  const contents = `export default {
    fetch(request) {
      if (new URL(request.url).pathname === "/redirect") return Response.redirect("${blocked}");
      return new Response("ok", { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
    }
  }`;
  const mf = new Miniflare({
    host: "127.0.0.1", port: 0, enableDevRegistry: false, telemetry: { enabled: false }, logRequests: false,
    workers: [{ config: {
      name: "live-browser-check", compatibilityDate: "2026-06-01",
      manifest: { mainModule: "index.js", modulesRoot: process.cwd(), modules: { "index.js": { type: "esm", contents } } },
    } }],
  });
  t.after(() => mf.dispose());
  const { origin } = await mf.ready;
  const browser = await matchBrowser(origin);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin);

  await t.test("a second loopback port receives no HTTP, redirect or WebSocket traffic", async () => {
    const reached = await page.evaluate(async url => {
      const get = path => fetch(path, { mode: "no-cors" }).then(() => true, () => false);
      const socket = new Promise(resolve => {
        const ws = new WebSocket(url.replace("http:", "ws:"));
        ws.onopen = () => resolve(true);
        ws.onerror = () => resolve(false);
      });
      return Promise.all([get(url), get("/redirect"), socket]);
    }, blocked);
    assert.deepEqual(reached, [false, false, false]);
    assert.equal(connections, 0);
  });

  await t.test("a POST starts and finishes while the Node controller is paused", async () => {
    await page.evaluate(() => {
      window.submission = new Promise(resolve => setTimeout(async () => {
        const start = Date.now();
        try {
          const response = await fetch("/scores", { method: "POST", signal: AbortSignal.timeout(1250) });
          resolve({ start, body: await response.text(), end: Date.now() });
        } catch (error) {
          resolve({ error: error.name });
        }
      }, 200));
    });
    // Block only this test process. Chromium and workerd have their own clocks.
    const paused = Date.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1600);
    const resumed = Date.now();
    const result = await page.evaluate(() => window.submission);
    assert.equal(result.body, "ok", result.error);
    assert.ok(result.start >= paused && result.end < resumed, "POST did not occur during the pause");
  });
});
