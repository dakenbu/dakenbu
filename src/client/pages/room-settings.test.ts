// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { DashboardPage } from "./DashboardPage";
import RoomAdminPage from "./RoomAdminPage";

let host: HTMLDivElement;
let root: Root;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
const click = (label: string) => act(async () => { button(label)!.click(); });
const keyField = () => host.querySelector<HTMLInputElement>('[aria-label="番付APIキー"]');
const nameField = () => host.querySelector<HTMLInputElement>("form input[required]")!;
const passField = () => host.querySelector<HTMLInputElement>('input[placeholder="変更する場合のみ入力"]')!;
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function detail(version: string | null, name = "研究室", hasPasscode = false): Awaited<ReturnType<typeof api.getRoomDetail>> {
  return {
    room: {
      id: "lab", slug: "sample", name, hasPasscode, rankingApiEnabled: Boolean(version), rankingKeyVersion: version,
      webhookUrlHint: null, webhookProvider: null, webhookEnabled: false,
      webhookChannelLabel: null, webhookWorkspaceName: null,
      notifyConfig: DEFAULT_NOTIFY_CONFIG, memberCount: 0, totalPlays: 0, createdAt: 0,
    },
    integrations: { slack: false, discord: false, teamsApp: false, teamsAppInstallUrl: null },
    notificationVersion: "",
    packs: [],
  };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  history.replaceState({}, "", "/dashboard/rooms/lab?tab=settings");
  vi.spyOn(api, "getRoomDetail").mockResolvedValue(detail(null));
  vi.spyOn(api, "changeRankingKey").mockResolvedValue({ key: "example", version: "v1" });
  vi.spyOn(api, "updateRoom").mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(RoomAdminPage, { roomId: "lab" })); });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("ignores a successful identity check that settles after logout in another tab", async () => {
  vi.useRealTimers();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const session = {
    user: { id: "teacher", name: "管理者", email: "admin@example.org", plan: "free" as const },
    googleEnabled: false,
  };
  let respond!: (value: typeof session) => void;
  const held = new Promise<typeof session>(resolve => { respond = resolve; });
  const getMe = vi.spyOn(api, "getMe").mockResolvedValueOnce(session).mockReturnValueOnce(held);
  const { App } = await import("../App");
  await act(async () => { root.render(createElement(App)); });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(nameField().value).toBe("研究室");

  await act(async () => { window.dispatchEvent(new Event("dakenbu-session-changed")); });
  expect(host.textContent).toContain("認証確認中");
  const signal = getMe.mock.calls[1][0]!;
  expect(signal.aborted).toBe(false);
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "dakenbu_logout" })); });
  expect(signal.aborted).toBe(true);
  expect(location.pathname).toBe("/login");
  expect(host.querySelector("main form")).not.toBeNull();

  // A completed request may still have a pending promise callback when the tab signs out.
  await act(async () => { respond(session); });
  expect(location.pathname).toBe("/login");
  expect(host.querySelector("main form")).not.toBeNull();
  expect(host.textContent).not.toContain("研究室");
});

function stubOrganizerAccess(userId: string) {
  vi.spyOn(api, "organizerAccess").mockResolvedValue({
    userId, status: "none", applicationId: null, requestedAt: null, decidedAt: null,
  });
}

async function deletionForm(target: string) {
  if (target === "account") {
    stubOrganizerAccess("teacher");
    vi.spyOn(api, "listRooms").mockResolvedValue({ rooms: [detail(null).room] });
    await act(async () => root.render(createElement(DashboardPage, {
      user: { id: "teacher", email: "teacher@example.com", name: "先生", plan: "free" },
      onAccountDeleted: vi.fn(),
    })));
    await click("アカウントを削除");
  }
  return target === "account" ? "完全に削除する" : "このルームを削除する";
}

it.each(["room", "account"])("keeps %s deletion guidance beside the action until retried or dismissed", async target => {
  const error = new ApiError("すでに削除処理中です。少し待ってから状態を確認してください。", 409);
  const label = await deletionForm(target);
  if (target === "account") vi.spyOn(api, "deleteAccount").mockRejectedValue(error);
  else vi.spyOn(api, "deleteRoom").mockRejectedValue(error);
  await click(label);
  act(() => { vi.advanceTimersByTime(5000); });
  const control = button(label)!;
  expect(control.disabled).toBe(false);
  const area = control.closest("form") ?? control.parentElement!;
  expect(area.querySelector('[role="alert"]')?.textContent).toBe(error.message);
  if (target === "account") {
    act(() => area.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
    await click("アカウントを削除");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  }
});

it.each(["room", "account"])("ends a stalled %s deletion without guessing the outcome or resending", async target => {
  const label = await deletionForm(target);
  const send = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  }));
  vi.stubGlobal("fetch", send);
  await click(label);
  expect(button("削除中…")?.disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
  const checkLogin = target === "account";
  expect(button(checkLogin ? "ログイン状態を確認" : label)?.disabled).toBe(false);
  if (checkLogin) expect(button(label)).toBeFalsy();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    checkLogin ? "削除できたか分かりません" : "確認できませんでした。画面を更新");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(send).toHaveBeenCalledOnce();
});

