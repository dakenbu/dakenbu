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
  actions = [];
  vi.spyOn(invitation,"takeInvitation").mockReturnValue("invite");
  vi.stubGlobal("fetch",async (_url:string, options:RequestInit) => {
    if (!options.body && offline) throw new TypeError("offline");
    if (!options.body) {
      const session = login;
      if (delayed === "session") await new Promise<void>(resolve => { release = resolve; });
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
  expect(host.textContent).not.toContain(reloadLabel);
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
function expectReload() {
  const button = host.querySelector<HTMLButtonElement>('button[type="button"]');
  expect(button?.textContent).toBe(reloadLabel);
  const alert = host.querySelector('[role="alert"]')?.textContent;
  expect(alert).toContain("招待リンクを開き直さず、このタブで");
  expect(alert?.includes("同じアカウント")).toBe(required);
  expect(host.textContent).not.toContain("招待リンクをもう一度");
  return button!;
}

async function submit() {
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
  expectReload();
});

it.each(["logout","parent","session","renewal"])("blocks a delayed status on %s even without a focus check", async cause => {
  delayed = "apply-status";
  const seated = vi.spyOn(SeatAccess.prototype,"seated");
  await render("a");
  await submit();
  if (cause === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  if (cause === "parent") await render("b");
  if (cause === "session") login = b;
  if (cause === "renewal") login = {...a,sessionId:"renewed"};
  await act(async () => release());
  expect(seated).not.toHaveBeenCalled();
  expect(host.querySelector("form")).toBeNull();
  expect(SeatAccess.restore()?.applicationProof).toBeTruthy();
  expectReload();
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
  expect(host.textContent).not.toContain(reloadLabel);
});

it("checks a delayed notice even while the parent is unresolved", async () => {
  delayed = "info";
  await render();
  login = b;
  await act(async () => release());
  expect(host.querySelector("form")).toBeNull();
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
  vi.stubGlobal("fetch", async (_url:string, options:RequestInit) => {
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
    expect(host.textContent).not.toContain(reloadLabel);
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
  } else {
    expect(host.textContent).toContain("再読み込み");
    expectReload();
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
  await act(async () => release());
  expect(host.textContent).not.toContain(reloadLabel);
  await render(null);
  expect(host.textContent).not.toContain(reloadLabel);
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
  const button = expectReload();
  const reload = vi.fn();
  vi.stubGlobal("location",{href:"/tournaments/join#next",reload});
  button.click();
  expect(reload).not.toHaveBeenCalled();
  location.href = "/tournaments/join";
  button.click();
  expect(reload).toHaveBeenCalledTimes(1);
  SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID());
  button.click();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(actions).toEqual(["invite","info","apply","apply-status"]);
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
