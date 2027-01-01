// Run after npm run build. localWorker sets APP_URL independently of its random port.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { chromium } from "playwright-core";
import { assets, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const base = "http://127.0.0.1";
const read = file => readFileSync(file, "utf8");
const shell = read(assets + "/index.html");
const entry = shell.match(/<script type="module"[^>]+src="([^"]+)"/)[1];
const client = read(assets + entry);
const workerBundle = read(assets + "/../bundle/index.js");
const hub = "/practice/hyakunin-isshu";
const story = hub + "/17/story";
const pilot = JSON.parse(read("data/classics/pilot.json"));
const additions = JSON.parse(read("data/classics/ogura.json"));
for (const { id, number, segments } of [...pilot, ...additions]) {
  const longest = segments.map(s => s.reading).sort((a, b) => b.length - a.length)[0];
  assert.ok(!client.includes(id) && !client.includes(longest), "Unexpected poem in entry: " + id);
  // The Worker uses only poems 1–3 for 打鍵かるた.
  if (number > 3) assert.ok(!workerBundle.includes(id) && !workerBundle.includes(longest), "Unexpected poem in Worker: " + id);
}
const initial = client + workerBundle;
const manuscript = JSON.parse(read("data/classics/ogura-story-17/manuscript.json"));
assert.ok(!initial.includes(manuscript.segments[0].display), "Unexpected story in entry or Worker");
const files = readdirSync("data/practice").filter(file => file.endsWith(".json"));
for (const file of files) {
  const { segments } = JSON.parse(read("data/practice/" + file));
  const sample = segments.map(s => s.display).sort((a, b) => b.length - a.length)[0];
  assert.ok(!initial.includes(sample), "Unexpected manuscript in entry or Worker: " + file);
}

async function checkLiveHistory(browser, origin, path, early) {
  const tab = await browser.newPage();
  tab.setDefaultTimeout(6000);
  let hold = false;
  const gate = Promise.withResolvers();
  await tab.route("**/*", async route => {
    if (new URL(route.request().url()).origin !== origin) return route.abort();
    if (hold && route.request().resourceType() === "script") await gate.promise;
    await route.continue();
  });
  const home = tab.locator('#root a[href="/"]').first();
  const documentStart = () => tab.evaluate(() => performance.timeOrigin);
  const probe = async suppressed => {
    const request = tab.waitForRequest(r => r.url() === origin + "/api/health");
    await tab.evaluate(async () => { await fetch("/api/health"); });
    const ref = await (await request).headerValue("referer");
    assert.ok(suppressed ? ref === null : ref === origin + "/", "Unexpected referrer on probe");
  };
  await tab.goto(origin + path);
  await home.waitFor();
  const initial = await documentStart();
  await home.click();
  await tab.waitForSelector(".home-question");
  assert.equal(await documentStart(), initial);
  await probe(true); // The initial HTTP no-referrer still applies on home.
  hold = early;
  if (early) {
    await Promise.all([
      tab.waitForRequest(origin + entry),
      tab.reload({ waitUntil: "commit" }),
    ]);
    await tab.waitForSelector("#root .page-intro");
  } else {
    await tab.reload({ waitUntil: "networkidle" });
    await tab.waitForSelector(".home-question");
    await probe(false);
  }
  const reloaded = await documentStart();
  assert.notEqual(reloaded, initial);

  const requests = [];
  tab.on("request", r => requests.push(r));
  const releaseAfterBack = async () => {
    try {
      await tab.waitForFunction(p => location.pathname === p, path);
      assert.equal(await documentStart(), reloaded);
      await probe(true); // Still showing the initial HTML, before router evaluation.
    } finally {
      hold = false;
      gate.resolve();
    }
  };
  for (let visit = 0; visit < 2; visit++) {
    requests.length = 0;
    if (hold) {
      await Promise.all([tab.goBack({ waitUntil: "commit" }), releaseAfterBack()]);
    } else {
      await tab.goBack();
    }
    await tab.waitForFunction(p => location.pathname === p && document.querySelector('meta[name="robots"][content="noindex"]')
      && !document.querySelector('link[rel="canonical"]'), path);
    await home.waitFor();
    assert.equal(await documentStart(), reloaded);
    await probe(true);
    await tab.waitForLoadState("networkidle");
    assert.ok(!requests.some(r => r.resourceType() === "document"), "Unexpected document on Back");
    if (!visit && path !== "/live/broken") {
      // The malformed invitation renders inline. The two room views load lazily.
      assert.ok(requests.some(r => r.resourceType() === "script" && r.url() !== origin + entry), "Expected room import on first Back");
    }
    await Promise.all(requests.map(async r => {
      const ref = await r.headerValue("referer");
      // Chrome can report the home favicon request after the next Back.
      if (ref === origin + "/" && r.method() === "GET" &&
          (r.url() === origin + "/favicon.svg" || r.url() === origin + "/favicon.png")) return;
      assert.ok(ref === null, "Referer sent during room startup");
    }));
    // In early runs, home first preloads its two sounds here, after networkidle.
    const sounds = new Set();
    await Promise.all([
      early && !visit && tab.waitForEvent("requestfinished", r => {
        if (r.url().startsWith(origin + "/assets/") && r.url().endsWith(".wav")) sounds.add(r.url());
        return sounds.size === 2;
      }),
      tab.goForward(),
    ]);
    await tab.waitForSelector(".home-question");
    assert.equal(await documentStart(), reloaded);
    await probe(false);
    await tab.waitForLoadState("networkidle");
  }
  await tab.close();
}

