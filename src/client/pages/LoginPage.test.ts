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

function changeEmail(email: string) {
  const input = host.querySelector<HTMLInputElement>("#auth-email")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, email);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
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

it("確認メールの受付は送信先の一致する202だけとし、応答が不明でも自動再送しない", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const payload = { email: "  Test@example.invalid ", name: "練習生", password: "example" };
  const accepted = { email: "test@example.invalid", pendingVerification: true };
  const unknown = [
    new Response("{", { status: 202 }),
    Response.json(accepted, { status: 200 }),
    Response.json({ ...accepted, pendingVerification: false }, { status: 202 }),
    Response.json({ ...accepted, email: "other@example.invalid" }, { status: 202 }),
    Response.json({ user: {} }, { status: 200 }),
    new Response("<html>", { status: 503 }),
    Response.json({}, { status: 502 }),
  ];
  for (const reply of unknown) {
    send.mockResolvedValueOnce(reply);
    await expect(api.register(payload)).rejects.toThrow("unconfirmed");
  }
  send.mockResolvedValueOnce(Response.json(accepted, { status: 202 }));
  await expect(api.register(payload)).resolves.toEqual(accepted);
  expect(send).toHaveBeenCalledTimes(unknown.length + 1);
});

it.each([202, 502])("判定が15秒に達したら登録の受付も拒否も未確認とする（%s）", async status => {
  const payload = { email: "test@example.invalid", name: "練習生", password: "example" };
  const accepted = { email: payload.email, pendingVerification: true };
  const time = vi.spyOn(performance, "now");
  for (const at of [14_999, 15_000]) {
    time.mockReturnValue(0);
    const send = vi.fn(async () => ({
      status,
      async json() {
        time.mockReturnValue(14_999);
        return status === 202 ? accepted : { error: "発行できませんでした" };
      },
      // The body is ready. Advance the clock before the client decides the outcome.
      get ok() {
        time.mockReturnValue(at);
        return status === 202;
      },
    }));
    vi.stubGlobal("fetch", send);
    const result = api.register(payload);
    if (at === 15_000) await expect(result).rejects.toThrow("unconfirmed");
    else if (status === 202) await expect(result).resolves.toEqual(accepted);
    else await expect(result).rejects.toThrow("発行できませんでした");
    expect(send).toHaveBeenCalledOnce();
  }
});

it("初回と再送の結果が不明なら受信箱を案内し、古い成功表示を残さない", async () => {
  const receipt = { email: "test@example.invalid", pendingVerification: true as const };
  let finish!: () => void;
  const register = vi.spyOn(api, "register").mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(receipt).mockResolvedValueOnce(receipt)
    .mockImplementationOnce(() => new Promise((_, reject) => { finish = () => reject(new Error("unconfirmed")); }))
    .mockResolvedValueOnce(receipt);
  const name = changeName("練習生");
  await submit();
  expect(name.value).toBe("練習生");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
  expect(register).toHaveBeenCalledOnce();
  await submit();
  const resend = async () => act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  await resend();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("再送しました");
  await resend();
  expect(host.textContent).not.toMatch(/再送しました|送信しました/);
  expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
  await act(async () => finish());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
  expect(host.textContent).toContain("最新のメール");
  expect(host.textContent).not.toMatch(/受付けました|再送しました|送信しました|再送に失敗/);
  expect(register).toHaveBeenCalledTimes(4);
  await resend();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("再送しました");
  expect(register).toHaveBeenCalledTimes(5);
});

it.each([400, 403, 409, 413, 415, 422, 429, 502, 503])("初回と再送で明示された拒否理由は成功時に消える（%s）", async status => {
  const email = "test@example.invalid";
  changeEmail(email);
  const rejected = () => Response.json({ error: "受付できませんでした。" }, { status });
  const accepted = () => Response.json({ pendingVerification: true, email }, { status: 202 });
  const send = vi.fn()
    .mockResolvedValueOnce(rejected()).mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(rejected()).mockResolvedValueOnce(accepted());
  vi.stubGlobal("fetch", send);
  changeName("練習生");
  for (const initial of [true, false]) {
    const action = initial ? () => submit() :
      () => act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    await action();
    const reason = host.querySelector('[role="alert"]')?.textContent;
    expect(reason).toContain("受付できませんでした。");
    expect(reason?.includes("以前の確認メールのリンクは使えません")).toBe(status === 502);
    expect(reason).not.toContain("受信箱");
    if (initial) {
      expect(host.querySelector<HTMLInputElement>("#auth-email")?.value).toBe(email);
      expect(host.querySelector<HTMLInputElement>("#auth-name")?.value).toBe("練習生");
    } else {
      expect(host.textContent).toContain(email);
      expect(host.textContent).not.toContain("送信しました");
    }
    await action();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("確認メールを送信しました");
  }
  expect(send).toHaveBeenCalledTimes(4);
});

it.each(["500", "理由なし", "破損"])("初回と再送で応答が不明なら受信箱を案内する（%s）", async kind => {
  const email = "test@example.invalid";
  changeEmail(email);
  changeName("練習生");
  const unknown = () => kind === "500" ? Response.json({ error: "サーバー内部エラーが発生しました" }, { status: 500 })
    : kind === "理由なし" ? Response.json({}, { status: 413 }) : new Response("{", { status: 502 });
  const send = vi.fn().mockResolvedValueOnce(unknown())
    .mockResolvedValueOnce(Response.json({ pendingVerification: true, email }, { status: 202 }))
    .mockResolvedValueOnce(unknown());
  vi.stubGlobal("fetch", send);
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
  await submit();
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
  expect(host.textContent).not.toMatch(/リンクは使えません|送信しました/);
  expect(send).toHaveBeenCalledTimes(3);
});

it("再発行できず古いリンクも無効になった場合、以前のメールを案内しない", async () => {
  const email = "test@example.invalid";
  changeEmail(email);
  const message = "確認メールの送信に失敗しました。しばらく待ってから再度お試しください。";
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ pendingVerification: true, email }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ error: message }, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ error: "  " }, { status: 502 }));
  vi.stubGlobal("fetch", send);
  changeName("練習生");
  await submit();
  const resend = host.querySelector<HTMLButtonElement>("button")!;
  await act(async () => resend.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
  expect(host.textContent).toContain("以前の確認メールのリンクは使えません");
  expect(host.textContent).not.toMatch(/再送しました|送信しました|リンクから登録|リンクの有効期限/);
  await act(async () => resend.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
  expect(host.textContent).not.toContain("リンクは使えません");
  expect(send).toHaveBeenCalledTimes(3);
});

it("申し込みの応答を待つ間は宛先を変えず、処理が終われば入力へ戻れる", async () => {
  let finish!: () => void;
  const register = vi.spyOn(api, "register").mockImplementation(() =>
    new Promise((_, reject) => { finish = () => reject(new Error("offline")); }));
  const name = changeName("練習生");
  await submit();
  expect(name.readOnly).toBe(true);
  expect(host.querySelector<HTMLInputElement>("#auth-email")?.readOnly).toBe(true);
  expect(host.querySelector<HTMLInputElement>("#auth-password")?.readOnly).toBe(true);
  await submit();
  expect(register).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(name.readOnly).toBe(false);
  expect(name.value).toBe("練習生");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("受信箱");
});
