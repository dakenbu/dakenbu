// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEMP_LIFETIME } from "../../shared/room-live";
import { TOURNAMENT_NOTICE_VERSION } from "../../shared/tournament";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import * as invitation from "../tournament-invite";
import { TournamentJoinPage } from "./TournamentJoinPage";
import * as player from "./PlayerArea";
import { SeatAccess } from "./seat-access";

const a = {userId:"a", sessionId:"first"};
const b = {userId:"b", sessionId:"second"};
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let login: typeof a | null;
let required: boolean;
let noticeVersion: number;
let config = matchExample.config;
let offline: boolean;
let exchange: boolean;
let denialReason: string;
let delayed: string;
let stalledSession: AbortSignal | null | undefined;
let sessionChecks: number;
const reload = vi.fn();
let release: () => void;
let actions: string[];
const render = (parentId?: string | null, signOutRevision = 0) =>
  act(async () => root.render(createElement(TournamentJoinPage,{parentId,signOutRevision})));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  root = createRoot(host);
  login = a;
  required = true;
  noticeVersion = TOURNAMENT_NOTICE_VERSION;
  config = matchExample.config;
  offline = false;
  exchange = false;
  denialReason = "";
  vi.spyOn(player,"PlayerArea").mockImplementation(() => createElement("div",null,"選手席"));
  delayed = "";
  stalledSession = undefined;
  sessionChecks = 0;
  actions = [];
  vi.spyOn(invitation,"takeInvitation").mockReturnValue("invite");
  vi.stubGlobal("fetch",async (_url:string, options:RequestInit) => {
    if (!options.body) {
      sessionChecks++;
      if (offline) throw new TypeError("offline");
      const session = login;
      if (delayed === "session") {
        stalledSession = options.signal;
        await new Promise<void>(resolve => { release = resolve; });
      }
      return session ? Response.json(session) : new Response(null,{status:401});
    }
    const {action} = JSON.parse(String(options.body));
    actions.push(action);
    const now = Date.now();
    const info = {...scopeExample,tournament:{...tournamentExample,loginRequired:required},
      match:{...matchExample,config,passcodeRequired:false},noticeVersion,startBy:now+60000,
      viewUntil:now+3600000,eraseBy:now+86400000,closesAt:now+120000};
    if (action === delayed) await new Promise<void>(resolve => { release = resolve; });
    if (action === "exchange" && offline) throw new TypeError("offline");
    if (action === "invite" && exchange) return Response.json({status:"login",exchange:"exchange"});
    if (action === "invite" || action === "exchange") {
      return Response.json({...scopeExample,status:"admitted",receipt:crypto.randomUUID()});
    }
    if (action === "apply" && delayed === "apply-status") return Response.json({status:"denied",reason:"consumed"});
    if (action === delayed && denialReason) return Response.json({status:"denied",reason:denialReason});
    if (action === "info") return Response.json({status:"info",info});
    if (action === "apply" || action === "apply-status") return Response.json({...scopeExample,status:"seated",
      seatNumber:1,seatVersion:1,loginRequired:required,expiresAt:info.viewUntil});
    throw new Error(action);
  });
});
afterEach(() => {
  act(() => root.unmount());
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("blocks an old notice without resubmitting", async () => {
  noticeVersion = 1;
  await render("a");
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).toContain("招待リンクをもう一度");
  expect(actions).toEqual(["invite","info"]);
});

it.each([
  {mode:"total",teamSize:2,signupMinutes:60},
  {mode:"wins",teamSize:2,signupMinutes:60},
  {mode:"relay",teamSize:2,teamCount:2,signupMinutes:60},
  {mode:"relay",teamSize:2,teamCount:3,signupMinutes:60},
  {mode:"cup",size:4,signupMinutes:60,replySeconds:30},
  {mode:"series",teamSize:2,signupMinutes:60},
] as const)("shows the deletion limit before login-required consent for %j", async matchConfig => {
  config = matchConfig;
  await render("a");
  const checkbox = host.querySelector('input[type="checkbox"]')!;
  const before = document.createRange();
  before.setStart(host, 0);
  before.setEndBefore(checkbox);
  expect(before.toString()).toContain("再確認に必要な大会の識別情報");
  expect(before.toString()).toContain("閲覧期限後は記録を見られません");
});

it.each(["invite","info","form"])("keeps an anonymous invitation through parent checks at %s", async stage => {
  login = null;
  required = false;
  delayed = stage;
  await render(undefined,0);
  if (stage !== "form") expect(actions.at(-1)).toBe(stage);
  else expect(host.querySelector("form")).not.toBeNull();
  await render(null,1);
  await render(null,2);
  if (stage !== "form") await act(async () => release());
  expect(host.querySelector("form")).not.toBeNull();
  expect(actions).toEqual(["invite","info"]);
});

it("keeps the login prompt across anonymous checks until a login is confirmed", async () => {
  login = null;
  exchange = true;
  delayed = "invite";
  await render(undefined,0);
  await render(null,1);
  await act(async () => release());
  expect(host.textContent).toContain("ログインが必要");
  expect(host.querySelector("button")?.textContent).toBe("ログインを確認する");
  await render(null,2);
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("まだログインを確認できません");
  await render(null,3);
  login = a;
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector("form")).not.toBeNull();
  expect(actions).toEqual(["invite","exchange","info"]);
});

