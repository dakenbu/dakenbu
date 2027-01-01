// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { pageOgp } from "../../worker/lib/ogp";
import { homeDescription } from "../../shared/search-copy";
import { updateSeo } from "./seo";

it("物語や一首通しから移動した後も、共有情報・タイトルと正規URLは直リンクと一致する", () => {
  const base = "https://typing.example";
  document.head.dataset.origin = base;
  document.head.innerHTML = '<title>在原業平朝臣</title><meta property="og:image:alt" content="水くくるとは"><meta name="twitter:description" content="ありはら">';
  for (const suffix of ["/17/story", "/17", "/17/author", "/17/shimonoku", "/17/kimariji", "/100", "/all", ""]) {
    const path = "/practice/hyakunin-isshu" + suffix;
    const card = pageOgp(path)!;
    updateSeo(path + "/");
    const head = document.head;
    expect(document.title).toBe(card.title);
    expect(head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(base + path);
    expect(head.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(base + path);
    for (const [key, value] of Object.entries({
      title: card.title, description: card.description, image: base + card.imagePath, "image:alt": card.imageAlt,
    })) {
      const tags = head.querySelectorAll<HTMLMetaElement>(`meta[property="og:${key}"],meta[name="twitter:${key}"]`);
      expect(Array.from(tags, tag => tag.content)).toEqual([value, value]);
    }
    expect(head.innerHTML).not.toMatch(/在原業平|ありはら|水くくるとは/);
    if (suffix.endsWith("/kimariji")) expect(head.innerHTML).not.toContain("第17番");
  }
});

it("keeps the Worker origin through private, public and unknown SPA pages", () => {
  document.head.dataset.origin = "https://typing.example";
  document.head.innerHTML = '<meta name="robots" content="noindex">';
  for (const [pathname, canonical] of [
    ["/live/invalid", ""], ["/practice/", "/practice"], ["/login", ""], ["/demo", "/"],
    ["/practice/hyakunin-isshu", "/practice/hyakunin-isshu"], ["/practice/hyakunin-isshu/", "/practice/hyakunin-isshu"],
    ["/practice/hyakunin-isshu/17", "/practice/hyakunin-isshu/17"], ["/practice/hyakunin-isshu/17/", "/practice/hyakunin-isshu/17"],
    ["/practice/hyakunin-isshu/18/story", ""], ["/practice/hyakunin-isshu/17/extra", ""],
    ["/karuta", "/karuta"], ["/karuta/", "/karuta"], ["/karuta/unknown", ""],
    ["/practice/long-text", "/practice/long-text"], ["/practice/long-text/", "/practice/long-text"],
    ["/r/lab", ""], ["/open/quantum", "/open/quantum"], ["/practice/long-text/unknown", ""],
    ["/practice/long-text/spin-1-postcard/", "/practice/long-text/spin-1-postcard"],
    ["/dashboard/tournaments", ""], ["/", "/"],
  ]) {
    updateSeo(pathname);
    updateSeo(pathname);
    expect(Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]'), l => l.href))
      .toEqual(canonical ? ["https://typing.example" + canonical] : []);
    expect(Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="robots"]'), m => m.content))
      .toEqual(canonical ? [] : ["noindex"]);
  }
});

it("replaces the description when moving between public and private pages", () => {
  document.head.innerHTML = '<meta name="description" content="old">';
  for (const [path, copy] of [
    ["/", homeDescription],
    ["/training/", "JISかな入力"], ["/practice", "自分のペースでじっくり打つ"], ["/guide/start", "登録が必要なのはルームを作る人だけ"],
    ["/practice/hyakunin-isshu", "小倉百人一首の全100首をローマ字入力かJISかな入力で打つ"], ["/practice/hyakunin-isshu/", "縦書きと横書き"],
    ["/practice/hyakunin-isshu/17/story", "物語で学ぶ百人一首　第17番"], ["/practice/hyakunin-isshu/17/story/", "ローマ字で打つと絵が動きます"],
    ["/practice/hyakunin-isshu/17", "五句の手本"], ["/practice/hyakunin-isshu/17/author", "作者の名前"],
    ["/practice/hyakunin-isshu/18/story", ""],
    ["/karuta", "第1〜3番を使う2人対戦"], ["/karuta/", "下の句をローマ字で"],
    ["/practice/long-text", "教養編・学部編・専門編"], ["/practice/long-text/", "時間制限なし"],
    ["/guide/room", "打鍵リレー"], ["/live/broken", "打鍵杯"], ["/demo", homeDescription],
    ["/practice/long-text/spin-1-postcard/", "自分のペース"], ["/missing", ""],
  ]) {
    updateSeo(path);
    const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="description"]');
    expect(tags).toHaveLength(copy ? 1 : 0);
    if (path === "/" || path === "/demo") expect(tags[0].content).toBe(copy);
    else if (copy) expect(tags[0].content).toContain(copy);
  }
});

it.each([
  [true, "/live/broken"],
  [true, "/"],
  [false, "/"],
  [false, "/live"],
] as const)("syncs the document policy (meta=%s) when JS starts at %s", async (managed, start) => {
  vi.resetModules();
  document.head.innerHTML = managed ? '<meta name="referrer" content="no-referrer">' : "";
  const policy = () => document.head.querySelector<HTMLMetaElement>('meta[name="referrer"]');
  const initial = policy();
  const normal = "strict-origin-when-cross-origin";
  const seen: string[] = [];
  const observe = () => seen.push(policy()?.content ?? "");
  try {
    history.replaceState({}, "", start);
    await import("./router");
    expect(policy()?.content).toBe(managed ? (start === "/" ? normal : "no-referrer") : undefined);
    window.addEventListener("popstate", observe);
    for (const path of ["/r/lab/live", "/live", "/live/", "/live/broken", "/live/" + "A".repeat(22), "/", "/live", "/r/lab/live"]) {
      history.replaceState({}, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
    expect(seen).toEqual(managed
      ? [normal, "no-referrer", "no-referrer", "no-referrer", "no-referrer", normal, "no-referrer", normal]
      : Array(8).fill(""));
    expect(policy()).toBe(initial);
    expect(document.querySelectorAll('meta[name="referrer"]')).toHaveLength(managed ? 1 : 0);
  } finally {
    window.removeEventListener("popstate", observe);
    history.replaceState({}, "", "/");
    document.head.innerHTML = "";
  }
});
