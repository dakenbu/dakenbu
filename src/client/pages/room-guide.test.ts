// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://dakenbu.com/"}
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { api } from "../lib/api";

afterEach(() => {
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function renderAt(path: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.replaceState({}, "", path);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(App)));
  await act(async () => { await vi.dynamicImportSettled(); });
  return {
    host,
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it("keeps the pre-entry ranking notice and links to help without API instructions", async () => {
  vi.spyOn(api, "getMe").mockResolvedValue({
    user: { id: "a", name: "管理者", email: "a@example.org", plan: "free" }, googleEnabled: false,
  });
  vi.spyOn(api, "listRooms").mockResolvedValue({ rooms: [] });
  const { host, unmount } = await renderAt("/dashboard");
  try {
    const form = host.querySelector("form")!;
    expect(form.textContent).not.toContain("番付API");
    const guide = form.querySelector('a[href="/guide/room"]')!;
    expect(guide.getAttribute("target")).toBe("_blank");
    expect(guide.querySelector('.page-link-icon[aria-hidden="true"]')).toBeTruthy();
    expect(guide.textContent).toContain("新しいタブで開く");
    const notice = form.querySelector("[aria-describedby]")!.getAttribute("aria-describedby");
    expect(form.querySelector("#" + notice)?.textContent).toContain("番付は入室前でも閲覧できます");
  } finally {
    unmount();
  }
});

it.each([
  ["/guide/teams", "Microsoft Teams 連携ガイド", "Microsoft Teams 連携ガイド"],
  ["/guide/google-chat", "Google Chat 連携ガイド", "Google Chat 連携ガイド"],
  ["/docs/api", "番付API", "番付APIの使い方"],
  ["/about", "打鍵部について", "打鍵部について"],
  ["/terms", "利用規約", "利用規約"],
  ["/privacy", "プライバシーポリシー", "プライバシーポリシー"],
])("loads the matching public page and title at %s", async (path, title, heading) => {
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt(path);
  try {
    expect(document.title).toBe(title + " | 打鍵部");
    expect(host.querySelector("main h1")?.textContent).toBe(heading);
  } finally {
    unmount();
  }
});

it("explains the temporary host display and disposal independently of the code history", async () => {
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt("/privacy");
  try {
    expect(host.textContent).toContain("再表示を受け付けるのは募集中だけで、作成から最長60分");
    expect(host.textContent).toContain("結果発表後に主催者との通信が2分間途絶えた場合も部屋を閉じ");
    expect(host.textContent).toContain("タイマーが遅れた場合も期限以降は再表示を受け付けません");
    expect(host.textContent).toContain("データベースやブラウザの保存領域に記録しません");
    expect(host.textContent).not.toContain("合言葉そのものは保存しません");
    for (const term of ["初回開室から31日", "進行専任", "打鍵杯では対戦表", "不戦の回", "個人番付", "アカウントと席の対応", "24時間以内", "選手の退会後も"]) {
      expect(host.textContent).toContain(term);
    }
  } finally { unmount(); }
});

it("opens the About heading from the footer without skipping the article", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt("/terms");
  try {
    const about = host.querySelector<HTMLAnchorElement>('footer a[href="/about"]')!;
    expect(about.textContent).toBe("打鍵部について");
    about.focus();
    await act(async () => about.click());
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(location.pathname).toBe("/about");
    expect(document.activeElement).toBe(host.querySelector("main h1"));
  } finally {
    unmount();
  }
});

it.each(["https://dakenbu.com", ""])("opens the private contact from the privacy notice with APP_URL=%s", async appUrl => {
  vi.stubEnv("APP_URL", appUrl);
  vi.stubEnv("VITE_CONTACT_URL", "https://example.org/form");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt("/privacy");
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    const contact = host.querySelector<HTMLAnchorElement>('main a[href="/about#contact"]')!;
    expect(contact.textContent).toBe("お問い合わせ先");
    expect(host.textContent).toContain("送信元のメールアドレスとお問い合わせの内容");
    expect(host.textContent).toContain("お問い合わせへの返信");
    const issues = host.querySelector<HTMLAnchorElement>('main a[href$="/issues"]')!;
    expect(issues.target).toBe("_blank");
    expect(issues.querySelector('.page-link-icon[aria-hidden="true"]')).toBeTruthy();
    expect(issues.textContent).toContain("新しいタブで開く");
    const warning = issues.parentElement!.textContent!.replace("（新しいタブで開く）", "");
    for (const term of ["公開", "個人情報", "招待URL", "合言葉", "Webhook URL", "番付APIの専用キー"]) {
      expect(warning).toContain(term);
    }
    contact.focus();
    await act(async () => contact.click());
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(location.pathname + location.hash).toBe("/about#contact");
    const page = host.querySelector("article")!;
    expect(document.activeElement).toBe(page.querySelector("#contact"));
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    expect(page.querySelector('a[href="https://example.org/form"]')).toBeNull();
    expect(page.querySelector('#contact a[href$="/issues"]')!.parentElement!.textContent).toBe(warning);
    expect(page.textContent).toContain("藤本 純治");
    expect(page.textContent).toContain("私費で運営");
    expect(page.textContent).toContain("埼玉大学の公式サービスではありません");
    expect(page.textContent).toContain("Cloudflare");
    for (const href of ["https://jfujimo.to/", "https://spin.eeap.saitama-u.ac.jp/", "/open/often", "/guide/start", "/privacy"]) {
      expect(page.querySelector(`a[href="${href}"]`)).toBeTruthy();
    }
    const address = ["ask", "dakenbu.com"].join("@");
    expect(page.innerHTML).not.toContain(address);
    expect(page.querySelector('a[href^="mailto:"]')).toBeNull();
    const reveal = page.querySelector<HTMLButtonElement>('#contact button[type="button"]')!;
    expect(reveal.textContent).toBe("メールアドレスを表示");
    await act(async () => reveal.click());
    const mail = page.querySelector('#contact a[href^="mailto:"]')!;
    expect(mail.textContent).toBe(address);
    expect(mail.getAttribute("href")).toBe(`mailto:${address}`);
    expect(page.querySelector("#contact button")).toBeNull();
    expect(page.querySelector('#contact a[href="https://github.com/dakenbu/dakenbu/issues"]')).toBeTruthy();
    expect(document.activeElement).toBe(mail);
    expect(Array.from(page.querySelectorAll('a[href^="mailto:"]'), el => el.getAttribute("href"))).toEqual(["mailto:" + address]);
    expect(page.textContent?.match(/[\w.+-]+@[\w.-]+/g)).toEqual([address]);
    const about = host.querySelector<HTMLAnchorElement>('footer a[href="/about"]')!;
    about.focus();
    await act(async () => about.click());
    expect(location.pathname + location.hash).toBe("/about");
    expect(document.activeElement).toBe(page.querySelector("h1"));
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
    unmount();
  }
});

