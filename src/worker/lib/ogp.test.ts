import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import catalog from "virtual:practice-index";
import { CHALLENGES, CHALLENGE_IDS } from "../../shared/challenges";
import { ogura } from "../../shared/ogura";
import { type FixedPage, fixedPages, type PageRoute, roomSections } from "../../shared/page-routes";
import worker from "../index";
import type { AppBindings } from "./env";
import { OPEN_CHALLENGE_OGP, pageOgp, rewriteHtmlOgp } from "./ogp";

const baseHtml = readFileSync("index.html", "utf8");

function metaContent(html: string, key: string) {
  const attr = key.startsWith("og:") ? "property" : "name";
  const tags = (html.match(/<meta\s[^>]*>/g) ?? []).filter(tag => tag.includes(`${attr}="${key}"`));
  expect(tags, key).toHaveLength(1);
  const value = tags[0].match(/\scontent="([^"]*)"/)?.[1] ?? "";
  expect(value.trim(), key).not.toBe("");
  return value;
}

const shareDescriptions: Record<string, string> = {
  "/guide/start": "ルームでの練習例、メンバーの招待方法、無料で使える範囲、番付の公開範囲を紹介します。",
  "/guide/room": "ルームの作成と招待、通知設定、専用の問題集の作り方、合言葉の変更手順を紹介します。",
  "/training": "F と J に指を置くところから始めるタイピング練習。指の動きを見ながら、時間制限なしで自分のペースで進めます。",
  "/practice": "自分のペースでじっくり打つ練習や、時間を決めて打つ練習を選べます。",
  "/practice/long-text": "好きな文章を選んで、自分のペースで最後まで打ちます。",
  "/practice/hyakunin-isshu": "小倉百人一首の全100首を、縦書きでも横書きでも練習できます。",
  "/practice/hyakunin-isshu/17/story": "物語で学ぶ百人一首　第17番。物語を読み進め、ローマ字で打つと絵が動きます。",
  "/karuta": "上の句を読んで、下の句を先に打とう。百人一首の札3枚で、2人で対戦。",
  "/practice/endurance": "3分・5分・10分から練習時間を選んで、打つペースと正確率の変化を確認できます。",
  "/practice/overtime": "持ち時間は30秒。ミスを抑えて、何秒まで延ばせるか挑戦しよう。",
};

function expectShareCard(html: string, origin: string, canonical: string) {
  expect(metaContent(html, "og:url")).toBe(origin + canonical);
  expect(metaContent(html, "twitter:card")).toBe("summary_large_image");
  const fields = ["title", "description", "image", "image:alt"].map(field => {
    const value = metaContent(html, "og:" + field);
    expect(metaContent(html, "twitter:" + field)).toBe(value);
    if (field === "title" || field === "description") {
      expect(value).not.toBe(metaContent(baseHtml, "og:" + field));
    }
    return value;
  });
  const [title, description, imageUrl] = fields;
  if (canonical === "/demo") {
    expect(html).toContain("<title>打鍵部 — ひとりでもチームでも楽しめるタイピング練習</title>");
    expect(metaContent(html, "description")).toBe(metaContent(baseHtml, "description"));
  } else {
    expect(html).toContain(`<title>${title}</title>`);
    const search = metaContent(html, "description");
    expect(description).toBe(shareDescriptions[canonical] ?? search);
  }
  const image = new URL(imageUrl);
  expect(image.origin).toBe(origin);
  expect(image.pathname).not.toBe("/og-image.png");
  const png = readFileSync("public" + image.pathname);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 640]);
  return fields;
}