it.each(["confirm","parent","reopen"])("resumes an anonymous login prompt with an expired parent via %s", async path => {
  login = null;
  exchange = true;
  await render("a");
  expect(host.textContent).toContain("ログインが必要");
  login = b;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  if (path === "parent") await render("b");
  if (path === "reopen") {
    exchange = false;
    vi.spyOn(invitation,"hasInvitationFragment").mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
  } else {
    await act(async () => host.querySelector("button")!.click());
  }
  expect(host.querySelector("form")).not.toBeNull();
  expect(actions).toEqual(["invite",path === "reopen" ? "invite" : "exchange","info"]);
});

it("does not discard the parent for a direct receipt without a login prompt", async () => {
  login = b;
  await render("a");
  expect(actions).toEqual(["invite","info"]);
  expect(host.querySelector("form")).toBeNull();
  expectNoReload();
  expect(host.textContent).toContain("招待リンクをもう一度");
});

it("ignores a delayed initial session after exchanging as the first confirmed user", async () => {
  delayed = "session";
  exchange = true;
  await render("a");
  delayed = "";
  login = b;
  await act(async () => host.querySelector("button")!.click());
  await act(async () => release());
  await render("b");
  expect(host.querySelector("form")).not.toBeNull();
  expect(actions).toEqual(["invite","exchange","info"]);
});

