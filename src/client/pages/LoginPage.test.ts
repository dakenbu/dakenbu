// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RESERVED_ADMIN_NAME_ERROR } from "../../shared/admin-name";
import { api } from "../lib/api";
import { LoginPage } from "./LoginPage";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  history.replaceState({}, "", "/login?mode=register");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(createElement(LoginPage, { googleEnabled: false, onAuthSuccess: vi.fn() })));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function changeName(name: string) {
  const input = host.querySelector<HTMLInputElement>("#auth-name")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

function submit(from: HTMLElement = host.querySelector<HTMLButtonElement>('[type="submit"]')!) {
  from.focus();
  return act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("予約名の再送時も説明が付いた管理者名へ戻し、編集したらエラーを消す", async () => {
  const register = vi.spyOn(api, "register");
  const input = changeName("ＡＤＭＩＮ");
  for (let attempt = 0; attempt < 2; attempt++) {
    await submit();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe(RESERVED_ADMIN_NAME_ERROR);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  }
  expect(register).not.toHaveBeenCalled();
  changeName("研究室の山田");
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  expect(input.hasAttribute("aria-describedby")).toBe(false);
  expect(host.textContent).not.toContain(RESERVED_ADMIN_NAME_ERROR);
});

it("管理者名にフォーカスがある場合は、その場でエラーを通知する", async () => {
  const input = changeName("管理者");
  await submit(input);
  expect(document.activeElement).toBe(input);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(RESERVED_ADMIN_NAME_ERROR);
  await submit();
  expect(document.activeElement).toBe(input);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("フォーム全体のエラーは一度だけ通知し、切り替え後の見出しと選択状態をそろえる", async () => {
  const [register, login] = host.querySelectorAll<HTMLButtonElement>('[role="group"] button');
  expect(register.getAttribute("aria-pressed")).toBe("true");
  expect(login.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector("h1")?.textContent).toBe("新規登録");
  vi.spyOn(api, "register").mockRejectedValue(new TypeError("offline"));
  const input = changeName("研究室の山田");
  await submit();
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  act(() => login.click());
  expect(login.getAttribute("aria-pressed")).toBe("true");
  expect(register.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector("h1")?.textContent).toBe("ログイン");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("#auth-name")).toBeNull();
});
