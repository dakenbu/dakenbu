// Run after npm run build. localWorker sets APP_URL independently of its random port.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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
  for (const url of urls) {
    const path = new URL(url).pathname;
    const res = await get(path + "?test=1");
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.ok(html.includes(`rel="canonical" href="${url}"`), path);
    assert.ok(!html.includes("noindex"), path);
    assert.equal(html.includes('id="training-preload"'), path !== "/training", path);
    assert.equal((await get(path === "/" ? path : path + "/", "HEAD")).status, 200, path);
  }
  for (const path of ["/missing", "/practice/long-text/missing", "/assets/missing.js", "/missing.png", "/guide/unknown"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(await res.text(), /og:|twitter:|canonical/);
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
  const page = await browser.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + "/live");
  await page.waitForSelector("#root > *");
  for (const [path, canonical] of [["/practice/?test=1", "/practice"], ["/live", ""], ["/demo", "/"], ["/login", ""], ["/", "/"]]) {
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
  }
  console.log("Chrome SPA checks passed");
} finally {
  await browser?.close();
  await worker.dispose();
}