it.each(["logout","revision","switch","late-parent","renewal","lost"])("keeps the first login boundary on %s", async cause => {
  login = null;
  exchange = true;
  await render("a");
  login = b;
  if (cause === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  if (cause === "revision") await render(null,1);
  if (cause === "logout" || cause === "revision") {
    expect(host.querySelector("button")).toBeNull();
    expect(actions).toEqual(["invite"]);
    return;
  }
  await render("b");
  if (cause === "switch") {
    login = a;
    await act(async () => host.querySelector("button")!.click());
    expect(actions).toEqual(["invite"]);
  } else {
    delayed = "exchange";
    await act(async () => host.querySelector("button")!.click());
    expect(actions).toEqual(["invite","exchange"]);
    if (cause === "late-parent") await render("a");
    if (cause === "renewal") login = {...b,sessionId:"renewed"};
    if (cause === "lost") offline = true;
    await act(async () => release());
    if (cause === "lost") {
      expect(host.textContent).toContain("受付状況を確認する");
      offline = false;
      login = a;
      await act(async () => host.querySelector("button")!.click());
    }
    expect(actions).toEqual(["invite","exchange"]);
  }
  expect(host.textContent).toContain("招待リンクをもう一度");
  expect(host.querySelector("form")).toBeNull();
});

it.each(["info","session","exchange","form"])("rejects a login-bound %s on a new anonymous parent result", async stage => {
  exchange = stage === "exchange" || stage === "session";
  if (!exchange) delayed = stage;
  if (exchange) login = null;
  await render(undefined,0);
  if (exchange) {
    await render(null,1);
    login = a;
    delayed = stage;
    await act(async () => host.querySelector("button")!.click());
  }
  if (stage !== "form") expect(actions.at(-1)).toBe(stage === "session" ? "invite" : stage);
  else expect(host.querySelector("form")).not.toBeNull();
  await render(null,exchange ? 2 : 1);
  delayed = "";
  if (stage !== "form") await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
  if (stage === "session") expect(actions).toEqual(["invite"]);
  if (exchange) expect(actions).not.toContain("info");
});

it("drops a pending invitation when the parent loses an established login", async () => {
  delayed = "invite";
  exchange = true;
  await render(undefined,0);
  await render("a",0);
  login = null;
  await render(null,1);
  await act(async () => release());
  expect(host.textContent).toContain("招待リンクをもう一度");
  expect(host.querySelector("button")).toBeNull();
});

it("discards a delayed exchange after the same user logs in again", async () => {
  exchange = true;
  login = null;
  await render(undefined,0);
  await render(null,1);
  login = a;
  delayed = "exchange";
  await act(async () => host.querySelector("button")!.click());
  login = {...a,sessionId:"renewed"};
  await render("a",1);
  await act(async () => release());
  expect(actions).toEqual(["invite","exchange"]);
  expect(host.querySelector("form")).toBeNull();
});

it.each(["dakenbu-logout","storage"])("stops an unresolved invitation on explicit %s", async event => {
  login = null;
  required = false;
  delayed = "info";
  await render(undefined,0);
  await act(async () => {
    window.dispatchEvent(event === "storage" ? new StorageEvent(event,{key:"dakenbu_logout"}) : new Event(event));
  });
  await render(null,1);
  await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
});

it("does not display A's delayed notice after a switch to B", async () => {
  delayed = "info";
  await render("a");
  expect(actions).toContain("info");
  login = b;
  await render("b");
  await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).not.toContain(tournamentExample.name);
});

const reloadLabel = "再読み込みして席を確認する";
const applicantLabel = "本人を確認して席を読み直す";
function expectNoReload() {
  expect(host.textContent).not.toContain(reloadLabel);
  expect(host.textContent).not.toContain(applicantLabel);
}

type Prompt = "offline" | "unknown" | "relogin";
function expectApplicantCheck(prompt: Prompt) {
  const button = host.querySelector<HTMLButtonElement>('button[type="button"]');
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(button?.textContent).toBe(applicantLabel);
  expect(button?.disabled).toBe(false);
  expect(host.textContent).toContain("申込時と同じアカウント");
  expect(host.textContent).not.toContain("ログインを確認する");
  expect(host.textContent).not.toContain(reloadLabel);
  expect(host.textContent).not.toContain("招待リンクをもう一度");
  expect(host.textContent?.includes("通信に失敗")).toBe(prompt === "offline");
  if (prompt === "relogin") {
    expect(host.textContent).toContain("再読み込みしたりせず");
    expect(host.querySelector('a[target="_blank"]')?.textContent).toBe("別のタブでログイン");
  } else {
    expect(host.textContent).toContain("招待リンクを開き直さず、このタブで");
    expect(host.textContent).not.toContain("別のタブ");
    expect(host.textContent).not.toContain("ログイン");
    expect(host.querySelector("a")).toBeNull();
  }
  return button!;
}

async function checkApplicant(prompt: Prompt, result: Prompt | "reload") {
  const checks = sessionChecks;
  const sent = [...actions];
  expect(reload).not.toHaveBeenCalled();
  await act(async () => expectApplicantCheck(prompt).click());
  expect(sessionChecks).toBe(checks + 1);
  expect(reload).toHaveBeenCalledTimes(result === "reload" ? 1 : 0);
  if (result === "reload") expectNoReload();
  else expectApplicantCheck(result);
  expect(actions).toEqual(sent);
}

