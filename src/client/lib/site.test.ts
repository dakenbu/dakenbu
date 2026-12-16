import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Footer } from "../components/Footer";
import { siteOrigin } from "./site";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("public links", () => {
  it.each([undefined, "", "   ", "@", "https://x.com/lab", "lab/team", "abcdefghijklmnop"])(
    "omits the entire official X link for %s", value => {
      vi.stubEnv("VITE_X_ACCOUNT", value);
      const html = renderToStaticMarkup(createElement(Footer));
      expect(html).not.toContain("公式X");
      expect(html).not.toContain("x.com/");
      expect(html).toContain("GitHub");
    },
  );

  it.each(["Lab_42", " @Lab_42 "])("links to the configured X profile for %s", value => {
    vi.stubEnv("VITE_X_ACCOUNT", value);
    const html = renderToStaticMarkup(createElement(Footer));
    expect(html).toContain('href="https://x.com/Lab_42"');
    expect(html).toContain("公式X（@Lab_42");
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("prefers the configured origin and otherwise uses the current web origin", () => {
    vi.stubGlobal("location", new URL("https://preview.example.org/path"));
    vi.stubEnv("APP_URL", "https://typing.example.org");
    expect(siteOrigin()).toBe("https://typing.example.org");
    vi.stubEnv("APP_URL", "");
    expect(siteOrigin()).toBe("https://preview.example.org");
    vi.stubGlobal("location", new URL("file:///preview.html"));
    expect(siteOrigin()).toBe("");
  });
});
