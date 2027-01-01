import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import catalog from "virtual:practice-index";
import { CHALLENGES, CHALLENGE_IDS } from "../../shared/challenges";
import { fixedPages } from "../../shared/page-routes";
import { publicPaths } from "../../shared/seo";
import worker from "../index";
import type { AppBindings } from "./env";

const origin = "https://preview.example";
const shell = readFileSync("index.html", "utf8");
const privateFixed = ["/dashboard", "/dashboard/tournaments", "/tournaments/join", "/login", "/verify-email", "/live"];
const paths = [
  "/", ...fixedPages.filter(p => !privateFixed.includes(p) && p !== "/demo"),
  "/practice/hyakunin-isshu/all",
  ...Array.from({ length: 100 }, (_, i) => ["", "/author", "/shimonoku", "/kimariji"]
    .map(suffix => `/practice/hyakunin-isshu/${i + 1}${suffix}`)).flat(),
  ...CHALLENGE_IDS.map(id => CHALLENGES[id].path),
  ...catalog.passage.map(({ id }) => "/practice/long-text/" + id),
];

it("lists published long-text paths in manuscript filename order", () => {
  const prefix = "/practice/long-text/";
  const files = Object.keys(import.meta.glob("../../../data/practice/*.json"));
  expect([...publicPaths].filter(path => path.startsWith(prefix)))
    .toEqual(files.map(file => prefix + file.slice(file.lastIndexOf("/") + 1, -5)));
});

function request(path: string, method = "GET", APP_URL = "", fetch = async () => new Response(shell)) {
  return worker.fetch(new Request(origin + path + "?token=private-value", { method }),
    { APP_URL, ASSETS: { fetch } } as unknown as AppBindings);
}

function expectStartupPolicy(html: string) {
  expect(html.match(/name="referrer"/g)).toHaveLength(1);
  expect(html.split(/<(?:script|link)\b/i)[0]).toMatch(
    /<meta charset="UTF-8"[^>]*>\s*<meta name="referrer" content="no-referrer"/,
  );
}

it("keeps an asset's HTTP no-referrer even on a public path", async () => {
  const res = await request("/", "GET", "", async () => new Response(shell, {
    headers: { "Referrer-Policy": "no-referrer" },
  }));
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await res.text()).not.toContain('name="referrer"');
});

it("preserves the default HTTP policy and drops stale asset metadata", async () => {
  const res = await request("/", "GET", "", async () => new Response(shell, { headers: {
    "Referrer-Policy": "strict-origin-when-cross-origin", ETag: '"old"', "Content-Length": String(Buffer.byteLength(shell)),
  } }));
  expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  expect(res.headers.has("etag")).toBe(false);
  expect(res.headers.has("content-length")).toBe(false);
  expectStartupPolicy(await res.text());
});

it.each([
  ["/training", /F と J.*初心者向けのタイピング練習.*ホームポジション.*ローマ字入力.*JISかな入力/],
  ["/practice", /タイピングの正確さと持久力.*自分のペース.*時間を決めて/],
  ["/guide/start", /チームでタイピングを練習.*毎週の最高得点.*登録が必要なのはルームを作る人だけ/],
  ["/guide/room", /タイピングの全体練習やチーム対戦.*交流戦の打鍵リレー.*個人戦の打鍵杯.*大会の運営/],
  ["/practice/long-text", /教養編・学部編・専門編.*時間制限なし.*タイピング練習/],
  ["/practice/hyakunin-isshu", /小倉百人一首の全100首.*ローマ字入力.*JISかな入力.*タイピング練習.*縦書きと横書き.*下の句や作者/],
  ["/practice/hyakunin-isshu/17/story", /物語で学ぶ百人一首.*第17番.*ローマ字で打つと絵が動きます/],
  ["/karuta", /第1〜3番.*2人対戦.*上の句.*下の句をローマ字で.*札/],
  ["/practice/endurance", /3分・5分・10分.*タイピングのペースと正確率/],
  ["/practice/overtime", /30秒.*タイピング練習.*正確に打つほど持ち時間を延ばせます/],
] as const)("explains the typing activity at %s", async (path, purpose) => {
  const html = await (await request(path)).text();
  const description = html.match(/name="description"\s+content="([^"]+)"/)?.[1];
  expect(description).toMatch(purpose);
  expect(html).toContain(`<p>${description}</p>`);
  if (path === "/guide/start") expect(description).not.toContain("ニックネーム");
  if (path === "/practice") expect(description).not.toMatch(/長文打ち|百人一首|耐久練習|延長戦/);
});

