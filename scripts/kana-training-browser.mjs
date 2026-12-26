import assert from "node:assert/strict";
import { after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { compileKanaTraining } from "./kana-training.ts";
import { kanaVersion } from "./kana-training-revisions.ts";
import data from "../data/kana-training.json" with { type: "json" };
import { strokes } from "../src/shared/kana-training.ts";
import { trainingVersion } from "./training-revisions.ts";
import { compileTrainingCourse } from "../src/shared/training-course.ts";
import definition from "../data/training.json" with { type: "json" };

const roman = compileTrainingCourse(definition, readFileSync("data/training.csv", "utf8"));
const course = compileKanaTraining(data);
const version = kanaVersion(course);
const currentVersions = { version: trainingVersion(roman), kanaVersion: version };
const tasks = course.flatMap(stage => stage.exam ? [...stage.lessons, stage.exam] : stage.lessons);
const storage = "dakenbu_training_jis_kana_v1";
const methodKey = "dakenbu_training_method_v1";
const assets = ".cloudflare/output/v1/workers/default/assets";
// The browser can request any of the page icons after the list has opened.
const isStaticAsset = path => path.startsWith("/assets/") ||
  ["/favicon.svg", "/favicon.png", "/apple-touch-icon.png"].includes(path);
const engine = process.env.KANA_TEST_BROWSER ?? "chrome";
assert.ok(["chrome", "webkit", "firefox"].includes(engine), "KANA_TEST_BROWSER には chrome、webkit、firefox を指定します");
const browser = engine === "chrome" ? await chromium.launch({ channel: "chrome" })
  : await (engine === "webkit" ? webkit : firefox).launch();
after(() => browser.close());

function progress(stage = 0, patch = {}) {
  const completed = stage > 0 ? { "jk-trial": { revision: 1, misses: 0 } } : {};
  const exams = Object.fromEntries(course.slice(1, stage).map(s => [s.exam.id, ["solo"]]));
  return { generation: 0, completed, exams, dismissed: {}, resume: null, guide: true, cheer: false, ...patch };
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const board = page => page.locator(".kana-practice .kana-board");
const task = (page, id) => page.locator(".drill-item[data-task='" + id + "'], [data-entry=exam][data-task='" + id + "']");
const saved = (page, key = storage) => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
async function savedPass(page, exam, count, key = storage) {
  await page.waitForFunction(([k, id, n]) =>
    JSON.parse(localStorage.getItem(k))?.exams[id]?.length >= n, [key, exam, count]);
  return saved(page, key);
}
const active = page => page.locator(".kana-practice .kana-board[data-active=true]:focus").waitFor();
const correct = async page => Number(await page.locator(".kana-course progress").getAttribute("value"));
const switchKana = async page => {
  await button(page, "かな入力（JIS）").click();
  await page.locator(".kana-intro").waitFor();
};

// Observe the restored choice before any click can mask a reset.
async function checkList(page, method = "kana") {
  const kana = method === "kana";
  assert.equal(await button(page, "かな入力（JIS）").getAttribute("aria-pressed"), String(kana));
  assert.equal(await button(page, "英字・ローマ字").getAttribute("aria-pressed"), String(!kana));
  const romanGrade = '.drill-grade[id^="stage-"]';
  await page.locator(kana ? ".kana-intro" : romanGrade).first().waitFor();
  assert.equal(await page.locator(kana ? romanGrade : ".kana-course").count(), 0);
  assert.equal(await page.locator(".kana-practice, .kana-score, .drill-spelling, #training-result").count(), 0);
}

async function checkStamps(page, stage, types, locked = false) {
  const group = page.locator("#kana-stage-" + stage);
  assert.equal(await group.getAttribute("data-locked"), locked ? "true" : null);
  if (!locked) await group.getByText("0 / " + course[stage].lessons.length + " 課題", { exact: true }).waitFor();
  assert.equal(await group.locator('.drill-item:not([data-entry="new"])').count(), 0);
  assert.equal(await group.getByText("練習済み", { exact: true }).count(), 0);
  const stamps = group.getByText(/^合格（ガイド(あり|なし)）$/);
  const expected = types.map(type => "合格（ガイド" + type + "）");
  for (const name of expected) await group.getByText(name, { exact: true }).waitFor();
  assert.deepEqual((await stamps.allInnerTexts()).sort(), expected.sort());
}

async function visit(t, { initial, width = 1152, height = 900, init, opener, context = opener?.context(), room } = {}) {
  if (!context) {
    context = await browser.newContext({ viewport: { width, height }, locale: "ja-JP", serviceWorkers: "block" });
    t.after(() => context.close());
  }
  // A tab with an opener inherits a copy of sessionStorage. Keep the
  // first navigation local and intercepted just like a fresh tab.
  const popup = opener?.waitForEvent("popup");
  if (opener) await opener.evaluate(() => { window.open("about:blank"); });
  const page = await (popup ?? context.newPage());
  page.setDefaultTimeout(15000);
  const errors = [], requests = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => requests.push([req.method(), new URL(req.url()).pathname, req.postData(), req.url(), req]));
  await page.addInitScript(() => {
    window.versionRequests = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      const address = resource instanceof Request ? resource.url : resource;
      if (new URL(address, location.href).pathname === "/api/training/version") {
        const r = new Request(resource, options);
        window.versionRequests.push([r.url, r.method, r.credentials, r.cache, r.referrerPolicy, r.redirect, [...r.headers.keys()]]);
      }
      return fetch(resource, options);
    };
  });
  t.after(() => assert.deepEqual(errors, []));
  if (initial) await page.addInitScript(([k, p]) => {
    if (sessionStorage.getItem("seeded:" + k)) return;
    sessionStorage.setItem("seeded:" + k, "1");
    if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(p));
  }, [storage, initial]);
  if (init) await page.addInitScript(init);
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "http://localhost") return route.abort();
    if (pathname === "/api/training/version") return route.fulfill({ json: currentVersions });
    if (pathname === "/api/auth/me") return route.fulfill({ json: { user: null } });
    if (pathname === "/api/demo/packs") return route.fulfill({ json: { packs: [] } });
    if (room && pathname.startsWith("/api/r/")) return room(route, pathname);
    if (route.request().isNavigationRequest()) return route.fulfill({ path: join(assets, "index.html") });
    if (isStaticAsset(pathname)) return route.fulfill({ path: join(assets, pathname) });
    return route.abort();
  });
  page.requestsSeen = requests;
  await page.goto("http://localhost" + (room ? "/r/lab" : "") + "/training");
  return page;
}