describe("Open challenge OGP / X share cards", () => {
  it.each(["/training", "/training/", "/r/lab-1/training", "/r/lab-1/training/"])("serves %s with the canonical training title and URL", async path => {
    const env = { APP_URL: "https://typing.example.org", ASSETS: {
      fetch: async () => new Response(baseHtml, { headers: { "content-type": "text/html" } }),
    } } as unknown as AppBindings;
    const res = await worker.fetch(new Request("https://preview.example.org" + path + "?packId=secret&member=nickname&mode=kana"), env);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("<title>基礎練習｜打鍵部</title>");
    const [, description, image] = expectShareCard(html, env.APP_URL!, path.replace(/\/$/, ""));
    expect(description).toContain("F と J");
    expect(image).toBe("https://typing.example.org/og-training.png");
    expect(html).toContain('name="twitter:title" content="基礎練習｜打鍵部"');
    expect(html).not.toMatch(/packId|secret|nickname|mode=kana|jk-trial/);
  });
  it("rewrites index.html title, Open Graph, and Twitter/X card tags for /open/quantum and /open/often", () => {
    const quantumHtml = rewriteHtmlOgp(baseHtml, OPEN_CHALLENGE_OGP.quantum, "https://typing.example.org/");
    expect(quantumHtml).toContain("<title>量子力学タイピング（全200問・公開番付）| 打鍵部</title>");
    expect(quantumHtml).toContain('property="og:url" content="https://typing.example.org/open/quantum"');
    expect(quantumHtml).toContain('property="og:image" content="https://typing.example.org/og-quantum.png?v=3"');
    expect(quantumHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(quantumHtml).toContain('name="twitter:image" content="https://typing.example.org/og-quantum.png?v=3"');
    expect(quantumHtml).toContain('name="twitter:title" content="量子力学タイピング（全200問・公開番付）| 打鍵部"');

    const oftenHtml = rewriteHtmlOgp(baseHtml, OPEN_CHALLENGE_OGP.physics, "https://typing.example.org");
    expect(oftenHtml).toContain("<title>物理学者なら打てるタイピング（あるある200問・公開番付）| 打鍵部</title>");
    expect(oftenHtml).toContain('property="og:url" content="https://typing.example.org/open/often"');
    expect(oftenHtml).toContain('property="og:image" content="https://typing.example.org/og-often.png?v=3"');
    expect(oftenHtml).toContain('name="twitter:image" content="https://typing.example.org/og-often.png?v=3"');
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

    for (const path of ["/open/world", "/open/world/"]) {
      const response = await worker.fetch(new Request("https://typing.example.org" + path + "?test=1"), env, ctx);
      expect(response.status).toBe(200);
      const html = await response.text();
      const [title, , image] = expectShareCard(html, "https://typing.example.org", "/open/world");
      expect(title).toBe("世界の国と地域（全218問・公開番付）| 打鍵部");
      expect(image).toBe("https://typing.example.org/og-world.png");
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
    expect(botQHtml).toContain('property="og:image" content="https://typing.example.org/og-quantum.png?v=3"');
    expect(botQHtml).toContain('name="twitter:image" content="https://typing.example.org/og-quantum.png?v=3"');

    const botO = await worker.fetch(
      new Request("https://typing.example.org/open/often", {
        headers: { "User-Agent": "Twitterbot/1.0", Accept: "*/*" },
      }),
      env,
      ctx,
    );
    expect(botO.status).toBe(200);
    const botOHtml = await botO.text();
    expect(botOHtml).toContain('property="og:image" content="https://typing.example.org/og-often.png?v=3"');
    expect(botOHtml).toContain('name="twitter:image" content="https://typing.example.org/og-often.png?v=3"');
  });
});

describe("Slack and X link previews", () => {
  const workerRoutes: string[] = parse(readFileSync("wrangler.jsonc", "utf8")).assets.run_worker_first;
  const origin = "https://typing.example.org";
  const invite = "AbCdEfGhIjKlMnOpQrStUv";

  // Start with the routes the SPA accepts, independently of the card assignments.
  type DynamicPage = Exclude<PageRoute["page"], FixedPage | "/">;
  const dynamicPaths = {
    room: roomSections.map(section => "/r/Lab_1" + (section ? "/" + section : "")),
    settings: ["/dashboard/rooms/abc"],
    tournament: ["/dashboard/tournaments/345f7afb-623b-4b42-b629-8084ff4bc2e6", "/dashboard/tournaments/" + invite],
    "invalid-tournament-invite": ["/tournaments/join/" + invite],
    invite: ["/live/" + invite, "/live/invalid"],
    "ogura-practice": ["", "/author", "/shimonoku", "/kimariji"].map(suffix => "/practice/hyakunin-isshu/17" + suffix)
      .concat("/practice/hyakunin-isshu/all"),
    passage: catalog.passage.map(({ id }) => "/practice/long-text/" + id),
  } satisfies Record<DynamicPage, string[]>;
  const paths = [...fixedPages, ...Object.values(dynamicPaths).flat(), ...CHALLENGE_IDS.map(id => CHALLENGES[id].path)];

  const env = {
    APP_URL: origin,
    ASSETS: { fetch: async (request: Request) => {
      expect(request.url).toBe("https://preview.example.org/");
      return new Response(baseHtml, { headers: { ETag: "home" } });
    } },
  } as unknown as AppBindings;

  async function preview(url: string, agent: string) {
    const res = await worker.fetch(new Request("https://preview.example.org" + url + "?token=private-token", {
      headers: { "User-Agent": agent, Accept: "*/*" },
    }), env);
    expect(res.status).toBe(200);
    expect(res.headers.has("etag")).toBe(false);
    if (url === "/live" || url.startsWith("/live/") || url.startsWith("/dashboard/tournaments") || url.startsWith("/tournaments/join")) {
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
    const html = await res.text();
    expect(html).not.toContain("private-token");
    expect(html).not.toContain(invite);
    expect(html).not.toContain("345f7afb-623b-4b42-b629-8084ff4bc2e6");
    return html;
  }

  it.each(paths)("serves a complete card without JavaScript for %s", async path => {
    const canonical = path.startsWith("/live/") ? "/live" :
      path.startsWith("/dashboard/tournaments/") ? "/dashboard/tournaments" :
      path.startsWith("/tournaments/join/") ? "/tournaments/join" : path;
    let first: string[] | undefined;
    for (const url of [path, path + "/"]) {
      expect(workerRoutes.some(route => route.endsWith("*")
        ? url.startsWith(route.slice(0, -1)) : route === url), `Missing run_worker_first for ${url}`).toBe(true);
      for (const agent of ["Slackbot-LinkExpanding 1.0", "Twitterbot/1.0"]) {
        const card = expectShareCard(await preview(url, agent), origin, canonical);
        if (first) expect(card, `${agent} ${url}`).toEqual(first);
        else first = card;
      }
    }
  });

  // Check the actual copy and illustration separately from route coverage.
  it.each([
    ["/demo", "タイピング体験", "demo"],
    ["/practice", "自主練", "practice", "?v=3"],
    ["/practice/", "自主練", "practice", "?v=3"],
    ["/practice/endurance", "耐久練習", "endurance", "?v=2"],
    ["/practice/overtime", "延長戦", "overtime", "?v=2"],
    ["/practice/long-text", "長文打ち", "long-text", "?v=2"],
    ["/practice/long-text/", "長文打ち", "long-text", "?v=2"],
    ["/practice/hyakunin-isshu", "百人一首", "ogura"],
    ["/practice/hyakunin-isshu/", "百人一首", "ogura"],
    ["/practice/hyakunin-isshu/17", "百人一首　第17番　一首通し", "ogura-017"],
    ["/practice/hyakunin-isshu/17/shimonoku", "百人一首　第17番　下の句当て", "ogura-shimonoku"],
    ["/practice/hyakunin-isshu/17/author", "百人一首　第17番　作者当て", "ogura-author"],
    ["/practice/hyakunin-isshu/17/kimariji", "百人一首　決まり字", "ogura-kimariji"],
    ["/practice/hyakunin-isshu/all", "百人一首　百首通し", "ogura-all"],
    ["/practice/hyakunin-isshu/17/story", "二本の指", "ogura-17"],
    ["/practice/hyakunin-isshu/17/story/", "二本の指", "ogura-17"],
    ["/karuta", "打鍵かるた", "karuta"],
    ["/karuta/", "打鍵かるた", "karuta"],
    ["/practice/long-text/spin-1-postcard", "ボーアに届いたはがき｜長文打ち", "long-text", "?v=2"],
    ["/guide/romaji", "ローマ字入力ガイド", "romaji"],
    ["/guide/romaji/", "ローマ字入力ガイド", "romaji"],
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
    ["/dashboard", "管理画面", "dashboard", "?v=3"],
    ["/dashboard/tournaments", "大会の運営", "tournaments", "?v=2"],
    ["/dashboard/tournaments/345f7afb-623b-4b42-b629-8084ff4bc2e6/", "大会の運営", "tournaments", "?v=2"],
    ["/tournaments/join", "大会の受付", "tournament-join", "?v=2"],
    ["/tournaments/join/" + invite, "大会の受付", "tournament-join", "?v=2"],
    ["/dashboard/rooms/abc", "ルーム設定", "settings"],
    ["/r/lab-1", "ルームでタイピング", "room"],
    ["/r/lab-1/live", "全体練習", "live"],
    ["/r/Lab_2/live/", "全体練習", "live"],
    ["/r/lab-1/ranking", "週間番付表", "ranking"],
    ["/r/lab-1/training", "基礎練習", "training"],
    ["/live", "一時ルームで全体練習", "temporary-live", "?v=5"],
    ["/live/", "一時ルームで全体練習", "temporary-live", "?v=5"],
    ["/live/" + invite, "一時ルームで全体練習", "temporary-live", "?v=5"],
    ["/live/" + invite + "/", "一時ルームで全体練習", "temporary-live", "?v=5"],
    ["/training", "基礎練習", "training"],
  ])("selects the expected title and image for %s", async (path, title, image, version = "") => {
    const html = await preview(path, "Slackbot-LinkExpanding 1.0");
    expect(metaContent(html, "og:title")).toBe(title + "｜打鍵部");
    expect(metaContent(html, "og:image")).toBe(`${origin}/og-${image}.png${version}`);
    const canonical = path.replace(/\/$/, "");
    if (shareDescriptions[canonical]) {
      expect(metaContent(html, "og:url")).toBe(origin + canonical);
      expect(metaContent(html, "og:description")).toBe(shareDescriptions[canonical]);
      expect(metaContent(html, "twitter:description")).toBe(shareDescriptions[canonical]);
      expect(metaContent(html, "twitter:title")).toBe(title + "｜打鍵部");
      expect(metaContent(html, "twitter:image")).toBe(`${origin}/og-${image}.png${version}`);
    }
    if (image === "tournaments") expect(metaContent(html, "og:description")).toContain("交流戦や打鍵杯");
    if (image === "tournament-join") expect(metaContent(html, "og:description")).toContain("記録の扱い");
    if (image === "about") expect(metaContent(html, "og:description")).toContain("打鍵部での練習方法");
    if (image === "romaji") expect(metaContent(html, "og:description")).toContain("「じ」は ji でも zi でも正解");
    if (image === "dashboard") expect(metaContent(html, "og:description")).toContain("大会運営の申請");
    if (image === "temporary-live") {
      expect(metaContent(html, "og:description")).toContain("総得点、3戦マッチ、1対1の勝ち数、打鍵リレー");
      expect(metaContent(html, "og:description")).toContain("個人戦「打鍵杯」");
      expect(metaContent(html, "twitter:image")).toBe(`${origin}/og-temporary-live.png?v=5`);
    }
  });

  it.each(catalog.passage)("uses the published manuscript title for $id", ({ id, title }) => {
    expect(pageOgp("/practice/long-text/" + id)).toMatchObject({
      title: title + "｜長文打ち｜打鍵部",
      imagePath: "/og-long-text.png?v=2",
    });
  });

  it("百首の画像は歌番号と一致し、暗記の初期HTML・共有情報には答えを載せない", async () => {
    for (const { number, id, segments, author, authorReading } of ogura) {
      for (const [suffix, mode] of [["", "一首通し"], ["shimonoku", "下の句当て"], ["author", "作者当て"], ["kimariji", "決まり字"]]) {
        const path = `/practice/hyakunin-isshu/${number}` + (suffix && "/" + suffix);
        const html = await preview(path, "Twitterbot/1.0");
        const [title, , image] = expectShareCard(html, origin, path);
        expect(title).toBe("百人一首　" + (suffix === "kimariji" ? "" : `第${number}番　`) + mode + "｜打鍵部");
        expect(image).toBe(`${origin}/og-${suffix ? "ogura-" + suffix : id}.png`);
        if (!suffix) continue;
        const hidden = suffix === "author" ? [author, authorReading] : segments.slice(3).flatMap(s => [s.text, s.reading]);
        if (suffix === "kimariji") hidden.push(author, authorReading, `第${number}番`, id);
        if (number === 17 && suffix === "author") hidden.push("ありわらのなりひらあそん");
        for (const value of hidden) expect(html, path).not.toContain(value);
        expect(html).not.toContain("/17/story");
      }
    }
  });

  it("一首通し100枚、暗記3枚、百首通し1枚は既存の一覧・物語とすべて別のPNG", () => {
    const names = [...ogura.map(item => item.id), "ogura-shimonoku", "ogura-author", "ogura-kimariji", "ogura-all", "ogura", "ogura-17"];
    const hashes = names.map(name => createHash("sha256").update(readFileSync(`public/og-${name}.png`)).digest("hex"));
    expect(new Set(hashes).size).toBe(106);
  });

  it.each(["0", "101/", "18/story", "017", "17/extra"])("does not create a story card for %s", number => {
    expect(pageOgp("/practice/hyakunin-isshu/" + number)).toBeNull();
  });

  it.each(["/r/lab-1/live/extra", "/r/lab-1/unknown", "/r/lab%2F1/live"])(
    "does not create a room card for %s", path => expect(pageOgp(path)).toBeNull(),
  );
});
