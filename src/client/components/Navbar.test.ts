// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthUser } from "../../shared/types";
import { Navbar } from "./Navbar";

const user: AuthUser = { id: "teacher", name: "先生", email: "teacher@example.com", plan: "free" };
const onLogout = vi.fn();
let container: HTMLDivElement;
let root: Root;
const show = (current: AuthUser | null) => act(async () => {
  root.render(createElement(Navbar, { user: current, onLogout }));
});
const button = () => container.querySelector("button")!;
const alert = () => container.querySelector('[role="alert"]');
const waiting = (_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
  options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
});

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  history.replaceState({}, "", "/dashboard");
  onLogout.mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await show(user);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("distinguishes normal room registration from creating a temporary room", async () => {
  const registration = () => container.querySelector('nav a[href="/login?mode=register"]')!;
  await show(null);
  expect(registration().textContent).toBe("ルームを作る");
  await act(async () => root.render(createElement(Navbar, { user: null, onLogout, temporaryRoom: true })));
  expect(registration().textContent).toBe("通常ルームを作る");
});

it("resets the home trial and clears the room fragment only on same-tab navigation", async () => {
  history.replaceState({}, "", "/#room-guide");
  const reset = vi.fn();
  await act(async () => root.render(createElement(Navbar, { user: null, onLogout, home: { focused: false, reset } })));
  const brand = container.querySelector<HTMLAnchorElement>('a[href="/"]')!;
  expect(container.querySelector('nav a[href="#room-guide"]')).not.toBeNull();
  // Keep jsdom from following the modified click after React has seen it.
  document.addEventListener("click", event => event.preventDefault(), { once: true });
  brand.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
  expect(reset).not.toHaveBeenCalled();
  expect(location.hash).toBe("#room-guide");
  await act(async () => brand.click());
  expect(reset).toHaveBeenCalledOnce();
  expect(location.hash).toBe("");
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
});

it("sends only one logout until timeout, then allows a successful retry", async () => {
  const send = vi.fn(waiting).mockImplementationOnce(waiting).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", send);
  await act(async () => { button().click(); button().click(); });
  expect(send).toHaveBeenCalledOnce();
  expect(button().disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(14999));
  await act(async () => button().click());
  expect(send).toHaveBeenCalledOnce();
  expect(alert()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(onLogout).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
  expect(alert()?.textContent).toContain("ログアウトを確認できませんでした");
  await act(async () => button().click());
  expect(send).toHaveBeenCalledTimes(2);
  expect(alert()).toBeNull();
  expect(onLogout).toHaveBeenCalledOnce();
  expect(location.pathname).toBe("/");
});

it("warns that the login may remain active and supports a manual retry on a failed revocation", async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ code: "logout-unconfirmed" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", send);
  await act(async () => button().click());
  expect(alert()?.textContent).toMatch(/ログイン状態.*もう一度ログアウト/);
  expect(onLogout).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(alert()).toBeNull();
  expect(onLogout).toHaveBeenCalledOnce();
});

it("clears an earlier error when another tab signs out and the same account signs back in", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  await act(async () => button().click());
  expect(alert()).not.toBeNull();
  await show(null);
  await show(user);
  expect(alert()).toBeNull();
  expect(button().disabled).toBe(false);
});

it.each([true, false])("ignores an old logout after the active account changes (ok %s)", async ok => {
  let finish!: () => void;
  const send = vi.fn(waiting).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(Response.json({ ok }, { status: ok ? 200 : 503 }));
  }));
  vi.stubGlobal("fetch", send);
  await act(async () => button().click());
  await show({ ...user, id: "other" });
  expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  await act(async () => finish());
  expect(button().disabled).toBe(true);
  expect(alert()).toBeNull();
  expect(onLogout).not.toHaveBeenCalled();
  expect(location.pathname).toBe("/dashboard");
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(alert()).not.toBeNull();
  expect(button().disabled).toBe(false);
});
