import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import catalog from "virtual:practice-index";
import { CHALLENGES, CHALLENGE_IDS } from "../../shared/challenges";
import { fixedPages } from "../../shared/page-routes";
import worker from "../index";
import type { AppBindings } from "./env";

const origin = "https://preview.example";
const shell = readFileSync("index.html", "utf8");
const privateFixed = ["/dashboard", "/dashboard/tournaments", "/tournaments/join", "/login", "/verify-email", "/live"];
const paths = [
  "/", ...fixedPages.filter(p => !privateFixed.includes(p) && p !== "/demo"),
  ...CHALLENGE_IDS.map(id => CHALLENGES[id].path),
  ...catalog.passage.map(({ id }) => "/practice/long-text/" + id),
];

function request(path: string, method = "GET", APP_URL = "", fetch = async () => new Response(shell)) {
  return worker.fetch(new Request(origin + path + "?token=private-value", { method }),
    { APP_URL, ASSETS: { fetch } } as unknown as AppBindings);
}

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
        expect(html).toContain(`rel="canonical" href="${base}${path === "/demo" ? "/" : path}"`);
        expect(html).toContain(`property="og:url" content="${base}${path}"`);
        expect(html).not.toMatch(/noindex|private-value/);
      }
    }
  }
});

it.each([...privateFixed, "/live/broken", "/r/lab", "/r/lab/training", "/r/lab/live", "/r/lab/ranking",
  "/dashboard/rooms/abc", "/dashboard/tournaments/broken", "/tournaments/join/broken"])("excludes %s", async path => {
  for (const method of ["GET", "HEAD"]) {
    const res = await request(path, method);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const html = await res.text();
    if (method === "GET") expect(html).toContain('name="robots" content="noindex"');
    expect(html).not.toMatch(/canonical|private-value|broken/);
  }
});

it.each(["/unknown", "/practice/long-text/missing", "/open/missing", "/missing.png", "/r/test/unknown"])(
  "never serves the home shell at %s", async path => {
    const res = await request(path);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toMatch(/private-value|og:|twitter:|canonical/);
  },
);

it("protects invitation responses and logs even on asset errors", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const fetch of [async () => { throw new Error("private-value"); },
      async () => new Response("private-value", { status: 502 })]) {
      const res = await request("/live/AbCdEfGhIjKlMnOpQrStUv", "GET", "", fetch);
      expect(res.status).toBe(500);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(JSON.stringify([await res.text(), [...res.headers], log.mock.calls])).not.toMatch(/AbCdEf|private-value/);
    }
  } finally {
    log.mockRestore();
  }
});