function expectGuestReload() {
  const button = host.querySelector<HTMLButtonElement>('button[type="button"]');
  expect(button?.textContent).toBe(reloadLabel);
  expect(host.textContent).not.toContain(applicantLabel);
  const alert = host.querySelector('[role="alert"]')?.textContent;
  expect(alert).toContain("招待リンクを開き直さず、このタブで");
  expect(alert?.includes("同じアカウント")).toBe(required);
  expect(host.textContent).not.toContain("招待リンクをもう一度");
  return button!;
}

async function submit() {
  reload.mockClear();
  vi.stubGlobal("location",{href:"/tournaments/join",reload});
  act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  host.querySelector<HTMLInputElement>('input[name="name"]')!.value = "葵";
  host.querySelector<HTMLSelectElement>("select")!.value = "blue";
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); });
  expect(actions.at(-1)).toBe(delayed);
}

it.each(["apply","apply-status"])("ignores a late %s after a confirmed session loss", async action => {
  delayed = action;
  const seated = vi.spyOn(SeatAccess.prototype,"seated");
  await render("a");
  await submit();
  login = null;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => release());
  expect(seated).not.toHaveBeenCalled();
  expect(SeatAccess.restore()?.applicationProof).toBeTruthy();
  await checkApplicant("relogin","relogin");
  login = {...a,sessionId:"renewed"};
  await checkApplicant("relogin","reload");
});