it("アカウント削除の結果を確かめられない間は再送せず、同じ管理者が改めて操作できる", async () => {
  const label = await deletionForm("account");
  const remove = vi.spyOn(api, "deleteAccount").mockRejectedValue(new ApiError("不明", 503));
  const me = vi.spyOn(api, "getMe").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ user: { id: "teacher", email: "teacher@example.invalid", name: "先生", plan: "free" },
      googleEnabled: false });
  const password = () => host.querySelector<HTMLInputElement>('input[type="password"]');
  type(password()!, "入力");
  await click(label);
  expect(password()).toBeNull();
  expect(me).not.toHaveBeenCalled();
  expect(button(label)).toBeFalsy();
  await click("ログイン状態を確認");
  expect(host.textContent).toContain("削除の結果はまだ分かりません");
  await click("ログイン状態を確認");
  expect(host.textContent).toContain("同じアカウントでログイン中");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await click("アカウントを削除");
  expect(password()?.value).toBe("");
  expect(remove).toHaveBeenCalledOnce();
  expect(me).toHaveBeenCalledTimes(2);
});

it("does not treat a stalled logout response body as a confirmation", async () => {
  const send = vi.fn(async (_url: string, options: RequestInit) => ({
    ok: true, status: 200, json: () => new Promise((_, reject) => {
      options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }),
  }));
  vi.stubGlobal("fetch", send);
  const check = expect(api.logout()).rejects.toThrow("unconfirmed");
  await vi.advanceTimersByTimeAsync(15000);
  expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
  await check;
  expect(send).toHaveBeenCalledOnce();
});

it.each(["room", "account"])("explains an unconfirmed %s deletion after a non-JSON gateway failure", async target => {
  const label = await deletionForm(target);
  const send = vi.fn().mockResolvedValueOnce(new Response("<html>Bad Gateway</html>", { status: 502 }));
  vi.stubGlobal("fetch", send);
  await click(label);
  const checkLogin = target === "account";
  expect(button(checkLogin ? "ログイン状態を確認" : label)?.disabled).toBe(false);
  if (checkLogin) expect(button(label)).toBeFalsy();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    checkLogin ? "削除できたか分かりません" : "確認できませんでした。画面を更新");
  expect(send).toHaveBeenCalledOnce();
});

it.each(["room", "account", "logout"])("requires an explicit confirmation for %s even with HTTP 200", async target => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const action = () => target === "room" ? api.deleteRoom("lab") : target === "account" ? api.deleteAccount() : api.logout();
  const unconfirmed = [
    "{", "{}", '{"ok":false}', '{"ok":null}', '{"ok":"true"}', '{"ok":"false"}',
    '{"ok":1}', '{"ok":"1"}', '{"ok":0}', '{"ok":"0"}',
  ];
  for (const body of unconfirmed) {
    send.mockResolvedValueOnce(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(action(), body).rejects.toThrow("unconfirmed");
  }
  send.mockResolvedValueOnce(Response.json({ ok: true }));
  await expect(action()).resolves.toEqual({ ok: true });
  expect(send).toHaveBeenCalledTimes(unconfirmed.length + 1);
});

it("does not discard a one-time key or repeat a confirmed save when the following read fails", async () => {
  await click("有効にしてキーを発行");
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new ApiError("temporary", 503))
    .mockResolvedValueOnce(detail("v1", "新名称"));
  type(nameField(), "新名称");
  await click("基本設定を保存");
  expect(keyField()?.closest("[inert]")).toBeTruthy();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("最新の設定を取得できません");
  await click("もう一度試す");
  expect(keyField()?.value).toBe("example");
  expect(nameField().value).toBe("新名称");
  expect(api.changeRankingKey).toHaveBeenCalledOnce();
  expect(api.updateRoom).toHaveBeenCalledOnce();
});

it.each([401, 403, 404])("hides all previous settings if access is lost on refresh (%i)", async status => {
  await click("有効にしてキーを発行");
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new ApiError("gone", status));
  await click("基本設定を保存");
  expect(keyField()).toBeNull();
  expect(host.textContent).not.toContain("研究室");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(status === 401 ? "/login" : "/dashboard");
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
});

it("does not advance the version of draft notifications on another settings refresh", async () => {
  const save = vi.spyOn(api, "saveNotifications");
  await click("通知設定");
  const each = () => host.querySelector<HTMLButtonElement>('[aria-label="全プレイ結果を毎回通知"]')!;
  await act(async () => each().click());
  await click("基本設定");
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce({ ...detail(null), notificationVersion: "changed" });
  await click("基本設定を保存");
  await click("通知設定");
  expect(each().getAttribute("aria-checked")).toBe("true");
  expect(each().closest("form")?.hasAttribute("inert")).toBe(true);
  await click("通知設定を保存");
  expect(save).not.toHaveBeenCalled();
  await click("下書きを破棄して最新の設定を表示");
  expect(each().getAttribute("aria-checked")).toBe("false");
  expect(each().closest("form")?.hasAttribute("inert")).toBe(false);
});

