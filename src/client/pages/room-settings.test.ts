// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { DashboardPage } from "./DashboardPage";
import { RoomAdminPage } from "./RoomAdminPage";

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

async function deletionForm(target: string) {
  if (target === "account") {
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
  const error = new ApiError("削除の完了を確認できませんでした。画面を更新してください。", 503);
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
  expect(button(label)?.disabled).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("確認できませんでした。画面を更新");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(send).toHaveBeenCalledOnce();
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
  expect(button(label)?.disabled).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("確認できませんでした。画面を更新");
  expect(send).toHaveBeenCalledOnce();
});

it.each(["room", "account", "logout"])("requires an explicit confirmation for %s even with HTTP 200", async target => {
  const send = vi.fn().mockResolvedValueOnce(new Response("{")).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", send);
  const action = () => target === "room" ? api.deleteRoom("lab") : target === "account" ? api.deleteAccount() : api.logout();
  await expect(action()).rejects.toThrow();
  await expect(action()).resolves.toEqual({ ok: true });
  expect(send).toHaveBeenCalledTimes(2);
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

it("explains when the latest state cannot be retrieved", async () => {
  vi.mocked(api.changeRankingKey).mockRejectedValueOnce(new TypeError("offline"));
  vi.mocked(api.getRoomDetail).mockRejectedValueOnce(new TypeError("offline"));
  await click("有効にしてキーを発行");
  expect(host.textContent).toContain("画面を再読み込み");
  expect(api.changeRankingKey).toHaveBeenCalledTimes(1);
});

it("opens the room guide separately while editing settings", () => {
  expect(host.querySelector('a[href="/guide/room"]')?.getAttribute("target")).toBe("_blank");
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
  vi.spyOn(api, "saveWebhook").mockResolvedValue({ ok: true, webhook: null });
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
  vi.spyOn(api, "listRooms").mockResolvedValue({ rooms: [] });
  await act(async () => root.render(createElement(DashboardPage, {
    user: { id: "user", name: "部員", email: "user@example.org", plan: "free" }, onAccountDeleted: vi.fn(),
  })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(reason === "cancelled" ? "キャンセル" : "通知設定");
});