it.each(["logout","parent","session","signed-out","renewal"])("blocks a delayed status on %s even without a focus check", async cause => {
  delayed = "apply-status";
  const seated = vi.spyOn(SeatAccess.prototype,"seated");
  await render("a");
  await submit();
  if (cause === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  if (cause === "parent") await render("b");
  if (cause === "session") login = b;
  if (cause === "signed-out") login = null;
  if (cause === "renewal") login = {...a,sessionId:"renewed"};
  await act(async () => release());
  expect(seated).not.toHaveBeenCalled();
  expect(host.querySelector("form")).toBeNull();
  expect(SeatAccess.restore()?.applicationProof).toBeTruthy();
  if (cause === "session" || cause === "signed-out") {
    await checkApplicant("relogin","relogin");
    login = a;
  }
  await checkApplicant(cause === "renewal" ? "unknown" : "relogin","reload");
});

it.each(["expired","unsaved","newer","fragment"])("skips reload after login loss (%s)", async path => {
  delayed = "apply";
  await render("a");
  if (path === "unsaved") vi.spyOn(Storage.prototype,"setItem").mockImplementation(() => { throw new Error(); });
  await submit();
  if (path === "expired") vi.spyOn(Date,"now").mockReturnValue(Date.now()+TEMP_LIFETIME);
  if (path === "newer") SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID());
  if (path === "fragment") vi.spyOn(invitation,"hasInvitationFragment").mockReturnValue(true);
  login = null;
  await act(async () => release());
  expect(host.textContent).toContain("招待リンクをもう一度");
  expectNoReload();
  expect(host.querySelector("button")).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it("checks a delayed notice even while the parent is unresolved", async () => {
  delayed = "info";
  await render();
  login = b;
  await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
});

it("keeps checking the login before an application even after ten seconds", async () => {
  vi.useFakeTimers();
  delayed = "info";
  await render("a");
  offline = true;
  await act(async () => release());
  await act(async () => vi.advanceTimersByTimeAsync(11_000));
  expect(host.textContent).toContain("参加条件を確認しています");
  expectNoReload();
  offline = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(host.querySelector("form")).not.toBeNull();
  expect(actions).toEqual(["invite","info"]);
});

it("recovers a committed application after a temporary lookup failure without resubmitting", async () => {
  vi.useFakeTimers();
  delayed = "apply";
  await render();
  await submit();
  offline = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => release());
  expect(player.PlayerArea).not.toHaveBeenCalled();
  expect(SeatAccess.restore()?.applicationProof).toBeTruthy();
  offline = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(host.textContent).toContain("選手席");
  expect(actions).toEqual(["invite","info","apply"]);
});

it("keeps looking up the same operation while the application result is unknown", async () => {
  vi.useFakeTimers();
  delayed = "apply";
  await render("a");
  const send = fetch;
  const attempts: {action:string; operationId:string}[] = [];
  let lost = true;
  vi.stubGlobal("fetch", async (url:string, options:RequestInit) => {
    if (options.body) {
      const {action,operationId} = JSON.parse(String(options.body));
      attempts.push({action,operationId});
      if (lost) {
        actions.push(action);
        throw new TypeError("lost reply");
      }
    }
    return send(url,options);
  });
  await submit();
  await act(async () => vi.advanceTimersByTimeAsync(11_000));
  expect(host.textContent).toContain("申込を確認中");
  expectNoReload();
  expect(attempts.length).toBeGreaterThan(1);
  lost = false;
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(host.textContent).toContain("選手席");
  const {operationId} = attempts[0];
  expect(operationId).toBeTruthy();
  for (const lookup of attempts.slice(1)) expect(lookup).toEqual({action:"apply-status",operationId});
});

it.each(["apply","apply-status"])("limits the login check after %s to ten seconds including a stalled request", async action => {
  vi.useFakeTimers();
  delayed = action;
  await render("a");
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  expect(proof).toBeTruthy();
  // The application is still unresolved. Its own wait does not spend the login budget.
  await act(async () => vi.advanceTimersByTimeAsync(11_000));
  expect(host.querySelector("form")).not.toBeNull();
  delayed = "session";
  offline = action === "apply-status";
  await act(async () => release());
  offline = false;
  await act(async () => vi.advanceTimersByTimeAsync(9999));
  expect(host.querySelector("form")).not.toBeNull();
  expect(stalledSession?.aborted).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(stalledSession?.aborted).toBe(true);
  expectApplicantCheck("offline");
  await act(async () => release());
  expectApplicantCheck("offline");
  expect(player.PlayerArea).not.toHaveBeenCalled();
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  delayed = "";
  const checks = sessionChecks;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(sessionChecks).toBe(checks);
  await checkApplicant("offline","reload");
  expect(actions).toEqual(action === "apply" ? ["invite","info","apply"] : ["invite","info","apply","apply-status"]);
});

it("stops after one failed retry and keeps the original application through manual login failures", async () => {
  vi.useFakeTimers();
  login = {userId:"original-applicant",sessionId:"original-session"};
  delayed = "apply";
  await render(login.userId);
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  expect(proof).toBeTruthy();
  offline = true;
  const checks = sessionChecks;
  await act(async () => release());
  await act(async () => vi.advanceTimersByTimeAsync(999));
  expect(host.textContent).toContain("申込を確認中");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(sessionChecks).toBe(checks + 2);
  await checkApplicant("offline","offline");
  offline = false;
  login = b;
  await checkApplicant("offline","relogin");
  expect(host.textContent).not.toContain("original-applicant");
  expect(JSON.stringify(sessionStorage)).not.toContain("original-applicant");
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  login = {userId:"original-applicant",sessionId:"new-session"};
  await checkApplicant("relogin","reload");
  expect(actions).toEqual(["invite","info","apply"]);
});

it("keeps an admitted guest independent of account checks and logout", async () => {
  required = false;
  offline = true;
  delayed = "apply";
  await render("a");
  await submit();
  await render("b");
  await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  await act(async () => release());
  expect(host.textContent).toContain("選手席");
  expect(SeatAccess.restore()?.requiresLogin).toBe(false);
});

it("does not transfer an exchanged receipt to a different login while info is pending", async () => {
  exchange = true;
  delayed = "info";
  await render();
  await act(async () => host.querySelector("button")!.click());
  expect(actions).toContain("info");
  login = b;
  await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
});

it.each(["initial","lookup","newer"])("handles an owner denial for a guest application (%s)", async path => {
  vi.useFakeTimers();
  required = false;
  login = null;
  delayed = "apply";
  await render(null);
  let committed: string | undefined;
  const send = fetch;
  vi.stubGlobal("fetch", async (url:string, options:RequestInit) => {
    if (!options.body) return send(url,options);
    const {action, returnProof} = JSON.parse(String(options.body));
    actions.push(action);
    if (action === "apply" && !login) {
      committed = returnProof;
      throw new TypeError("lost reply");
    }
    if (action === "apply-status" && (!login || returnProof !== committed)) {
      return Response.json({status:"denied",reason:"invalid"});
    }
    return Response.json({status:"denied",reason:"owner"});
  });
  if (path === "initial") login = a;
  await submit();
  if (path === "initial") {
    expect(SeatAccess.restore()).toBeUndefined();
    expect(host.textContent).toContain("自分も打つ");
    expectNoReload();
    return;
  }
  expect(committed).toBeTruthy();
  login = a;
  await render("a");
  const newer = path === "newer" ? SeatAccess.issue(scopeExample,false,Date.now()+60000,crypto.randomUUID()) : undefined;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(actions).toEqual(["invite","info","apply","apply-status"]);
  expect(player.PlayerArea).not.toHaveBeenCalled();
  const saved = SeatAccess.restore();
  expect(saved?.applicationProof).toBe(newer?.applicationProof ?? committed);
  expect(saved?.seat).toBeUndefined();
  if (newer) {
    expect(host.textContent).not.toContain("再読み込み");
    expectNoReload();
  } else {
    expect(host.textContent).toContain("再読み込み");
    const checks = sessionChecks;
    expectGuestReload().click();
    expect(sessionChecks).toBe(checks);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(saved?.beginReturn({userId:null,sessionId:null})?.returnProof).toBe(committed);
  }
});

it.each([
  ["apply","login-required",true],
  ["apply","wrong-user",true],
  ["apply","owner",true],
  ["apply-status","expired",true],
  ["apply-status","login-required",false],
  ["apply-status","wrong-user",false],
] as const)("does not offer reload for %s denial %s (login required: %s)", async (action,reason,needsLogin) => {
  delayed = action;
  denialReason = reason;
  required = needsLogin;
  await render("a");
  await submit();
  if (reason === "login-required") login = null;
  await act(async () => release());
  expect(SeatAccess.restore()).toBeUndefined();
  expect(host.textContent).not.toContain("ログインを確認する");
  expectNoReload();
  await render(null);
  expectNoReload();
  expect(actions).toEqual(action === "apply" ? ["invite","info","apply"] : ["invite","info","apply","apply-status"]);
});

it.each(["login-required","wrong-user","owner"])("preserves the original return proof when %s prevents a status lookup", async reason => {
  delayed = "apply-status";
  denialReason = reason;
  await render("a");
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  expect(proof).toBeTruthy();
  await act(async () => release());
  expect(player.PlayerArea).not.toHaveBeenCalled();
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  const button = expectApplicantCheck(reason === "login-required" ? "unknown" : "relogin");
  const checks = sessionChecks;
  location.href = "/tournaments/join#next";
  await act(async () => button.click());
  expect(reload).not.toHaveBeenCalled();
  expect(sessionChecks).toBe(checks);
  location.href = "/tournaments/join";
  login = {...a,sessionId:"renewed"};
  delayed = "session";
  await act(async () => { button.click(); button.click(); });
  expect(sessionChecks).toBe(checks + 1);
  expect(reload).not.toHaveBeenCalled();
  await act(async () => release());
  expect(sessionChecks).toBe(checks + 1);
  expect(reload).toHaveBeenCalledTimes(1);
  expectNoReload();
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  expect(actions).toEqual(["invite","info","apply","apply-status"]);
});

it.each(["renewed","signed-out"])("checks the current session on click after a login-required status denial (%s)", async state => {
  delayed = "apply-status";
  denialReason = "login-required";
  await render("a");
  await submit();
  const checks = sessionChecks;
  login = {...a,sessionId:"renewed"};
  await act(async () => release());
  expect(sessionChecks).toBe(checks);
  if (state === "signed-out") login = null;
  await checkApplicant("unknown",state === "renewed" ? "reload" : "relogin");
  expect(actions).toEqual(["invite","info","apply","apply-status"]);
});

it.each(["newer","missing","expired","unreadable"])("checks the saved application before requesting a login (%s)", async path => {
  delayed = "apply-status";
  denialReason = "login-required";
  await render("a");
  await submit();
  await act(async () => release());
  const button = expectApplicantCheck("unknown");
  const checks = sessionChecks;
  const newer = path === "newer" ? SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID()) : undefined;
  if (path === "missing") sessionStorage.clear();
  if (path === "expired") vi.spyOn(Date,"now").mockReturnValue(Date.now()+TEMP_LIFETIME);
  if (path === "unreadable") vi.spyOn(Storage.prototype,"getItem").mockImplementation(() => { throw new Error(); });
  await act(async () => button.click());
  expect(sessionChecks).toBe(checks);
  expect(reload).not.toHaveBeenCalled();
  expectNoReload();
  if (newer) expect(SeatAccess.restore()?.applicationProof).toBe(newer.applicationProof);
});