it("requires saving or discarding notification edits before using a separate connection flow", async () => {
  const info = detail(null);
  info.notificationVersion = "first";
  info.integrations.slack = info.integrations.discord = true;
  Object.assign(info.room, { webhookProvider: "slack", webhookUrlHint: "Slack", webhookEnabled: true,
    notifyConfig: { ...DEFAULT_NOTIFY_CONFIG, onEveryPlay: true } });
  vi.mocked(api.getRoomDetail).mockResolvedValue(info);
  await act(async () => root.render(createElement(RoomAdminPage, { key: "connected", roomId: "lab" })));
  await click("通知設定");
  const links = () => host.querySelectorAll('a[href^="/api/integrations/"]');
  const event = host.querySelector<HTMLButtonElement>('[aria-label="全プレイ結果を毎回通知"]')!;
  const save = vi.spyOn(api, "saveNotifications");
  expect(links()).toHaveLength(2);
  for (const link of links()) expect(link.getAttribute("href")).toContain("roomId=lab&version=first");
  await act(async () => event.click());
  expect(event.getAttribute("aria-checked")).toBe("false");
  expect(links()).toHaveLength(0);
  for (const label of ["Teams に追加", "Google Chat に追加", "解除"]) {
    expect(button(label)?.disabled).toBe(true);
    await click(label);
  }
  expect(window.confirm).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  await click("変更を破棄");
  expect(event.getAttribute("aria-checked")).toBe("true");
  expect(links()).toHaveLength(2);
  expect(button("解除")?.disabled).toBe(false);
  const url = host.querySelector<HTMLInputElement>("#webhook-url")!;
  type(url, "https://example.invalid/");
  expect(links()).toHaveLength(0);
  type(url, "");
  expect(links()).toHaveLength(2);
});

it("ties a Teams code to the version on screen and closes the dialog on conflict", async () => {
  const info = detail(null);
  info.notificationVersion = "before";
  info.integrations.teamsApp = true;
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(info).mockResolvedValue({ ...info, notificationVersion: "after" });
  const issue = vi.spyOn(api, "createTeamsLinkCode").mockRejectedValue(new ApiError("設定に変更があります", 409));
  await act(async () => root.render(createElement(RoomAdminPage, { key: "teams", roomId: "lab" })));
  await click("通知設定");
  await click("Teams に追加");
  expect(issue).toHaveBeenCalledExactlyOnceWith("lab", "before", expect.any(AbortSignal));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("設定に変更があります");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await click("Teams に追加");
  expect(issue).toHaveBeenLastCalledWith("lab", "after", expect.any(AbortSignal));
  expect(issue).toHaveBeenCalledTimes(2);
});

it.each(["settings", "room", "key", "notifications", "pack"])("clears private controls on a rejected session (%s)", async target => {
  const expired = new ApiError("セッション切れ", 401);
  await click("有効にしてキーを発行");
  expect(keyField()).not.toBeNull();
  if (target === "settings") {
    vi.mocked(api.updateRoom).mockRejectedValueOnce(expired);
    await click("基本設定を保存");
  } else if (target === "key") {
    vi.mocked(api.changeRankingKey).mockRejectedValueOnce(expired);
    await click("キーを再発行");
  } else if (target === "room") {
    vi.spyOn(api, "deleteRoom").mockRejectedValueOnce(expired);
    await click("このルームを削除する");
  } else if (target === "notifications") {
    vi.spyOn(api, "saveNotifications").mockRejectedValueOnce(expired);
    await click("通知設定");
    await click("通知設定を保存");
  } else {
    vi.spyOn(api, "createPack").mockRejectedValueOnce(expired);
    await click("問題集（専用 0 ／ 標準 0）");
    await click("＋ カスタム問題集を作る");
    type(nameField(), "研究室");
    for (const key of ["表示", "読み"]) {
      host.querySelectorAll<HTMLInputElement>(`input[placeholder^="${key}"]`).forEach((input, i) => type(input, String(i)));
    }
    await click("問題集を保存");
  }
  expect(keyField()).toBeNull();
  expect(host.querySelector("form")).toBeNull();
  expect(host.querySelector('a[href="/login"]')?.textContent).toBe("ログインし直す");
  expect(api.getRoomDetail).toHaveBeenCalledOnce();
});

it.each([true, false])("distinguishes an incorrect password from an expired session on account deletion (%s)", async wrong => {
  const submit = await deletionForm("account");
  vi.spyOn(api, "deleteAccount").mockRejectedValueOnce(new ApiError("確認失敗", 401, wrong ? "incorrect_password" : undefined));
  await click(submit);
  expect(!!host.querySelector('a[href="/login"]')).toBe(!wrong);
  expect(!!button(submit)).toBe(wrong);
});

