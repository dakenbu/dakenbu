import { describe, expect, it } from "vitest";
import { customDomains, parseAppUrl } from "../../scripts/site-config";

describe("deployment origin", () => {
  it("uses the same normalized URL for links and Cloudflare domains", () => {
    const url = parseAppUrl(" https://Typing.example.org/ ");
    expect(url?.origin).toBe("https://typing.example.org");
    expect(customDomains(url)).toEqual(["typing.example.org"]);
  });

  it.each([undefined, "  ", "http://localhost:5173", "http://127.0.0.1:5173", "https://demo.example.workers.dev"])(
    "does not register a custom domain for %s", raw => {
      expect(customDomains(parseAppUrl(raw))).toEqual([]);
    },
  );

  it.each([
    "typing.example.org", "http://typing.example.org", "https://typing.example.org/path",
    "https://user:pw@typing.example.org", "https://typing.example.org/?q=1", "https://typing.example.org/#a",
    "https://bad\"host.example.org", "http://localhost.example.org", "javascript:alert(1)",
  ])("rejects malformed or non-origin APP_URL %s", value => {
    expect(() => parseAppUrl(value)).toThrow("APP_URL");
  });
});