it.each(["login-required","wrong-user","owner"])("keeps the applicant when logout and a %s status denial arrive before the next render", async reason => {
  delayed = "apply-status";
  denialReason = reason;
  await render("a");
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  expect(proof).toBeTruthy();
  login = null;
  await act(async () => {
    window.dispatchEvent(new Event("dakenbu-logout"));
    release();
    // Let the status denial settle before act flushes the logout render.
    await new Promise<void>(resolve => setTimeout(resolve,0));
  });
  login = b;
  await checkApplicant("relogin","relogin");
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  login = {...a,sessionId:"renewed"};
  await checkApplicant("relogin","reload");
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
});

it("does not remove another application on a direct login refusal", async () => {
  delayed = "apply";
  denialReason = "login-required";
  await render("a");
  await submit();
  const newer = SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID());
  await act(async () => release());
  expect(SeatAccess.restore()?.applicationProof).toBe(newer.applicationProof);
  expectNoReload();
});

it("withdraws the applicant check when the saved application expires", async () => {
  vi.useFakeTimers();
  delayed = "apply-status";
  denialReason = "login-required";
  await render("a");
  await submit();
  await act(async () => release());
  expectApplicantCheck("unknown");
  await act(async () => vi.advanceTimersByTimeAsync(TEMP_LIFETIME));
  expectNoReload();
  expect(reload).not.toHaveBeenCalled();
});