it("only saves the connection on the initial setup step", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  history.replaceState({}, "", "/dashboard/rooms/lab?setup=notify");
  const save = vi.spyOn(api, "saveNotifications").mockResolvedValue({ ok: true });
  await act(async () => root.render(createElement(RoomAdminPage, { key: "setup", roomId: "lab" })));
  const url = "https://example.invalid/sample";
  type(host.querySelector<HTMLInputElement>("#webhook-url")!, url);
  await click("通知先を保存");
  expect(save).toHaveBeenCalledExactlyOnceWith("lab", { version: "", url, enabled: true, notifyConfig: undefined });
  expect(api.updateRoom).not.toHaveBeenCalled();
});

it("keeps a newly issued key through renames and passcode changes without a revocation prompt", async () => {
  await click("有効にしてキーを発行");
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v1", "新名称"));
  type(nameField(), "新名称");
  await click("基本設定を保存");
  expect(keyField()?.value).toBe("example");
  for (const passcode of ["test-pass", "new-pass"]) {
    vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v1", "新名称", true));
    type(passField(), passcode);
    await click("基本設定を保存");
    expect(api.updateRoom).toHaveBeenLastCalledWith("lab", { name: "新名称", passcode });
    expect(passField().value).toBe("");
    expect(keyField()?.value).toBe("example");
  }
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v1", "新名称"));
  await click("合言葉を解除");
  expect(button("合言葉を解除")).toBeUndefined();
  expect(keyField()?.value).toBe("example");
  expect(window.confirm).not.toHaveBeenCalled();
  expect(api.changeRankingKey).toHaveBeenCalledTimes(1);
});

it("hides a key rotated in another tab while saving a passcode", async () => {
  await click("有効にしてキーを発行");
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v2", "研究室", true));
  type(passField(), "test-pass");
  await click("基本設定を保存");
  expect(keyField()).toBeNull();
  expect(button("合言葉を解除")).toBeDefined();
  expect(button("キーを再発行")).toBeDefined();
});

it("updates the name and hides an obsolete key after a conflicting rotation", async () => {
  await click("有効にしてキーを発行");
  vi.mocked(api.changeRankingKey).mockRejectedValueOnce(new ApiError("設定が変更されました", 409));
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v2", "別の名前"));
  await click("キーを再発行");
  expect(nameField().value).toBe("別の名前");
  expect(keyField()).toBeNull();
  expect(host.textContent).toContain("設定が変更されました");
  vi.mocked(api.changeRankingKey).mockResolvedValueOnce({ key: null, version: null });
  await click("無効にする");
  expect(api.changeRankingKey).toHaveBeenLastCalledWith("lab", { action: "revoke", version: "v2" });
});

it.each([new TypeError("offline"), new ApiError("unknown", 500)])("resyncs after an uncertain issue without retrying the write (%s)", async error => {
  vi.mocked(api.changeRankingKey).mockRejectedValueOnce(error);
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v2"));
  await click("有効にしてキーを発行");
  expect(api.changeRankingKey).toHaveBeenCalledTimes(1);
  expect(button("キーを再発行")).toBeDefined();
  expect(keyField()).toBeNull();
  expect(host.textContent).toContain("キーを保存できなかった場合は再発行");
});

it.each([
  ["有効にしてキーを発行", null, "無効です"],
  ["有効にしてキーを発行", "v1", "キーを保存できなかった場合は再発行"],
  ["キーを再発行", "v2", "キーを保存できなかった場合は再発行"],
  ["キーを再発行", "v1", "有効です"],
  ["無効にする", null, "無効です"],
] as const)("番付APIの変更結果を設定だけの再取得で確認する %s %s", async (action, version, result) => {
  if (action !== "有効にしてキーを発行") await click("有効にしてキーを発行");
  type(nameField(), "変更中");
  type(passField(), "編集中");
  vi.mocked(api.changeRankingKey).mockClear().mockRejectedValueOnce(new TypeError("offline"));
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new TypeError("offline"))
    .mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(detail(version));
  await click(action);
  for (let i = 0; i < 2; i++) {
    expect(host.textContent).toContain("未確認");
    expect(document.activeElement?.querySelector('[role="alert"]')?.textContent).toContain("番付APIの変更結果が分かりません");
    expect(host.textContent).not.toContain("画面を再読み込み");
    expect(nameField().closest("[inert]")).not.toBeNull();
    expect(keyField()).toBeNull();
    await click("もう一度試す");
  }
  expect(nameField().closest("[inert]")).toBeNull();
  expect(nameField().value).toBe("変更中");
  expect(passField().value).toBe("編集中");
  expect(keyField()).toBeNull();
  expect(host.textContent).toContain(result);
  expect(host.textContent).not.toContain("未確認");
  expect(host.textContent).not.toContain("もう一度試す");
  expect(api.changeRankingKey).toHaveBeenCalledTimes(1);
});