async function start(page, id) {
  await task(page, id).click();
  await active(page);
}

async function backFromTab(page) {
  // On macOS, Tab can skip all buttons and move into browser chrome.
  const inactive = await page.evaluate(() => !document.hasFocus());
  await board(page).focus();
  if (inactive) {
    assert.equal(await board(page).getAttribute("data-active"), "false");
    await button(page, "再開").click();
  }
  await active(page);
}

async function send(page, keys) {
  await board(page).evaluate((el, strokes) => {
    for (const { code, shift, label } of strokes) {
      el.dispatchEvent(new KeyboardEvent("keydown", {
        key: label, code, shiftKey: shift, bubbles: true, cancelable: true,
      }));
    }
  }, keys);
}

const shot = async (page, name) => {
  if (process.env.KANA_SCREENSHOTS) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.KANA_SCREENSHOTS, name + ".png") });
  }
};

function interception() {
  const { resolve, promise } = Promise.withResolvers();
  return {
    resolve,
    get promise() {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("通信が15秒以内に始まりませんでした")), 15_000);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    },
  };
}

const painted = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function received(page, route) {
  const response = await route.request().response();
  assert.ok(response, "保留していた要求に応答が届きませんでした");
  await response.finished();
  await painted(page);
}

async function releaseVersion(page, route) {
  await route.fulfill({ json: currentVersions });
  await received(page, route);
}

async function checkTraffic(page, startIndex, { opening = false, roomJoin } = {}) {
  await painted(page);
  const urls = page.requestsSeen.slice(startIndex);
  const endpoint = "http://localhost/api/training/version";
  const startup = new Set();
  const joins = [];
  if (opening) {
    startup.add("http://localhost/api/auth/me");
    startup.add(await page.locator("#webfonts").evaluate(el => el.href));
    startup.add("http://localhost" + (roomJoin ? "/r/lab/training" : "/training"));
    if (roomJoin) startup.add("http://localhost/api/r/lab");
  }
  assert.ok(urls.some(([, , , url]) => url === endpoint));
  for (const [method, path, body, url] of urls) {
    if (roomJoin && url === "http://localhost/api/r/lab/join") {
      assert.equal(method, "POST");
      joins.push(JSON.parse(body));
      continue;
    }
    assert.equal(method, "GET", url);
    assert.equal(body, null);
    if (url !== endpoint && !startup.has(url)) {
      assert.ok(isStaticAsset(path), url);
      assert.equal(url, "http://localhost" + path);
    }
  }
  assert.deepEqual(joins, roomJoin ? [roomJoin] : []);
  const checks = await page.evaluate(() => window.versionRequests);
  // The fetch wrapper starts over on reload. Compare it with the actual
  // requests for this document, including those before startIndex.
  const documentStart = page.requestsSeen.findLastIndex(([, , , , req]) => req.isNavigationRequest());
  assert.ok(documentStart >= 0);
  const actual = page.requestsSeen.slice(documentStart).filter(([, , , url]) => url === endpoint);
  assert.equal(checks.length, actual.length);
  // These visits have a single foreground list, no lesson or focus change.
  if (opening) assert.equal(actual.length, 1);
  // The application supplies no headers. Check both the caller and the
  // actual network request, including any requests outside the fetch wrapper.
  const automatic = new Set(["accept", "accept-encoding", "accept-language", "cache-control", "connection", "host",
    "pragma", "priority", "user-agent", "upgrade-insecure-requests"]);
  for (const request of checks) assert.deepEqual(request, [endpoint, "GET", "omit", "no-store", "no-referrer", "error", []]);
  for (const [, , , , request] of actual) {
    const headers = await request.allHeaders();
    for (const name of Object.keys(headers))
      assert.ok(automatic.has(name) || /^sec-(ch-ua|fetch-)/.test(name), "版確認に予期しないヘッダー " + name);
  }
}