async function prepareApplicantCheck() {
  delayed = "apply";
  await render("a");
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  login = b;
  await act(async () => release());
  login = {...a,sessionId:"renewed"};
  expect(reload).not.toHaveBeenCalled();
  delayed = "session";
  return proof;
}

it.each(["focus","repeated clicks and focus","unresolved parent","focus then logout"])("uses one applicant check across %s", async change => {
  const proof = await prepareApplicantCheck();
  const loggedOut = change === "focus then logout";
  const checks = sessionChecks;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(sessionChecks).toBe(checks);
  expect(reload).not.toHaveBeenCalled();
  const button = expectApplicantCheck("relogin");
  await act(async () => {
    button.click();
    if (change === "repeated clicks and focus") button.click();
  });
  expect(host.textContent).toContain("ログインを確認しています");
  expectNoReload();
  if (change === "unresolved parent") await render();
  else await act(async () => { window.dispatchEvent(new Event("focus")); });
  if (loggedOut) await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  expect(stalledSession?.aborted).toBe(loggedOut);
  expect(sessionChecks).toBe(checks + 1);
  expect(reload).not.toHaveBeenCalled();
  await act(async () => release());
  expect(sessionChecks).toBe(checks + 1);
  expect(reload).toHaveBeenCalledTimes(loggedOut ? 0 : 1);
  if (loggedOut) expectApplicantCheck("relogin");
  else expectNoReload();
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
  expect(actions).toEqual(["invite","info","apply"]);
});