it("番付APIの競合理由は設定を取得できない間も残す", async () => {
  vi.mocked(api.changeRankingKey).mockRejectedValueOnce(new ApiError("設定が変更されました", 409));
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(detail("v2"));
  await click("有効にしてキーを発行");
  expect(host.textContent).toContain("設定が変更されました");
  await click("もう一度試す");
  expect(host.textContent).toContain("設定が変更されました");
  expect(button("キーを再発行")).toBeDefined();
  expect(api.changeRankingKey).toHaveBeenCalledOnce();
});

it.each([
  ["操作", 401], ["操作", 403], ["操作", 404],
  ["自動取得", 401], ["自動取得", 403], ["自動取得", 404],
  ["再取得", 401], ["再取得", 403], ["再取得", 404],
] as const)("番付APIの%sでアクセスが失われたら設定を閉じる %i", async (step, status) => {
  await click("有効にしてキーを発行");
  const denied = new ApiError("利用できません", status);
  vi.mocked(api.changeRankingKey).mockRejectedValueOnce(step === "操作" ? denied : new TypeError("offline"));
  if (step === "再取得") vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new TypeError("offline"));
  if (step !== "操作") vi.mocked(api.getRoomDetail).mockRejectedValueOnce(denied);
  await click("無効にする");
  if (step === "再取得") await click("もう一度試す");
  expect(nameField()).toBeNull();
  expect(keyField()).toBeNull();
  expect(button("もう一度試す")).toBeUndefined();
  expect(host.querySelector("a")?.getAttribute("href")).toBe(status === 401 ? "/login" : "/dashboard");
});

it("opens the room guide separately while editing settings", () => {
  expect(host.querySelector('a[href="/guide/room"]')?.getAttribute("target")).toBe("_blank");
});

it("keeps incomplete and untypeable manual rows visible until corrected, then saves normalized readings", async () => {
  const create = vi.spyOn(api, "createPack").mockResolvedValue({ packId: "new" });
  await click("問題集（専用 0 ／ 標準 0）");
  await click("＋ カスタム問題集を作る");
  type(nameField(), "研究室");
  await click("＋ 行を追加");
  const displays = host.querySelectorAll<HTMLInputElement>('input[placeholder^="表示"]');
  const readings = host.querySelectorAll<HTMLInputElement>('input[placeholder^="読み"]');
  for (let i = 0; i < 4; i++) {
    type(displays[i], "用語" + i);
    if (i < 3) type(readings[i], "ＡＰＩ  れんけい");
  }
  await click("問題集を保存");
  expect(host.textContent).toContain("4問目のよみがなが空");
  expect(host.textContent).toContain("現在 4 問");
  type(readings[3], "研究");
  await click("問題集を保存");
  expect(host.textContent).toContain("4問目のよみがなに漢字");
  expect(create).not.toHaveBeenCalled();
  type(readings[3], "Ｇｉｔ　Ｃｏｍｍｉｔ");
  await click("問題集を保存");
  expect(create.mock.calls[0][1].words.map(w => w.reading))
    .toEqual(["apiれんけい", "apiれんけい", "apiれんけい", "git commit"]);
});

