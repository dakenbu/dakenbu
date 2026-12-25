import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import { CHALLENGES, CHALLENGE_IDS } from "../../shared/challenges";
import worker from "../index";
import type { AppBindings } from "./env";
import { OPEN_CHALLENGE_OGP, pageOgp, rewriteHtmlOgp } from "./ogp";

const baseHtml = readFileSync("index.html", "utf8");

describe("Open challenge OGP / X share cards", () => {
  it.each(["/training", "/training/"])("serves %s with the canonical training title and URL", async path => {
    const env = { APP_URL: "https://typing.example.org", ASSETS: {
      fetch: async () => new Response(baseHtml, { headers: { "content-type": "text/html" } }),
    } } as unknown as AppBindings;
    const res = await worker.fetch(new Request("https://preview.example.org" + path + "?packId=secret"), env);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("<title>基礎練習｜打鍵部</title>");
    expect(html).toContain('property="og:url" content="https://typing.example.org/training"');
    expect(html).toContain('name="twitter:title" content="基礎練習｜打鍵部"');
    expect(html).not.toMatch(/packId|secret/);
  });
  it("rewrites index.html title, Open Graph, and Twitter/X card tags for /open/quantum and /open/often", () => {
    const quantumHtml = rewriteHtmlOgp(baseHtml, OPEN_CHALLENGE_OGP.quantum, "https://typing.example.org/");
    expect(quantumHtml).toContain("<title>量子力学タイピング（全200問・公開番付）| 打鍵部</title>");
    expect(quantumHtml).toContain('property="og:url" content="https://typing.example.org/open/quantum"');
    expect(quantumHtml).toContain('property="og:image" content="https://typing.example.org/og-quantum.png?v=2"');
    expect(quantumHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(quantumHtml).toContain('name="twitter:image" content="https://typing.example.org/og-quantum.png?v=2"');
    expect(quantumHtml).toContain('name="twitter:title" content="量子力学タイピング（全200問・公開番付）| 打鍵部"');

    const oftenHtml = rewriteHtmlOgp(baseHtml, OPEN_CHALLENGE_OGP.physics, "https://typing.example.org");
    expect(oftenHtml).toContain("<title>物理学者なら打てるタイピング（あるある200問・公開番付）| 打鍵部</title>");
    expect(oftenHtml).toContain('property="og:url" content="https://typing.example.org/open/often"');
    expect(oftenHtml).toContain('property="og:image" content="https://typing.example.org/og-often.png?v=2"');
    expect(oftenHtml).toContain('name="twitter:image" content="https://typing.example.org/og-often.png?v=2"');
    expect(oftenHtml).toContain("あとは自明である");
  });

  it("redirects legacy URLs with 301 and serves OGP-rewritten HTML for /open/quantum and /open/often", async () => {
    const mockAssets = {
      fetch: async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (new URL(url).pathname === "/") {
          return new Response(baseHtml, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=UTF-8" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as Fetcher;

    const env = {
      APP_URL: "https://typing.example.org",
      ASSETS: mockAssets,
    } as unknown as AppBindings;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    for (const id of CHALLENGE_IDS) {
      const { path, title } = CHALLENGES[id];
      const res = await worker.fetch(new Request("https://typing.example.org" + path), env, ctx);
      expect(res.status).toBe(200);
      const page = await res.text();
      expect(page).toContain(`<title>${title}`);
      expect(page).toContain(`property="og:url" content="https://typing.example.org${path}"`);
      expect(readFileSync("public" + OPEN_CHALLENGE_OGP[id].imagePath.split("?")[0]).length).toBeGreaterThan(0);
    }

    const legacyQ = await worker.fetch(new Request("https://typing.example.org/quantum"), env, ctx);
    expect(legacyQ.status).toBe(301);
    expect(legacyQ.headers.get("Location")).toBe("/open/quantum");

    const legacyP = await worker.fetch(new Request("https://typing.example.org/physics"), env, ctx);
    expect(legacyP.status).toBe(301);
    expect(legacyP.headers.get("Location")).toBe("/open/often");

    const legacyOpenP = await worker.fetch(new Request("https://typing.example.org/open/physics"), env, ctx);
    expect(legacyOpenP.status).toBe(301);
    expect(legacyOpenP.headers.get("Location")).toBe("/open/often");

    const legacyOften = await worker.fetch(new Request("https://typing.example.org/often"), env, ctx);
    expect(legacyOften.status).toBe(301);
    expect(legacyOften.headers.get("Location")).toBe("/open/often");

    const openIndex = await worker.fetch(new Request("https://typing.example.org/open"), env, ctx);
    expect(openIndex.status).toBe(301);
    expect(openIndex.headers.get("Location")).toBe("/open/quantum");

    // Simulate X/Twitterbot crawling /open/quantum and /open/often with Accept: */*
    const botQ = await worker.fetch(
      new Request("https://typing.example.org/open/quantum", {
        headers: { "User-Agent": "Twitterbot/1.0", Accept: "*/*" },
      }),
      env,
      ctx,
    );
    expect(botQ.status).toBe(200);
    const botQHtml = await botQ.text();
    expect(botQHtml).toContain('property="og:image" content="https://typing.example.org/og-quantum.png?v=2"');
    expect(botQHtml).toContain('name="twitter:image" content="https://typing.example.org/og-quantum.png?v=2"');

    const botO = await worker.fetch(
      new Request("https://typing.example.org/open/often", {
        headers: { "User-Agent": "Twitterbot/1.0", Accept: "*/*" },
      }),
      env,
      ctx,
    );
    expect(botO.status).toBe(200);
    const botOHtml = await botO.text();
    expect(botOHtml).toContain('property="og:image" content="https://typing.example.org/og-often.png?v=2"');
    expect(botOHtml).toContain('name="twitter:image" content="https://typing.example.org/og-often.png?v=2"');
  });
});

describe("Slack and X link previews", () => {
  const invite = "AbCdEfGhIjKlMnOpQrStUv";
  it("routes the About and ranking API guide URLs through the Worker before serving the SPA", () => {
    const config = parse(readFileSync("wrangler.jsonc", "utf8"));
    expect(config.assets.run_worker_first).toEqual(expect.arrayContaining(["/about", "/about/", "/docs/api", "/docs/api/"]));
  });

  it.each([
    ["/demo", "タイピング体験", "demo"],
    ["/practice", "自主練", "practice"],
    ["/practice/endurance", "耐久練習", "endurance"],
    ["/practice/overtime", "延長戦", "overtime"],
    ["/practice/long-text", "長文打ち", "long-text"],
    ["/practice/long-text/spin-1-postcard", "ボーアに届いたはがき｜長文打ち", "long-text"],
    ["/guide/start", "研究室・チームで打鍵部を始める", "room"],
    ["/guide/room", "ルーム設定ガイド", "settings"],
    ["/guide/teams", "Microsoft Teams 連携ガイド", "teams"],
    ["/guide/google-chat", "Google Chat 連携ガイド", "google-chat"],
    ["/docs/api", "番付APIの使い方", "ranking-api"],
    ["/docs/api/", "番付APIの使い方", "ranking-api"],
    ["/about", "打鍵部について", "about"],
    ["/about/", "打鍵部について", "about"],
    ["/terms", "利用規約", "terms"],
    ["/privacy", "プライバシーポリシー", "privacy"],
    ["/login", "ログイン・新規登録", "login"],
    ["/verify-email", "メールアドレスの確認", "verify-email"],
    ["/dashboard", "管理画面", "dashboard"],
    ["/dashboard/rooms/abc", "ルーム設定", "settings"],
    ["/r/lab-1", "ルームでタイピング", "room"],
    ["/r/lab-1/live", "全体練習", "live"],
    ["/r/Lab_2/live/", "全体練習", "live"],
    ["/r/lab-1/ranking", "週間番付表", "ranking"],
    ["/r/lab-1/training", "基礎練習", "training"],
    ["/live", "一時ルームで全体練習", "temporary-live"],
    ["/live/", "一時ルームで全体練習", "temporary-live"],
    ["/live/" + invite, "一時ルームで全体練習", "temporary-live"],
    ["/training", "基礎練習", "training"],
  ])("returns a complete card without JavaScript for %s", async (path, title, image) => {
    const origin = "https://typing.example.org";
    const env = {
      APP_URL: origin,
      ASSETS: { fetch: async (request: Request) => {
        expect(new URL(request.url).pathname).toBe("/");
        return new Response(baseHtml, { headers: { ETag: "home" } });
      } },
    } as unknown as AppBindings;
    const res = await worker.fetch(new Request(origin + path + "?token=private-token", {
      headers: { "User-Agent": "Slackbot-LinkExpanding 1.0", Accept: "*/*" },
    }), env);
    expect(res.status).toBe(200);
    expect(res.headers.has("etag")).toBe(false);
    const html = await res.text();
    expect(html).not.toContain("private-token");
    expect(html).not.toContain(invite);
    if (path === "/live" || path.startsWith("/live/")) {
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
    const canonical = path.startsWith("/live/") ? "/live" : path.replace(/\/$/, "");
    expect(html).toContain(`property="og:url" content="${origin}${canonical}"`);
    for (const key of ["og", "twitter"]) {
      expect(html).toContain(`"${key}:title" content="${title}｜打鍵部"`);
      expect(html).toContain(`"${key}:image" content="${origin}/og-${image}.png"`);
      const description = html.match(new RegExp(`"${key}:description"\\s+content="([^"]+)"`))?.[1];
      expect(description).toBeTruthy();
      if (image === "about") expect(description).toContain("打鍵部での練習方法");
      expect(baseHtml).not.toContain(description!);
    }
    const png = readFileSync(`public/og-${image}.png`);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 640]);
  });

  it.each(["/r/lab-1/live/extra", "/r/lab-1/unknown", "/r/lab%2F1/live"])(
    "does not create a room card for %s", path => expect(pageOgp(path)).toBeNull(),
  );
});
