import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { publicPaths } from "../../shared/seo";
import { app } from "../index";
import { pageOgp } from "./ogp";
import { pageHtml } from "./page-html";

it("links directly to 百人一首 after 長文打ち before JavaScript starts", () => {
  const markup = (path: string) => pageHtml(path, pageOgp(path));
  const menu = markup("/practice");
  expect(Array.from(menu.matchAll(/<a href="(\/practice\/[^"]+)">([^<]+)<\/a>/g), m => m.slice(1))).toEqual([
    ["/practice/long-text", "長文打ち"], ["/practice/hyakunin-isshu", "百人一首"],
    ["/practice/endurance", "耐久練習"], ["/practice/overtime", "延長戦"],
  ]);
  expect(markup("/practice/hyakunin-isshu")).toContain('<a href="/practice">自主練</a>');
  expect(markup("/practice/hyakunin-isshu")).toContain('<a href="/practice/hyakunin-isshu/17/story">二本の指</a>');
  expect(markup("/practice/hyakunin-isshu/17/story")).toContain('<a href="/practice/hyakunin-isshu">百人一首</a>');
  expect(markup("/practice/hyakunin-isshu/17/story")).not.toMatch(/水くくるとは|龍田川|在原業平|\/karuta/);
  expect(markup("/practice/hyakunin-isshu/17")).toContain('<a href="/practice/hyakunin-isshu/17/story">二本の指</a>');
  expect(markup("/practice/hyakunin-isshu/17/author")).not.toContain("二本の指");
  for (const suffix of ["", "/shimonoku", "/author", "/kimariji"]) {
    expect(markup("/practice/hyakunin-isshu/17" + suffix)).toContain("<h1>百人一首</h1>");
  }
  expect(markup("/practice/hyakunin-isshu")).toContain('<a href="/practice/hyakunin-isshu/all">百人一首　百首通し</a>');
  expect(markup("/practice/hyakunin-isshu/all")).toContain("<h1>百人一首　百首通し</h1>");
  expect(markup("/karuta")).not.toContain("/practice/hyakunin-isshu/17");
  expect(markup("/practice/long-text")).not.toContain("/practice/hyakunin-isshu");
  for (const path of ["/", "/practice/hyakunin-isshu"]) {
    expect(markup(path)).toContain('<a href="/karuta">打鍵かるた</a>');
  }
  expect(markup("/karuta")).toContain('<a href="/practice/hyakunin-isshu">百人一首</a>');
  expect(menu).not.toContain("/karuta");
  expect(markup("/practice/long-text")).not.toContain("/karuta");
});

it("escapes manuscript labels without using raw URL values", () => {
  const path = Array.from(publicPaths).find(p => p.startsWith("/practice/long-text/"))!;
  const meta = pageOgp(path)!;
  const unsafe = '<img src="x"> & $&';
  const html = pageHtml(path, { ...meta, heading: unsafe, description: unsafe });
  expect(html.match(/&lt;img src=&quot;x&quot;&gt; &amp; \$&amp;/g)).toHaveLength(2);
  expect(html).not.toContain("<img");
  expect(pageHtml("/live/broken", meta)).toBe("");
  expect(pageHtml("/practice/long-text/unpublished", meta)).toBe("");
});

const extra = new Hono()
  .get("/status", c => c.text("extension"))
  .get("/missing", c => c.notFound())
  .get("/items/:slug", c => c.notFound())
  .all("/any", c => c.notFound())
  .get("/explicit", c => c.text("gone", 404, { "X-Extra": "yes" }))
  .post("/submit", c => c.text("created", 201))
  .get("/error", () => { throw new Error("private-value"); });
app.route("/extra", extra);
app.use("*", async (_, next) => { await next(); });
const baseline = new Hono()
  .onError((_, c) => c.json({ error: "サーバー内部エラーが発生しました" }, 500))
  .route("/extra", extra);

async function responseDetails(res: Response) {
  return { status: res.status, headers: [...res.headers], body: await res.text() };
}

it.each([1, 2])("preserves explicit wildcard notFound with %i handler arguments", async arity => {
  vi.resetModules();
  const { app: worker } = await import("../index");
  const wildcard = arity === 1
    ? new Hono().all("/*", c => c.notFound())
    : new Hono().all("/*", (c, _next) => c.notFound());
  worker.route("/", wildcard);
  const original = new Hono().route("/", wildcard);
  for (const method of ["GET", "HEAD"]) {
    const path = "/guide/unknown";
    expect.soft(await responseDetails(await worker.request(path, { method })), method)
      .toEqual(await responseDetails(await original.request(path, { method })));
  }
});

it.each(["jpg", "JPEG", "avif", "woff2", "webmanifest", "wav", "ogg"])(
  "preserves Hono's missing file response for .%s", async ext => {
    const path = "/guide/missing." + ext;
    for (const method of ["GET", "HEAD"]) {
      expect.soft(await responseDetails(await app.request(path, { method })), method)
        .toEqual(await responseDetails(await baseline.request(path, { method })));
    }
  },
);

it.each([
  ["GET", "missing"], ["HEAD", "missing"], ["GET", "items/example"], ["HEAD", "items/example"],
  ["GET", "any"], ["HEAD", "any"], ["POST", "any"], ["GET", "explicit"],
  ["GET", "status"], ["POST", "submit"], ["GET", "error"],
])("preserves late route responses for %s /extra/%s", async (method, name) => {
  const path = "/extra/" + name + "?token=private-value";
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const actual = await responseDetails(await app.request(path, { method }));
    expect(actual).toEqual(await responseDetails(await baseline.request(path, { method })));
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-value");
  } finally {
    log.mockRestore();
  }
});

it("leaves API errors and missing assets alone", async () => {
  const api = await app.request("/api/missing");
  expect(api.status).toBe(404);
  expect(api.headers.get("content-type")).toContain("application/json");
  for (const path of ["/missing.png", "/missing.js", "/missing.html", "/assets/missing.js", "/assets/missing", "/open/missing.png"]) {
    const res = await app.request(path, { headers: { Accept: "text/html" } });
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("404 Not Found");
  }
});

it.each(["/unknown", "/guide/start...", "/guide/lab.v2"])("guides visitors back to 打鍵部 from %s", async path => {
  const url = path + "?token=private-value";
  const head = await app.request(url, { method: "HEAD" });
  expect(head.status).toBe(404);
  expect(head.headers.get("x-robots-tag")).toBe("noindex");
  expect(await head.text()).toBe("");
  const res = await app.request(url);
  expect(res.status).toBe(404);
  expect(res.headers.get("content-type")).toContain("text/html");
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
  const html = await res.text();
  expect(html).not.toContain(path);
  expect(html).not.toContain("private-value");
  expect(html).toContain('<meta name="robots" content="noindex">');
  expect(html).toContain("<h1>ページが見つかりません</h1>");
  expect(html).toContain("打鍵部のトップからお探しください。");
  expect(html).toContain('<a href="/">トップへ戻る</a>');
});