it.each(["created", "unavailable"])("preserves a new draft and prevents a blind second POST after a lost receipt (%s)", async state => {
  const words = ["a", "b", "c"].map(id => ({ id, display: id, reading: id }));
  const latest = detail(null);
  latest.packs.push({
    id: "saved", title: "研究室", description: "", editVersion: "v1", roomId: "lab", visibility: "private",
    isActive: true, wordCount: 3, createdAt: 1, words,
  });
  if (state === "created") vi.mocked(api.getRoomDetail).mockResolvedValueOnce(latest);
  else vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new Error("offline"));
  const send = vi.fn().mockResolvedValueOnce(new Response('{"packId":', { status: 201 }))
    .mockResolvedValueOnce(Response.json({ packId: "confirmed" }, { status: 201 }));
  vi.stubGlobal("fetch", send);
  await click("問題集（専用 0 ／ 標準 0）");
  await click("＋ カスタム問題集を作る");
  type(nameField(), "研究室");
  for (const key of ["表示", "読み"]) {
    host.querySelectorAll<HTMLInputElement>(`input[placeholder^="${key}"]`).forEach((input, i) => type(input, words[i].id));
  }
  await click("問題集を保存");
  act(() => { vi.advanceTimersByTime(5000); });
  expect(nameField().value).toBe("研究室");
  if (state === "unavailable") {
    expect(nameField().closest("[inert]")).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("再取得するまで操作を停止");
    await click("もう一度試す");
    expect(nameField().closest("[inert]")).toBeNull();
    expect(nameField().value).toBe("研究室");
    expect(send).toHaveBeenCalledOnce();
  }
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("作成を確認できませんでした");
  expect(alert.textContent).toContain(state === "created" ? "同じタイトルとお題" : "一覧を取得できませんでした");
  expect(alert.querySelector("a")?.getAttribute("href")).toBe("/dashboard/rooms/lab?tab=packs");
  expect(button("問題集を保存")?.disabled).toBe(true);
  act(() => { nameField().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(send).toHaveBeenCalledOnce();
  if (state === "created") {
    await click("キャンセル");
    expect(host.textContent).toContain("専用 1");
  } else {
    await act(async () => alert.querySelector<HTMLInputElement>("input")!.click());
    await click("問題集を保存");
    expect(send).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("カスタム問題集を作成しました");
  }
});

it("updates the list without replacing an edited draft after an uncertain PUT", async () => {
  const page = detail(null);
  const words = ["a", "b", "c"].map(id => ({ id, display: id, reading: id }));
  page.packs.push({
    id: "old", title: "公開版", description: "", editVersion: "v1", roomId: "lab", visibility: "private",
    isActive: true, wordCount: 3, createdAt: 1, words,
  });
  const latest = { ...page, packs: [{ ...page.packs[0], title: "改題後", editVersion: "v2" }] };
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(page).mockResolvedValue(latest);
  const save = vi.spyOn(api, "updatePack").mockRejectedValueOnce(new TypeError("offline"))
    .mockRejectedValueOnce(new ApiError("変更済み", 409)).mockResolvedValue({ ok: true });
  await act(async () => root.render(createElement(RoomAdminPage, { roomId: "lab", key: "lost-edit" })));
  await click("問題集（専用 1 ／ 標準 0）");
  await click("編集");
  type(nameField(), "手元の変更");
  await click("問題集を保存");
  act(() => { vi.advanceTimersByTime(5000); });
  expect(nameField().value).toBe("手元の変更");
  expect(host.querySelector('[role="alert"] a')?.getAttribute("href")).toBe("/dashboard/rooms/lab?tab=packs");
  expect(save).toHaveBeenCalledOnce();
  await click("問題集を保存");
  expect(save.mock.calls[1][2].editVersion).toBe("v1");
  await click("キャンセル");
  await click("編集");
  expect(nameField().value).toBe("改題後");
  await click("問題集を保存");
  expect(save.mock.calls[2][2].editVersion).toBe("v2");
});

it("shows Friday noon JST on the weekly digest switch", async () => {
  await click("通知設定");
  const label = "週次まとめ（毎週金曜 12:00 JST）";
  expect(host.textContent).toContain(label);
  expect(host.querySelector(`[role="switch"][aria-label="${label}"]`)).not.toBeNull();
});

it.each([
  ["テスト送信", "truncated"],
  ["週次まとめを今すぐ送信", "truncated"],
  ["テスト送信", "unconfirmed"],
  ["週次まとめを今すぐ送信", "unconfirmed"],
  ["週次まとめを今すぐ送信", "lost-error-body"],
])("keeps delivery confirmation guidance after a broken response (%s, %s)", async (label, mode) => {
  const info = detail(null);
  info.room.webhookProvider = "slack";
  info.room.webhookVersion = "v".repeat(43);
  info.room.webhookUrlHint = "Slack";
  info.room.webhookEnabled = true;
  vi.mocked(api.getRoomDetail).mockResolvedValue(info);
  const send = vi.fn().mockResolvedValueOnce(mode === "truncated" ? new Response('{"ok":')
    : mode === "lost-error-body" ? new Response('{"error":', { status: 400 })
    : Response.json({ error: "通知先の応答なし", code: "delivery_unconfirmed" }, { status: 400 }));
  vi.stubGlobal("fetch", send);
  await act(async () => root.render(createElement(RoomAdminPage, { roomId: "lab", key: "delivery" })));
  await click("通知設定");
  await click(label);
  act(() => { vi.advanceTimersByTime(5000); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("再送する前に通知先を確認してください");
  expect(host.textContent).not.toContain("送信しました");
  expect(send).toHaveBeenCalledOnce();
  expect(new Headers(send.mock.calls[0][1].headers).get("X-Webhook-Version")).toBe(info.room.webhookVersion);
  expect(button(label)?.disabled).toBe(true);
  await click("確認しました");
  expect(button(label)?.disabled).toBe(false);
  expect(send).toHaveBeenCalledOnce();
});

it.each(["remove", "replace", "late", "settings"])("keeps an uncertain delivery tied to its destination (%s)", async change => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const info = detail(null);
  info.room.webhookProvider = "slack";
  info.room.webhookUrlHint = "Slack";
  info.room.webhookEnabled = true;
  vi.mocked(api.getRoomDetail).mockResolvedValue(info);
  vi.spyOn(api, "saveNotifications").mockResolvedValue({ ok: true });
  let lose!: (error: Error) => void;
  const send = vi.spyOn(api, "testWebhook").mockImplementation(() => new Promise((_, reject) => { lose = reject; }));
  await act(async () => root.render(createElement(RoomAdminPage, { roomId: "lab", key: "channel" })));
  await click("通知設定");
  await click("テスト送信");
  if (change !== "late") {
    await act(async () => lose(new TypeError("offline")));
    expect(button("確認しました")).toBeTruthy();
  }
  if (change === "remove") {
    vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail(null));
    await click("解除");
    expect(button("テスト送信")).toBeUndefined();
  } else {
    if (change !== "settings") type(host.querySelector<HTMLInputElement>("#webhook-url")!, "https://example.invalid/new");
    await click("通知設定を保存");
    if (change === "late") await act(async () => lose(new TypeError("offline")));
    expect(button("テスト送信")?.disabled).toBe(change === "settings");
  }
  expect(!!button("確認しました")).toBe(change === "settings");
  expect(send).toHaveBeenCalledOnce();
});

it.each(["cancelled", "invalid_state"])("explains a callback with no matching room on the dashboard (%s)", async reason => {
  history.replaceState({}, "", "/dashboard?integration_error=" + reason);
  stubOrganizerAccess("user");
  vi.spyOn(api, "listRooms").mockResolvedValue({ rooms: [] });
  await act(async () => root.render(createElement(DashboardPage, {
    user: { id: "user", name: "部員", email: "user@example.org", plan: "free" }, onAccountDeleted: vi.fn(),
  })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(reason === "cancelled" ? "キャンセル" : "通知設定");
});

it("can hide a legacy pack without resubmitting its invalid reading, using the original edit version", async () => {
  const page = detail(null);
  page.packs.push({
    id: "old", title: "古い問題集", description: "", editVersion: "v1", roomId: "lab", visibility: "private",
    isActive: true, wordCount: 3, createdAt: 1, words: ["ゐ", "研究", "あ い"].map((reading, i) => ({
      id: String(i), display: reading, reading,
    })),
  });
  vi.mocked(api.getRoomDetail).mockResolvedValue(page);
  const update = vi.spyOn(api, "updatePack").mockResolvedValue({ ok: true });
  await act(async () => root.render(createElement(RoomAdminPage, { roomId: "lab", key: "legacy" })));
  await click("問題集（専用 1 ／ 標準 0）");
  await click("編集");
  await act(async () => host.querySelector<HTMLInputElement>('form input[type="checkbox"]')!.click());
  await click("問題集を保存");
  expect(update.mock.calls[0][2]).toMatchObject({ editVersion: "v1", isActive: false });
  expect(update.mock.calls[0][2].words).toBeUndefined();
});

it("does not advance the edit version of an open form when notification settings refresh room data", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const initial = detail(null);
  const words = ["a", "b", "c"].map(id => ({ id, display: id, reading: id }));
  initial.packs.push({
    id: "old", title: "公開版", description: "", editVersion: "v1", roomId: "lab", visibility: "private",
    isActive: true, wordCount: 3, createdAt: 1, words,
  });
  const refreshed = detail(null);
  refreshed.packs.push({ ...initial.packs[0], title: "下書き", editVersion: "v2", isActive: false, words: [...words].reverse() });
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(initial).mockResolvedValue(refreshed);
  vi.spyOn(api, "saveNotifications").mockResolvedValue({ ok: true });
  const save = vi.spyOn(api, "updatePack").mockRejectedValue(new ApiError("別の画面で更新されました", 409));
  await act(async () => root.render(createElement(RoomAdminPage, { roomId: "lab", key: "editing" })));
  await click("問題集（専用 1 ／ 標準 0）");
  await click("編集");
  type(nameField(), "編集中");
  await click("通知設定");
  await click("通知設定を保存");
  await click("問題集（専用 1 ／ 標準 0）");
  await click("問題集を保存");
  expect(save.mock.calls[0][2].editVersion).toBe("v1");
  expect(save.mock.calls[0][2].words).toBeUndefined();
  expect(nameField().value).toBe("編集中");
  expect(host.textContent).toContain("別の画面で更新されました");
});

it.each([true, false])("基本設定の保存結果が分からないとき、保存先の表示と下書きを区別する（変更済み %s）", async changed => {
  vi.mocked(api.updateRoom).mockRejectedValueOnce(new TypeError("offline"));
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail(null, changed ? "新名称" : "研究室", changed));
  type(nameField(), "新名称");
  type(passField(), "変更中");
  await click("基本設定を保存");
  const message = host.querySelector('[role="alert"]')?.textContent;
  expect(message).toContain("ページ上部のルーム名");
  expect(message).toContain("合言葉欄の「現在」");
  expect(message).toContain("設定の有無");
  expect(message).toContain("入力内容は残っています");
  expect(host.querySelector("h1")?.textContent).toBe(changed ? "新名称" : "研究室");
  expect(host.textContent).toContain(changed ? "現在：設定済み" : "現在：未設定");
  expect(nameField().value).toBe("新名称");
  expect(passField().value).toBe("変更中");
  expect(api.updateRoom).toHaveBeenCalledOnce();
});

it("基本設定の再取得失敗時は上部から設定だけを読み込み直す", async () => {
  vi.mocked(api.updateRoom).mockRejectedValueOnce(new TypeError("offline"));
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(detail(null, "保存済み", true));
  type(nameField(), "新名称");
  type(passField(), "変更中");
  await click("基本設定を保存");
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.closest("[inert]")).toBeNull();
  expect(alert.textContent).toContain("保存結果");
  expect(alert.textContent).toContain("もう一度試す");
  expect(alert.textContent).not.toContain("ページ上部のルーム名");
  expect(nameField().closest("[inert]")).not.toBeNull();
  await click("もう一度試す");
  expect(nameField().closest("[inert]")).toBeNull();
  expect(nameField().value).toBe("新名称");
  expect(passField().value).toBe("変更中");
  expect(host.querySelector("h1")?.textContent).toBe("保存済み");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("ページ上部のルーム名");
  expect(api.updateRoom).toHaveBeenCalledOnce();
});

