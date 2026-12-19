// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import { api, ApiError } from "../lib/api";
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

it("resyncs a stale passcode save and requires a new, confirmed save with the latest version", async () => {
  vi.mocked(api.updateRoom).mockRejectedValueOnce(new ApiError("保存が競合しました", 409));
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v2", "別タブの名前"));
  type(passField(), "test-pass");
  await click("基本設定を保存");
  expect(api.updateRoom).toHaveBeenCalledWith("lab", expect.objectContaining({ rankingKeyVersion: null }));
  expect(nameField().value).toBe("別タブの名前");
  expect(passField().value).toBe("test-pass");
  expect(host.textContent).toContain("保存が競合しました");
  expect(button("キーを再発行")).toBeDefined();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await click("基本設定を保存");
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("失効"));
  expect(api.updateRoom).toHaveBeenCalledTimes(1);
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail(null, "別タブの名前", true));
  await click("基本設定を保存");
  expect(api.updateRoom).toHaveBeenLastCalledWith("lab", {
    name: "別タブの名前", passcode: "test-pass", rankingKeyVersion: "v2",
  });
  expect(passField().value).toBe("");
  expect(button("合言葉を解除")).toBeDefined();
});

it("keeps a newly issued key through a rename and removes it on passcode setup and removal", async () => {
  await click("有効にしてキーを発行");
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail("v1", "新名称"));
  type(nameField(), "新名称");
  await click("基本設定を保存");
  expect(keyField()?.value).toBe("example");
  vi.mocked(api.getRoomDetail).mockResolvedValueOnce(detail(null, "新名称", true));
  type(passField(), "test-pass");
  await click("基本設定を保存");
  expect(keyField()).toBeNull();
  await click("合言葉を解除");
  expect(keyField()).toBeNull();
  expect(button("有効にしてキーを発行")).toBeDefined();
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
