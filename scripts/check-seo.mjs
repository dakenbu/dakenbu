// Run after npm run build. localWorker sets APP_URL independently of its random port.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { chromium } from "playwright-core";
import { assets, localWorker } from "./local-worker.mjs";

const base = "http://127.0.0.1";
const read = file => readFileSync(file, "utf8");
const shell = read(assets + "/index.html");
const entry = shell.match(/<script type="module"[^>]+src="([^"]+)"/)[1];
const initial = read(assets + entry) + read(assets + "/../bundle/index.js");
const files = readdirSync("data/practice").filter(file => file.endsWith(".json"));
for (const file of files) {
  const { segments } = JSON.parse(read("data/practice/" + file));
  const sample = segments.map(s => s.display).sort((a, b) => b.length - a.length)[0];
  assert.ok(!initial.includes(sample), "Unexpected manuscript in entry or Worker: " + file);
}

const worker = localWorker();
let browser;
try {
  const { origin } = await worker.ready;
  const get = (path, method = "GET") => fetch(origin + path, { method, redirect: "manual" });
  const sitemap = await (await get("/sitemap.xml")).text();
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  assert.ok(urls.includes(base + "/"));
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
    if (path === "/practice/long-text") {
      for (const file of files) assert.ok(links.includes(path + "/" + file.slice(0, -5)));
    }
    pages.set(path, { title: doc.title, description, heading });
    doc.defaultView.close();
  }
  const missingPages = ["/missing", "/practice/long-text/missing", "/guide/unknown", "/guide/start...", "/guide/lab.v2"];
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
    assert.equal((await page.title()).replace(/ *\| */g, "｜"), title, path);
  };
  for (const path of ["/training", "/practice", "/guide/start", "/guide/room", "/"]) {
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
  for (const [path, canonical] of [["/practice/?test=1", "/practice"], ["/guide/start", "/guide/start"], ["/guide/room", "/guide/room"], ["/training/", "/training"], ["/live", ""], ["/demo", "/"], ["/login", ""], ["/", "/"]]) {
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