it.each([400, 409])("基本設定の拒否と競合は従来どおり理由を示す %i", async status => {
  vi.mocked(api.updateRoom).mockRejectedValueOnce(new ApiError("既存の理由", status));
  type(nameField(), "変更中");
  await click("基本設定を保存");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("既存の理由");
  expect(nameField().value).toBe("変更中");
  expect(api.updateRoom).toHaveBeenCalledOnce();
  expect(api.getRoomDetail).toHaveBeenCalledTimes(status === 409 ? 2 : 1);
});

for (const [entry, value] of [
  ["手動", "https://example.invalid/placeholder"],
  ["初期設定", "https://example.invalid/placeholder"],
  ["Teams", "https://mock.environment.api.powerplatform.com/placeholder"],
  ["Google Chat", "https://chat.googleapis.com/v1/spaces/placeholder/messages?key=dummy&token=dummy"],
]) {
  it.each([true, false])(`${entry}の通知先の保存後は設定確認を先に案内する（競合 %s）`, async conflict => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const save = vi.spyOn(api, "saveNotifications")
      .mockRejectedValueOnce(conflict ? new ApiError("競合", 409) : new TypeError("offline"));
    const setup = entry === "初期設定";
    const modal = entry === "Teams" || entry === "Google Chat";
    if (setup) {
      history.replaceState({}, "", "/dashboard/rooms/lab?setup=notify");
      await act(async () => root.render(createElement(RoomAdminPage, { key: "setup", roomId: "lab" })));
    } else await click("通知設定");
    const field = () => host.querySelector<HTMLInputElement>(modal ? '[role="dialog"] input' : "#webhook-url")!;
    if (modal) await click(entry + " に追加");
    type(field(), value);
    await click(modal ? entry + " に連携する" : setup ? "通知先を保存" : "通知設定を保存");
    expect(save).toHaveBeenCalledOnce();
    const notice = host.querySelector('[role="alert"]')!.textContent!;
    expect(notice).toContain(conflict ? "変更されていたため保存しませんでした" : "保存結果を確認できませんでした");
    expect(notice).toContain("URLの入力欄は空になりました");
    expect(notice).toMatch(/連携状況.*確認.*変更する場合.*URLをもう一度入力/);
    expect(notice.includes("通知条件")).toBe(!setup);
    expect(notice).not.toContain(value);
    if (modal) await click(entry + " に追加");
    expect(field().value).toBe("");
  });
}

