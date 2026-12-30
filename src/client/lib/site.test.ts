import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as challenges from "./challenges";
import { OPEN_WEEKLY_ENABLED } from "./challenges";
import { Footer } from "../components/Footer";
import { RegistrationNotice } from "../pages/ChallengePage";
import PrivacyPage from "../pages/PrivacyPage";
import { contactPageUrl, isOfficialSite, siteOrigin } from "./site";

const flags: { readonly OPEN_WEEKLY_ENABLED: boolean } = challenges;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("public links", () => {
  it.each([false, true])("explains sharing personal bests outside the list (weekly=%s)", weekly => {
    vi.spyOn(flags, "OPEN_WEEKLY_ENABLED", "get").mockReturnValue(weekly);
    const privacy = renderToStaticMarkup(createElement(PrivacyPage));
    const rule = weekly
      ? "今回の記録が今週の自己ベストに採用されたときだけ、対象週と登録確認時の週間順位も含めます。"
      : "今回の記録が歴代の自己ベストに採用されたときだけ、登録確認時の歴代順位も含めます。";
    expect(privacy).toContain(rule + "一覧に表示されない51位以下でも順位を含めます。");
  });

  it("discloses named X notices before registration and provides a board-only choice", () => {
    const notice = (nickname: string, boardOnly = false, disabled = false) => renderToStaticMarkup(createElement(RegistrationNotice,
      { nickname, boardOnly, disabled, onBoardOnlyChange: () => {} }));
    vi.stubEnv("VITE_X_ACCOUNT", "dakenbu");
    const registration = notice("量子猫");
    const privacy = renderToStaticMarkup(createElement(PrivacyPage));
    for (const page of [registration, privacy]) {
      expect(page).toContain(OPEN_WEEKLY_ENABLED ? "週間・歴代いずれかの番付で上位20件" : "歴代番付で上位20件");
      expect(page).toContain("公式X（@dakenbu）");
      expect(page).toContain("ニックネームと得点");
      expect(page).toContain("このページの番付だけに掲載する");
      expect(page).not.toContain("ニックネーム、得点、個人の順位は載せません");
    }
    expect(registration).toContain('type="checkbox"');
    expect(registration).toContain('name="boardOnly"');
    expect(registration).not.toContain("checked");
    expect(notice("量子猫", true)).toContain('checked=""');
    expect(notice("量子猫", true, true)).toContain('disabled=""');
    expect(notice("@name")).toContain("番付だけに掲載します");
    vi.stubEnv("VITE_X_ACCOUNT", "");
    expect(notice("量子猫")).not.toMatch(/公式X|checkbox/);
    expect(renderToStaticMarkup(createElement(PrivacyPage))).not.toContain("公式X");
  });

  it("explains plain reposts and opt-outs only when the official X profile is configured", () => {
    vi.stubEnv("VITE_X_ACCOUNT", "Lab_42");
    const html = renderToStaticMarkup(createElement(PrivacyPage));
    expect(html).toContain("コメントを付けずに自動でリポスト");
    expect(html).toContain("リポスト不要");
    expect(html).toContain('href="https://x.com/Lab_42"');
    expect(html).not.toContain("リポストで紹介");
    vi.stubEnv("VITE_X_ACCOUNT", "");
    expect(renderToStaticMarkup(createElement(PrivacyPage))).not.toContain("リポスト");
  });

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

  it.each([
    ["https://dakenbu.com", "https://dakenbu.com", true],
    ["", "https://dakenbu.com", true],
    ["", "https://typing.example.org", false],
    ["https://dakenbu.com", "https://typing.example.org", false],
    ["https://typing.example.org", "https://dakenbu.com", false],
    ["https://dakenbu.com", "https://dakenbu.com.example.org", false],
    ["", "http://dakenbu.com", false],
  ] as const)("checks the build URL (%s) and the displayed site (%s) before offering official contact", (appUrl, origin, official) => {
    vi.stubEnv("APP_URL", appUrl);
    vi.stubGlobal("location", new URL(origin + "/about"));
    expect(isOfficialSite()).toBe(official);
    const privacy = renderToStaticMarkup(createElement(PrivacyPage));
    expect(privacy.includes("お問い合わせへの返信")).toBe(official);
    expect(privacy.includes("公開窓口に届いたメールは運営者に転送")).toBe(official);
  });

  it.each([undefined, "", "invalid", "/contact", "javascript:void(0)", "http://example.org", "https://name@example.org/"])(
    "omits an absent or invalid public contact page (%s)", value => {
      vi.stubEnv("VITE_CONTACT_URL", value);
      expect(contactPageUrl()).toBeUndefined();
    },
  );
});
