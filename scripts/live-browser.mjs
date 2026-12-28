// Keep ordinary game traffic off the Playwright control channel. Even a route
// for an unrelated URL makes Chromium pause every HTTP request for interception.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { chromium, webkit } from "playwright-core";

// A controller stall and a slow room look similar in a locator timeout.
// Keep just one probe outstanding and report Node timer gaps separately.
async function watchController(browser) {
  const session = await browser.newBrowserCDPSession();
  const interval = 500;
  let last = performance.now();
  let pending = false;
  const timer = setInterval(async () => {
    const start = performance.now();
    const drift = start - last - interval;
    last = start;
    if (drift >= 1000) console.warn(new Date().toISOString(), "Node timer delay (ms)", Math.round(drift));
    if (pending) return;
    pending = true;
    try {
      await session.send("Browser.getVersion");
      const elapsed = performance.now() - start;
      if (elapsed >= 1000) console.warn(new Date().toISOString(), "Chrome control round trip (ms)", Math.round(elapsed));
    } catch {
      clearInterval(timer);
    } finally {
      pending = false;
    }
  }, interval);
  timer.unref();
  browser.once("disconnected", () => clearInterval(timer));
}

export async function launchLiveChrome(origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  // Chromium normally bypasses proxies for *all* loopback ports. Remove that
  // exemption before allowing just this Worker's HTTP and WebSocket endpoints.
  const deny = createServer(socket => socket.destroy());
  deny.listen(0, "127.0.0.1");
  await once(deny, "listening");
  deny.unref();
  let browser;
  try {
    browser = await chromium.launch({
      channel: "chrome",
      args: [
        "--proxy-server=http://127.0.0.1:" + deny.address().port,
        "--proxy-bypass-list=<-loopback>;" + origin + ";" + origin.replace("http:", "ws:"),
      ],
    });
    await watchController(browser);
    browser.once("disconnected", () => deny.close());
    return browser;
  } catch (error) {
    deny.close();
    await browser?.close();
    throw error;
  }
}

export async function matchBrowser(origin, useWebKit = false) {
  const browser = useWebKit ? await webkit.launch() : await launchLiveChrome(origin);
  return {
    version: () => browser.version(),
    close: () => browser.close(),
    async newPage(options) {
      const page = await browser.newPage({ ...options, serviceWorkers: "block" });
      if (useWebKit) {
        await page.context().route("**/*", route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      }
      return page;
    },
  };
}