it.each([
  ["/practice/long-text", "長文打ち", "教養編・学部編・専門編から文章を選び、時間制限なしで最後まで打つタイピング練習です。"],
  ["/practice/hyakunin-isshu", "百人一首", "小倉百人一首の全100首をローマ字入力かJISかな入力で打つタイピング練習です。縦書きと横書きを切り替えて、下の句や作者を当てられます。"],
  ["/practice/hyakunin-isshu/17/story", "二本の指", "物語で学ぶ百人一首　第17番。物語を読み進め、ローマ字で打つと絵が動きます。"],
  ["/karuta", "打鍵かるた", "小倉百人一首の第1〜3番を使う2人対戦です。上の句を読んで、下の句をローマ字で先に正しく打つと札を取れます。"],
])("uses one canonical URL and introduction for both spellings of %s", async (path, title, description) => {
  for (const url of [path, path + "/"]) {
    const res = await request(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<title>${title}｜打鍵部</title>`);
    expect(html).toContain(`rel="canonical" href="${origin}${path}"`);
    expect(html.match(/name="description"\s+content="([^"]+)"/)?.[1]).toBe(description);
    expect(html).toContain(`<h1>${title}</h1><p>${description}</p>`);
    expect(html).not.toMatch(/noindex|private-value/);
  }
});

it("uses the home copy for search and keeps the demo share card separate", async () => {
  const home = "打鍵部は、ひとりでもチームでも楽しめるタイピング練習サイトです。登録なしで60秒の腕試し。基礎練習や長文打ち、耐久練習に無料で取り組めます。研究室や職場での全体練習にも使えます。";
  for (const path of ["/", "/demo"]) {
    const html = await (await request(path)).text();
    const share = path === "/"
      ? "60秒で何問打てる？ 日常のことばや物理あるあるに登録なしで挑戦。研究室や職場の仲間と毎週の最高得点も競えます。"
      : "ログイン不要。お題を選んで、60秒で何語打てるか試してみよう。";
    expect(html.match(/name="description"\s+content="([^"]+)"/)?.[1]).toBe(home);
    expect(html).toContain(`</h1><p>${home}</p>`);
    expect(html.match(/property="og:description"\s+content="([^"]+)"/)?.[1]).toBe(share);
    expect(html.match(/name="twitter:description"\s+content="([^"]+)"/)?.[1]).toBe(share);
  }
});

it.each(["", "https://typing.example/"])("publishes only canonical URLs with APP_URL=%s", async appUrl => {
  const base = appUrl.slice(0, -1) || origin;
  const robots = await request("/robots.txt", "GET", appUrl);
  expect(robots.headers.get("content-type")).toMatch(/^text\/plain/);
  expect(await robots.text()).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`);
  const sitemap = await request("/sitemap.xml", "GET", appUrl);
  expect(sitemap.headers.get("content-type")).toMatch(/^application\/xml/);
  const xml = await sitemap.text();
  expect(xml).not.toContain("private-value");
  expect(Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]).sort())
    .toEqual(paths.map(p => base + p).sort());
  for (const path of [...paths, "/demo"]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await request(path === "/" ? path : path + "/", method, appUrl);
      expect(res.status, path).toBe(200);
      expect(res.headers.has("x-robots-tag")).toBe(false);
      const html = await res.text();
      if (method === "HEAD") expect(html).toBe("");
      else {
        expect(res.headers.has("referrer-policy")).toBe(false);
        expectStartupPolicy(html);
        expect(html).toContain(`rel="canonical" href="${base}${path === "/demo" ? "/" : path}"`);
        expect(html).toContain(`property="og:url" content="${base}${path}"`);
        expect(html).not.toMatch(/noindex|private-value/);
        expect(html.match(/<h1>.+?<\/h1>/g)).toHaveLength(1);
        expect(html).toMatch(/<p>[^<]+<\/p>/);
        const links = Array.from(html.matchAll(/<a href="([^"]+)"/g), m => m[1]);
        expect(links.length).toBeGreaterThan(0);
        for (const href of links) expect(paths).toContain(href);
        if (path === "/practice/long-text") {
          for (const { id } of catalog.passage) expect(links).toContain(path + "/" + id);
        }
        if (path === "/" || path === "/demo") expect(html).toContain("<h1><span>60秒タイピング、</span><span>何問打てる？</span></h1>");
      }
    }
  }
});

it.each([...privateFixed, "/live/", "/live/" + "A".repeat(22), "/live/broken", "/r/lab", "/r/lab/training", "/r/lab/live", "/r/lab/ranking",
  "/dashboard/rooms/abc", "/dashboard/tournaments/broken", "/tournaments/join/broken"])("excludes %s", async path => {
  for (const method of ["GET", "HEAD"]) {
    const res = await request(path, method);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const html = await res.text();
    if (method === "GET") expect(html).toContain('name="robots" content="noindex"');
    else expect(html).toBe("");
    if (/^\/(live|login|dashboard\/tournaments|tournaments\/join)(\/|$)/.test(path)) {
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(html).not.toContain('name="referrer"');
    } else {
      expect(res.headers.has("referrer-policy")).toBe(false);
      if (method === "GET") expectStartupPolicy(html);
    }
    expect(html).not.toMatch(/canonical|private-value|broken|<h1>/);
  }
});

it.each(["/unknown", "/practice/long-text/missing", "/open/missing", "/missing.png", "/r/test/unknown",
  "/practice/hyakunin-isshu/0", "/practice/hyakunin-isshu/101", "/practice/hyakunin-isshu/18/story/",
  "/practice/hyakunin-isshu/17/ate", "/practice/hyakunin-isshu/17//", "/practice/hyakunin-isshu/all/author", "/practice/hyakunin-isshu/017", "/practice/hyakunin-isshu/17/extra"])(
  "never serves the home shell at %s", async path => {
    const res = await request(path);
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).not.toMatch(/private-value|og:|twitter:|canonical|name="referrer"/);
    if (path !== "/missing.png") {
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(html).toContain("ページが見つかりません");
      expect(html).toContain('<a href="/">トップへ戻る</a>');
    }
  },
);

it.each(["/", "/live/AbCdEfGhIjKlMnOpQrStUv", "/login", "/dashboard", "/r/test"])(
  "protects responses and logs on asset errors at %s", async path => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const fetch of [async () => { throw new Error("private-value"); },
        async () => new Response("private-value", { status: 502 })]) {
        const res = await request(path, "GET", "", fetch);
        expect(res.status).toBe(500);
        expect(res.headers.get("x-robots-tag")).toBe("noindex");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("referrer-policy")).toBe("no-referrer");
        expect(JSON.stringify([await res.text(), [...res.headers], log.mock.calls])).not.toMatch(/AbCdEf|private-value/);
      }
    } finally {
      log.mockRestore();
    }
  },
);