it.each(["switch","offline","logout","storage","revision","revision-only","parent","signed-out","newer","missing","unreadable","expired","fragment","invite","hide","unmount"])(
  "rechecks login and the saved application before reloading (%s)", async change => {
    const proof = await prepareApplicantCheck();
    if (change === "switch") login = b;
    if (change === "offline") offline = true;
    const checks = sessionChecks;
    await act(async () => expectApplicantCheck("relogin").click());
    expect(sessionChecks).toBe(checks + 1);
    expect(reload).not.toHaveBeenCalled();
    const removal = vi.spyOn(Storage.prototype,"removeItem");
    if (change === "offline") {
      expectApplicantCheck("offline");
    } else {
      expect(host.textContent).toContain("ログインを確認しています");
      expectNoReload();
      if (change === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
      if (change === "storage") await act(async () => { window.dispatchEvent(new StorageEvent("storage",{key:"dakenbu_logout"})); });
      if (change === "revision") await render(null,1);
      if (change === "revision-only") await render("a",1);
      if (change === "parent") await render("b");
      if (change === "signed-out") await render(null);
      const newer = change === "newer" ? SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID()) : undefined;
      if (change === "missing") sessionStorage.clear();
      if (change === "unreadable") vi.spyOn(Storage.prototype,"getItem").mockImplementation(() => { throw new Error(); });
      if (change === "expired") vi.spyOn(Date,"now").mockReturnValue(Date.now()+TEMP_LIFETIME);
      if (change === "fragment" || change === "invite") location.href += "#next";
      if (change === "invite") {
        delayed = "";
        await act(async () => { window.dispatchEvent(new Event("hashchange")); });
      }
      if (change === "hide") await act(async () => { window.dispatchEvent(new PageTransitionEvent("pagehide")); });
      if (change === "unmount") await act(async () => root.render(null));
      await act(async () => release());
      if (["switch","logout","storage","revision","revision-only","parent","signed-out"].includes(change)) expectApplicantCheck("relogin");
      else if (change !== "hide") expectNoReload();
      if (newer) expect(SeatAccess.restore()?.applicationProof).toBe(newer.applicationProof);
      if (change === "invite") expect(host.querySelector("form")).not.toBeNull();
      if (change === "unmount") expect(host.textContent).toBe("");
    }
    expect(reload).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(reloadLabel);
    if (change === "unreadable") {
      vi.mocked(Storage.prototype.getItem).mockRestore();
      expect(removal.mock.calls.length).toBe(0);
      expect(sessionStorage.length).toBeGreaterThan(0);
    }
    if (!["newer","expired","missing"].includes(change)) expect(SeatAccess.restore()?.applicationProof).toBe(proof);
    expect(actions.filter(action => action === "apply")).toHaveLength(1);
    if (change === "offline") {
      offline = false;
      delayed = "";
      await checkApplicant("offline","reload");
    }
  });

it.each(["history","invite"])("discards a delayed application across %s navigation", async path => {
  delayed = "apply";
  const seated = vi.spyOn(SeatAccess.prototype,"seated");
  await render("a");
  await submit();
  const proof = SeatAccess.restore()?.applicationProof;
  if (path === "history") {
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true}));
      window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
    });
    const restored = vi.mocked(player.PlayerArea).mock.calls.at(-1)![0].access;
    expect(restored.applicationProof).toBe(proof);
    expect(restored.seat).toBeUndefined();
  } else {
    vi.spyOn(invitation,"hasInvitationFragment").mockReturnValue(true);
    vi.mocked(invitation.takeInvitation).mockReturnValue("second");
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
    expect(actions.filter(a => a === "info")).toHaveLength(2);
    expect(host.querySelector("form")).not.toBeNull();
  }
  await act(async () => release());
  expect(seated).not.toHaveBeenCalled();
  expect(SeatAccess.restore()?.applicationProof).toBe(proof);
});