it.each(["", "https://typing.example.org/contact"])("shows only the site's own contact option for a self-hosted build (%s)", async url => {
  vi.stubEnv("APP_URL", "https://typing.example.org");
  vi.stubEnv("VITE_CONTACT_URL", url);
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt("/about/");
  try {
    const contact = host.querySelector("#contact")!;
    expect(contact.textContent).toContain("ご利用のサイトの運営者");
    expect(contact.querySelector("button")).toBeNull();
    expect(host.querySelector("article")!.innerHTML).not.toMatch(/藤本|埼玉大学|mailto:|メールアドレスを表示/);
    if (url) {
      expect(contact.querySelector('a[href="' + url + '"]')?.textContent).toBe("運営者に問い合わせる");
    } else {
      expect(contact.textContent).toContain("紹介した方");
      expect(contact.querySelectorAll('a:not([href$="/issues"])')).toHaveLength(0);
    }
  } finally {
    unmount();
  }
});

it.each(["/guide/room", "/guide/room/"])("explains each tab without requiring a room at %s", async path => {
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  const { host, unmount } = await renderAt(path);
  try {
    expect(document.title).toBe("ルーム設定ガイド | 打鍵部");
    expect(host.querySelector('footer a[href="/docs/api"] + a[href="/guide/room"]')?.textContent)
      .toBe("ルーム設定ガイド");
    const article = host.querySelector("article")!;
    expect(Array.from(article.querySelectorAll("h2"), h => h.textContent))
      .toEqual(["作成と招待", "全体練習", "大会の運営と参加", "操作回数の制限", "通知設定", "問題集", "基本設定"]);
    const tournament = article.querySelector("#tournaments")!;
    expect(tournament.querySelector('a[href="/dashboard?tab=organizer"]')).toBeTruthy();
    expect(tournament.textContent).toContain("打鍵部が承認");
    expect(tournament.textContent).toContain("選手として参加するだけなら申請は不要");
    expect(tournament.querySelector('a[href="/dashboard/tournaments"]')).toBeTruthy();
    for (const term of ["大会記録あり", "打鍵リレー", "打鍵杯", "3戦マッチ", "次も参加する", "ログインを確認する", "個人番付", "再読み込み", "未保存", "再試行", "31日後", "24時間以内"]) {
      expect(tournament.textContent).toContain(term);
    }
    const live = article.querySelector("#live")!.textContent;
    expect(live).toContain("2〜20人");
    expect(live).toContain("3文字の部屋番号");
    expect(live).toContain("「合言葉を表示」");
    expect(live).toContain("募集中に主催者だけが合言葉を見返せます");
    expect(live).toContain("最長10秒間");
    expect(live).toContain("ひらがなで『さくら』");
    expect(live).toContain("全角と半角、英字の大文字と小文字は区別します");
    expect(live).toContain("名前の入力中は席を確保しません");
    expect(live).toContain("「部屋番号＋合言葉」と「招待リンク＋合言葉」");
    expect(live).toContain("リンクに合言葉は含まれないので、別に伝えてください");
    expect(live).toContain("「招待リンクだけ」なら、リンクを知っている人は誰でも合言葉なしで参加できます");
    expect(live).toContain("準備OKの人でスタート");
    expect(live).toContain("一時ルームで交流戦を開く");
    expect(live).toContain("各チーム2〜10人の同人数");
    expect(live).toContain("チーム総得点");
    expect(live).toContain("「3戦マッチ」");
    expect(live).toContain("5分ずつ");
    expect(live).toContain("総合勝敗と表彰は出ません");
    expect(live).toContain("MVP");
    expect(live).toContain("殊勲賞");
    expect(live).toContain("1対1の勝ち数");
    expect(live).toContain("「打鍵リレー」");
    expect(live).toContain("2〜10チームで全区間の合計得点");
    expect(live).toContain("選手は合計20人まで");
    expect(live).toContain("進行専任の主催者は点差の基準を選べます");
    expect(live).toContain("比較できる相手の分だけ表示");
    expect(live).toContain("同時優勝");
    expect(live).toContain("「打鍵杯を開く」");
    expect(live).toContain("4人なら全2回、8人なら全3回、16人なら全4回");
    expect(live).toContain("負けても順位決定戦");
    expect(live).toContain("対戦相手がいないときも返答が必要");
    expect(live).toContain("主催者とその回に打つ選手だけ");
    expect(live).toContain("3秒で次の打者に交代");
    expect(live).toContain("申込時に打順も選びます");
    expect(live).toContain("点差は同じ秒の記録を比べ");
    expect(live).toContain("主催者とその区間の出場者だけ");
    expect(live).toContain("主催者と選手がそれぞれ名簿を確認");
    expect(live).toContain("結果を見られるのは主催者と名簿の選手だけ");
    expect(live).toContain("結果発表後に主催者との通信が2分間途絶えると");
    expect(article.querySelector('#live a[href="/live"]')).toBeTruthy();
    expect(live).toContain("初回も再戦も、作成から60分後までスタートできます");
    expect(live).toContain("通常は作成から60分で終了します");
    expect(live).toContain("作成から59分後に始めると61分後に終了します");
    expect(live).toContain("延長中に次の回は始められません");
    expect(live).toContain("募集中に主催者との通信が2分間途絶えると、一時ルームは終了します。");
    expect(live).toContain("画面上部の「一時ルームを終了」");
    expect(live).toContain("募集は10分間です");
    expect(live).toContain("全体練習の成績を保存する");
    expect(live).toContain("次に新しく募集するときはオフ");
    expect(live).toContain("週間・歴代の番付、番付API、チャット通知には使いません");
    for (const a of article.querySelectorAll("nav a")) {
      expect(article.querySelector(a.getAttribute("href")!)).toBeTruthy();
    }
    expect(article.querySelector('a[href="/docs/api"]')).toBeTruthy();
    const limits = article.querySelector("#large-groups")!;
    expect(limits.textContent).toContain("グローバルIPアドレス");
    expect(Array.from(limits.querySelectorAll("tbody tr"), row => row.textContent))
      .toEqual(["入室60秒間に60回", "プレイ開始60秒間に60回", "スコア送信60秒間に60回"]);
    expect(limits.textContent).toContain("ルームをまたいで");
  } finally {
    unmount();
  }
});