const worker = localWorker();
let browser;
try {
  const { origin } = await worker.ready;
  const get = (path, method = "GET") => fetch(origin + path, { method, redirect: "manual" });
  const sitemap = await (await get("/sitemap.xml")).text();
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  assert.ok(urls.includes(base + "/"));
  assert.ok(urls.includes(base + "/practice/hyakunin-isshu"));
  assert.ok(urls.includes(base + story));
  assert.ok(urls.includes(base + hub + "/all"));
  for (let number = 1; number <= 100; number++) {
    for (const suffix of ["", "/author", "/shimonoku", "/kimariji"]) assert.ok(urls.includes(base + hub + "/" + number + suffix));
  }
  assert.ok(urls.includes(base + "/karuta"));
  assert.equal(new Set(urls).size, urls.length);
  for (const file of files) assert.ok(urls.includes(base + "/practice/long-text/" + file.slice(0, -5)));
  assert.ok((await (await get("/robots.txt")).text()).includes("Sitemap: " + base + "/sitemap.xml"));
  const pages = new Map();
  for (const url of urls) {
    const path = new URL(url).pathname;
    const res = await get(path + "?test=1");
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.ok(html.includes(`rel="canonical" href="${url}"`), path);
    assert.ok(!html.includes("noindex"), path);
    assert.equal(html.includes('id="training-preload"'), path !== "/training", path);
    const head = await get(path === "/" ? path : path + "/", "HEAD");
    assert.equal(head.status, 200, path);
    assert.equal(await head.text(), "");
    const doc = new JSDOM(html).window.document;
    const main = doc.querySelector("#root > main");
    assert.equal(main?.querySelectorAll("h1").length, 1, path);
    const description = doc.querySelector('meta[name="description"]').content;
    const heading = main.querySelector("h1").textContent;
    assert.ok(doc.title && description && heading, path);
    assert.equal(main.querySelector("p").textContent, description);
    const links = Array.from(main.querySelectorAll("a"), a => a.getAttribute("href"));
    assert.ok(links.length, path);
    for (const link of links) assert.ok(urls.includes(base + link), path + " → " + link);
    assert.equal(links.includes(story), path === hub || path === hub + "/17", path);
    if (path === story) {
      assert.ok(links.includes("/practice/hyakunin-isshu"));
      assert.equal(heading, "二本の指");
      assert.match(description, /物語で学ぶ百人一首.*第17番.*絵が動きます/);
    }
    if (path === "/" || path === "/practice/hyakunin-isshu") assert.ok(links.includes("/karuta"), path);
    if (path === "/practice" || path === "/practice/long-text") assert.ok(!links.includes("/karuta"), path);
    if (path === "/karuta") assert.ok(links.includes("/practice/hyakunin-isshu"));
    if (path === "/practice/long-text") {
      for (const file of files) assert.ok(links.includes(path + "/" + file.slice(0, -5)));
    }
    pages.set(path, { title: doc.title, description, heading });
    doc.defaultView.close();
  }
  const missingPages = ["/missing", "/practice/long-text/missing", hub + "/18/story", hub + "/017", hub + "/0", hub + "/101", hub + "/17/ate", story + "/extra",
    "/guide/unknown", "/guide/start...", "/guide/lab.v2"];
  for (const path of [...missingPages, "/assets/missing.js", "/missing.png", "/missing.js", "/missing.html"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    const body = await res.text();
    assert.doesNotMatch(body, /og:|twitter:|canonical/);
    if (missingPages.includes(path)) {
      const head = await get(path, "HEAD");
      assert.equal(head.status, 404, path);
      assert.equal(head.headers.get("x-robots-tag"), "noindex");
      assert.equal(await head.text(), "");
      assert.match(res.headers.get("content-type"), /^text\/html/);
      assert.equal(res.headers.get("x-robots-tag"), "noindex");
      assert.match(body, /ページが見つかりません.*<a href="\/">トップへ戻る<\/a>/s);
    }
  }
  for (const path of ["/live", "/live/invalid", "/login", "/dashboard/tournaments", "/tournaments/join"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal((await get("/quantum")).status, 301);
  assert.equal((await get("/api/health")).status, 200);
  assert.match((await get("/favicon.png")).headers.get("content-type"), /^image\/png/);
  console.log("HTTP checks passed for", urls.length, "canonical URLs");

  browser = await chromium.launch({ channel: "chrome" });
  await migrateTestDatabase(await worker.getD1Database("DB"));
  for (const path of ["/live", "/live/broken", "/live/" + "A".repeat(22)]) {
    for (const early of [false, true]) {
      // Playwright navigation errors can include the invitation URL.
      await checkLiveHistory(browser, origin, path, early).catch(error => {
        if (error instanceof assert.AssertionError) throw error;
        throw Error("Chrome room history check failed (early=" + early + ", " + error.name + ")");
      });
    }
  }
  console.log("Chrome room history checks passed");
  // Check the actual built shell as well as the source fixture used by Vitest.
  {
    const doc = new JSDOM(await (await get("/")).text()).window.document;
    const policy = doc.head.querySelectorAll('meta[name="referrer"]');
    assert.equal(policy.length, 1);
    assert.equal(policy[0].content, "no-referrer");
    assert.equal(doc.head.querySelector("meta[charset]").nextElementSibling, policy[0]);
    assert.equal(doc.head.querySelector('script, link, meta[name="referrer"]'), policy[0]);
  }
  const noJS = await browser.newPage({ javaScriptEnabled: false });
  await noJS.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  for (const [path, { heading }] of pages) {
    await noJS.goto(origin + path);
    assert.equal(await noJS.locator("h1").innerText(), heading, path);
    assert.ok(await noJS.locator("nav a").first().isVisible(), path);
  }
  const checkLines = async (locator, expected, allowSingleLine = false) => {
    const lines = await locator.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const rows = [];
      let bottom = -Infinity;
      for (let node; (node = walker.nextNode());) {
        for (let i = 0; i < node.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          if (rect.top >= bottom) rows.push("");
          rows[rows.length - 1] += node.data[i];
          bottom = rect.bottom;
        }
      }
      return rows;
    });
    assert.deepEqual(lines, allowSingleLine && lines.length === 1 ? [expected.join("")] : expected);
  };
  const question = ["60秒タイピング、", "何問打てる？"];
  await noJS.goto(origin);
  for (const width of [320, 390]) {
    await noJS.setViewportSize({ width, height: 568 });
    await checkLines(noJS.locator("h1"), question, true);
  }
  await noJS.close();
  console.log("Chrome without JS passed for", pages.size, "pages");
  const page = await browser.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const checkPage = async path => {
    const { heading, description, title } = pages.get(path);
    await page.waitForSelector("#root > .page-intro", { state: "detached", timeout: 5000 });
    await page.waitForSelector("h1", { timeout: 5000 });
    assert.equal(await page.locator("h1").count(), 1, path);
    assert.equal((await page.locator("h1").textContent()).trim(), heading, path);
    assert.equal(await page.locator('meta[name="description"]').getAttribute("content"), description, path);
    if (path === "/training") {
      const header = await page.locator("header:has(h1)").textContent();
      assert.ok(!header.includes(description), "Training header repeats the search description");
    }
    assert.equal((await page.title()).replace(/ *\| */g, "｜"), title, path);
  };
  for (const path of ["/training", "/practice", hub, hub + "/17", hub + "/all", story, "/karuta", "/guide/start", "/guide/room", "/"]) {
    await page.goto(origin + path);
    await checkPage(path);
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 568 });
    await page.waitForSelector(".home-start[data-courses-first]", { timeout: 5000 });
    for (const size of ["100%", "150%", "200%"]) {
      await page.evaluate(size => {
        document.documentElement.style.fontSize = size;
        const h1 = document.querySelector(".home-question");
        const intro = document.querySelector(".home-definition");
        const image = document.querySelector(".home-picture").getBoundingClientRect();
        const box = h1.getBoundingClientRect();
        if (intro.getBoundingClientRect().bottom > box.top || box.right > image.left ||
            [intro, h1].some(el => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) ||
            document.documentElement.scrollWidth > innerWidth) throw Error("Home layout overflow at " + innerWidth + "px " + size);
      }, size);
      if (size === "100%") {
        await checkLines(page.locator(".home-question"), question);
        await checkLines(page.locator(".home-definition"), ["打鍵部は、ひとりでもチームでも楽しめる", "タイピング練習サイトです。"]);
      }
      console.log("Home layout passed", width, size);
    }
  }
  await page.goto(origin + "/live");
  await page.waitForSelector("#root > *");
  for (const [path, canonical] of [
    ["/practice/?test=1", "/practice"], ["/practice/hyakunin-isshu/", "/practice/hyakunin-isshu"],
    [story + "/", story],
    ...["/17", "/17/author", "/17/shimonoku", "/17/kimariji", "/all"].map(s => [hub + s + "/", hub + s]),
    ["/karuta/", "/karuta"],
    ["/guide/start", "/guide/start"], ["/guide/room", "/guide/room"], ["/training/", "/training"],
    ["/live", ""], ["/demo", "/"], ["/login", ""], ["/", "/"],
  ]) {
    await page.evaluate(path => {
      history.pushState({}, "", path);
      dispatchEvent(new PopStateEvent("popstate"));
    }, path);
    await page.waitForFunction(expected => {
      const links = document.querySelectorAll('link[rel="canonical"]');
      const robots = document.querySelectorAll('meta[name="robots"]');
      return expected ? links.length === 1 && links[0].href === expected && !robots.length
        : !links.length && robots.length === 1 && robots[0].content === "noindex";
    }, canonical && base + canonical, { timeout: 5000 });
    if (canonical) await checkPage(canonical);
  }
  console.log("Chrome SPA checks passed");
} finally {
  await browser?.close();
  await worker.dispose();
}
