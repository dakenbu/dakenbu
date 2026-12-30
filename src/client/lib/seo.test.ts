// @vitest-environment jsdom
import { expect, it } from "vitest";
import { homeDescription } from "../../shared/search-copy";
import { updateSeo } from "./seo";

it("keeps the Worker origin through private, public and unknown SPA pages", () => {
  document.head.dataset.origin = "https://typing.example";
  document.head.innerHTML = '<meta name="robots" content="noindex">';
  for (const [pathname, canonical] of [
    ["/live/invalid", ""], ["/practice/", "/practice"], ["/login", ""], ["/demo", "/"],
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
    ["/training/", "JISかな入力"], ["/practice", "耐久練習"], ["/guide/start", "登録が必要なのはルームを作る人だけ"],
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