it.each(["通知条件", "解除", "入力拒否"])("%sではURLの再入力を案内しない", async action => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const info = detail(null);
  info.room.webhookProvider = "slack";
  info.room.webhookUrlHint = "Slack";
  vi.mocked(api.getRoomDetail).mockResolvedValue(info);
  await act(async () => root.render(createElement(RoomAdminPage, { key: "channel", roomId: "lab" })));
  await click("通知設定");
  const reject = action === "入力拒否";
  const save = vi.spyOn(api, "saveNotifications")
    .mockRejectedValueOnce(reject ? new ApiError("入力を確認", 400) : new TypeError("offline"));
  const field = () => host.querySelector<HTMLInputElement>("#webhook-url")!;
  if (reject) type(field(), "https://example.invalid/placeholder");
  if (action === "通知条件") await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="全プレイ結果を毎回通知"]')!.click());
  await click(action === "解除" ? "解除" : "通知設定を保存");
  expect(save).toHaveBeenCalledOnce();
  const notice = host.querySelector('[role="alert"]')!.textContent!;
  expect(notice).toContain(reject ? "入力を確認" : "保存結果を確認できませんでした");
  expect(notice).not.toContain("URLをもう一度入力");
  expect(field().value).toBe(reject ? "https://example.invalid/placeholder" : "");
});