const gatePath = "**/api/training/version";
async function nextVersion(page) {
  // Let the list's mount/focus check go through before holding a start.
  await painted(page);
  const pending = interception();
  await page.route(gatePath, pending.resolve, { times: 1 });
  return { get intercepted() { return pending.promise; } };
}

const leave = async page => {
  await button(page, "中断して一覧へ").click();
  await page.locator(".kana-intro").waitFor();
};
const exitSummary = async page => {
  await button(page, "練習一覧へ").click();
  await page.locator(".kana-intro").waitFor();
};
const reading = async page => {
  const shown = await page.locator(".kana-reading").textContent();
  assert.ok(!shown.includes(" "), "空白は ␣ で表示する");
  return shown.replaceAll("␣", " ");
};
const nextQuestion = page => page.locator(".kana-next").evaluate(el => ({
  visible: Array.from(el.querySelectorAll('[aria-hidden="true"]'), s => s.innerText),
  spoken: el.querySelector(".sr-only")?.textContent,
}));
function checkNext(actual, word) {
  const pair = word && word.display !== word.reading;
  const visible = word ? pair ? [word.display, "（" + word.reading + "）"] : [word.reading] : [];
  const text = pair ? word.display + "　" + word.reading : word?.reading;
  assert.deepEqual(actual, { visible: visible.map(s => s.replaceAll(" ", "␣")), spoken: text?.replaceAll(" ", " 空白 ") });
}

function checkExam(stage, words, round = 0) {
  const sorted = values => [...values].sort();
  const left = "はしとちきいかすたこさつひてそ", right = "まのりれくんらるなみにもめねせ";
  const strip = (s, n) => (s + s).slice(round % s.length, round % s.length + n);
  const roster = [
    "はしとちまのりれ".repeat(5), "はしとちきまのりれく".repeat(4),
    left + right + strip(left.slice(5), 5) + strip(right.slice(5), 5),
    left + "あうえぬふろへほおーやむよわけゆ" + strip(right, 9),
  ];
  if (stage <= 4) {
    assert.ok(words.every(w => w.length === 5));
    assert.deepEqual(sorted(words.join("")), sorted(roster[stage - 1]));
    assert.doesNotMatch(words.join(""), /(.)\1\1/u);
  } else {
    // Compare the displayed questions against the source, without using
    // the compiled exam or the app's shuffle to generate expectations.
    const bank = data[stage].exam.words.map(w => typeof w === "string" ? w : w[1]);
    assert.deepEqual(sorted(words), sorted(bank));
  }
}

async function finish(page, count, from = 0, stage = 0) {
  const words = [];
  for (let i = from; i < count; i++) {
    const value = await reading(page);
    if (stage >= 5) {
      const source = data[stage].exam.words.find(w => (typeof w === "string" ? w : w[1]) === value);
      assert.ok(source);
      const display = await page.locator(".kana-display").evaluateAll(els => els[0]?.innerText);
      assert.equal(display, typeof source === "string" ? undefined : source[0].replaceAll(" ", "␣"));
    }
    words.push(value);
    const next = await nextQuestion(page);
    await send(page, strokes(value));
    if (i + 1 < count) {
      const upcoming = await reading(page);
      const display = await page.locator(".kana-display").evaluateAll(els => els[0]?.innerText.replaceAll("␣", " "));
      checkNext(next, { reading: upcoming, display: display ?? upcoming });
    } else checkNext(next, undefined);
  }
  await page.locator(".kana-score").waitFor();
  return words;
}

export {
  methodKey, checkList,
  course, version, currentVersions, checkStamps, tasks, storage, browser, progress, button, board, task, saved, savedPass, active, correct, switchKana,
  visit, start, backFromTab, send, shot, gatePath, nextVersion, leave, exitSummary, reading, nextQuestion,
  checkNext, checkExam, finish, painted, received, releaseVersion, checkTraffic, interception,
};