it.each([false, true])("links the introduction to examples, settings and the right account action (signed in: %s)", async signedIn => {
  const user = signedIn ? { id: "a", name: "管理者", email: "a@example.org", plan: "free" as const } : null;
  vi.spyOn(api, "getMe").mockResolvedValue({ user, googleEnabled: false });
  const { host, unmount } = await renderAt(signedIn ? "/guide/start/" : "/guide/start");
  try {
    const article = host.querySelector("article")!;
    expect(document.title).toContain("研究室・チームで打鍵部を始める");
    const controls = article.querySelectorAll("button");
    expect(controls.length).toBe(3);
    for (const [i, word] of ["先行研究の調査", "お疲れ様でした", "過学習"].entries()) {
      act(() => controls[i].click());
      expect(article.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
      expect(article.querySelector("figure")?.textContent).toContain(word);
    }
    expect(article.querySelectorAll("details")).toHaveLength(4);
    const capacity = article.querySelector('details a[href="/guide/room#large-groups"]')!.closest("details")!;
    expect(capacity.textContent).toContain("定員はありません");
    expect(capacity.textContent).toContain("60秒間に60回");
    expect(capacity.textContent).toContain("入室・プレイ開始・スコア送信");
    const demo = article.querySelector('a[href="/demo"]')!;
    expect(demo.textContent).toContain("登録せずに60秒試す");
    expect(demo.compareDocumentPosition(controls[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const intro = article.querySelector("ul")!;
    expect(intro.textContent).toContain("5ルームまで無料");
    expect(intro.textContent).toContain("メンバーは登録不要");
    expect(article.querySelector("section > ol")?.textContent).toContain("入室前でも番付");
    expect(Array.from(article.querySelectorAll("h2"), el => el.textContent))
      .toEqual(["ルームの活用例", "最初のプレイまで", "よくある質問"]);
    const guide = article.querySelector('a[href="/guide/room"]')!;
    const account = article.querySelector(".btn-keycap")!;
    expect(guide.textContent).toContain("ルーム設定ガイド");
    expect(account.getAttribute("href")).toBe(signedIn ? "/dashboard" : "/login?mode=register");
    for (const link of [demo, guide, account]) {
      expect(link.querySelector(".page-link-icon")).toBeTruthy();
      expect(link.textContent).not.toContain("新しいタブで開く");
    }
  } finally {
    unmount();
  }
});
