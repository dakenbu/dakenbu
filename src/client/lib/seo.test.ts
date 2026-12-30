// @vitest-environment jsdom
import { expect, it } from "vitest";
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
