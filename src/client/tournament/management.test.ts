// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOURNAMENT_NOTICE_VERSION, type TournamentCommand, type TournamentMatch } from "../../shared/tournament";
import { RoomClock } from "../live/clock";
import * as transport from "./transport";
import * as connection from "./connection";
import type { TournamentView } from "../../shared/tournament/live";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import { tournamentCreation } from "../../shared/tournament/validation";
import { startRequestClock, useNow } from "./parts";
import { TournamentOrganizerPage } from "./TournamentOrganizerPage";

const tabs: {root:ReturnType<typeof createRoot>; host:HTMLDivElement}[] = [];
const writes: TournamentCommand[] = [];
let eventId: string;
let match: TournamentMatch;
let active: TournamentMatch | undefined;
let failure: number | "lost" | undefined;
let login: string | undefined;
let offline: boolean;
let readFailure: number | undefined;
let listVersion: number;
let extra: TournamentMatch[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  writes.length = 0;
  eventId = "event";
  active = undefined;
  failure = undefined;
  login = "owner";
  offline = false;
  readFailure = undefined;
  listVersion = 1;
  extra = [];
  match = {...matchExample, id:"first", status:"pending", version:1, generation:null,
    openedAt:null, closedAt:null, startDeadline:null, outcome:null, reason:null,
    publishedAt:null, result:null, controlGeneration:null, phase:null};
  let removed = false;
  const serverNow = Date.now;
  const now = serverNow();
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url === "/api/auth/tournament-session") return login ? Response.json({userId:login,sessionId:"same"}) : new Response(null,{status:503});
    if (active && init.body && JSON.parse(String(init.body)).action === "takeover") {
      active = {...active, controlGeneration:2};
      return Response.json({status:"opened", tournamentId:eventId, matchId:active.id, generation:1, controlGeneration:2});
    }
    if (offline) throw new TypeError("offline");
    if (url === "/api/tournaments") return Response.json({now:serverNow(), tournaments:[
      {...tournamentExample, status:"ended", createdAt:now, openedAt:now, matchCount:1, id:"event", name:"期限の近い大会", expiresAt:now+60000},
      {...tournamentExample, status:"ended", createdAt:now, openedAt:now, matchCount:1, id:"later", name:"次の大会", expiresAt:now+120000},
    ]});
    if (url !== "/api/tournaments/"+eventId) throw new Error(url);
    if (!init.body && readFailure) return new Response(null, {status:readFailure});
    if (init.body) {
      const command: TournamentCommand = JSON.parse(String(init.body));
      writes.push(command);
      if (typeof failure === "number") return new Response(null, {status:failure});
      if (command.op === "remove" && failure === "lost") throw new TypeError("lost reply");
      if (command.op === "remove") {
        if (command.matchId !== match.id || command.version !== match.version || command.listVersion !== listVersion)
          return new Response(null, {status:409});
        removed = true;
        listVersion++;
      } else if (command.op === "add") {
        if (command.listVersion !== listVersion) return new Response(null, {status:409});
        extra.push({...match,...command.input,id:"added"});
        listVersion++;
      } else {
        if (command.op !== "editMatch" || command.matchId !== match.id || command.version !== match.version)
          return new Response(null, {status:409});
        match = {...match, ...command.input, version:match.version+1};
        if (failure === "lost") throw new TypeError("lost reply");
      }
    }
    const matches = [...(active ? [active] : []), ...(removed ? [] : [match]), ...extra];
    return Response.json({now:serverNow(), tournament:{...tournamentExample, id:eventId, status:active ? "active" : "draft",
      generation:1, version:1, listVersion, createdAt:now, openedAt:active ? now : null, endedAt:null,
      expiresAt:now+60000, currentMatch:active?.id ?? null, matchCount:matches.length, matches}});
  });
});
afterEach(() => {
  act(() => {
    for (const {root, host} of tabs.splice(0)) {
      root.unmount();
      host.remove();
    }
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function tab(list = false, edit = true) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  tabs.push({root, host});
  await act(async () => root.render(createElement(TournamentOrganizerPage, {user:null, tournamentId:list ? undefined : eventId})));
  const click = async (text:string) => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === text);
    expect(button?.disabled, text).toBe(false);
    await act(async () => button!.click());
  };
  const field = (name:string) => host.querySelector<HTMLInputElement | HTMLSelectElement>("form [name="+name+"]")!;
  const change = (name:string, value:string) => act(() => {
    const input = field(name);
    input.value = value;
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", {bubbles:true}));
  });
  if (edit) await click(list ? "大会を作る" : "編集");
  return {host, click, field, change};
}

it.each(["before", "after"])("keeps the original creator when login changes %s verification", async timing => {
  let switched = false;
  let verified = false;
  let submitting = false;
  let posts = 0;
  let matches = false;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url === "/api/auth/tournament-session") {
      if (submitting && !verified) {
        verified = true;
        switched = true;
        if (timing === "after") return Response.json({userId:"owner", sessionId:"same"});
      }
      return Response.json(switched ? {userId:"other", sessionId:"new"} : {userId:"owner", sessionId:"same"});
    }
    if (url !== "/api/tournaments") throw new Error("unexpected route");
    if (!init.body) return Response.json({now:Date.now(), tournaments:[]});
    posts++;
    const body = tournamentCreation.safeParse(JSON.parse(String(init.body)));
    matches = switched && body.success && body.data.expectedUserId === "owner" &&
      body.data.input.name === "大会" && body.data.input.organizerName === "運営";
    return new Response(null, {status:409});
  });
  const page = await tab(true);
  page.change("name","大会");
  page.change("organizerName","運営");
  submitting = true;
  await page.click("下書きを作成");
  expect(verified).toBe(true);
  expect(posts).toBe(timing === "before" ? 0 : 1);
  if (timing === "after") expect(matches).toBe(true);
});

it.each(["before", "during", "receipt", "lost", "refused", "logout", "unknown", "other", "outage"])(
  "binds creation to the account across reauthentication (%s)", async path => {
    const original = fetch;
    let sessionId = "first";
    let finish!: (response:Response) => void;
    const reply = new Promise<Response>(resolve => { finish = resolve; });
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
      if (url === "/api/auth/tournament-session") {
        if (sessionId === "logout") return new Response(null,{status:401});
        if (sessionId === "unknown") return Response.json({userId:"owner"});
        return Response.json({userId:login, sessionId});
      }
      if (!init.body) return original(url,init);
      posts.push(JSON.parse(String(init.body)));
      return reply;
    });
    const page = await tab(true);
    page.change("name","大会");
    page.change("organizerName","運営");
    vi.spyOn(window,"scrollTo").mockImplementation(() => {});
    const previous = location.href;
    try {
      if (path !== "during") sessionId = path;
      const button = [...page.host.querySelectorAll("button")].find(b => b.textContent === "下書きを作成")!;
      await act(async () => { button.click(); button.click(); });
      if (path === "logout" || path === "unknown") {
        expect(posts).toHaveLength(0);
        return;
      }
      expect(posts).toEqual([{expectedUserId:"owner",input:expect.objectContaining({name:"大会",organizerName:"運営"})}]);
      if (path !== "before") sessionId = "another";
      if (path === "other") login = "other";
      if (path !== "before" && path !== "receipt") await act(async () => { window.dispatchEvent(new Event("focus")); });
      if (path === "outage") sessionId = "unknown";
      await act(async () => finish(path === "lost" ? Response.error() : path === "refused" ?
        new Response(null,{status:403}) : Response.json({now:Date.now(), tournament:{
          ...tournamentExample, id:"created", matches:[], expiresAt:Date.now()+60000,
        }})));
      if (path === "before" || path === "during" || path === "receipt") expect(location.pathname).toMatch(/\/created$/);
      else {
        expect(location.href).toBe(previous);
        if (path === "outage") {
          expect(page.host.textContent).not.toContain("大会を作成しました");
          sessionId = "restored";
          await page.click("もう一度確認");
          expect(page.host.textContent).toContain("大会を作成しました");
        }
        if (path === "other") expect(page.host.textContent).not.toContain("大会を作成しました");
        if (path === "lost") expect(page.host.textContent).toContain("結果を確認できません");
        if (path === "refused") expect(page.host.textContent).toContain("承認が必要");
        await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
      }
      expect(posts).toHaveLength(1);
    } finally { history.replaceState(null,"",previous); }
  });

function deferred<T>() {
  let resolve!: (value:T) => void;
  let reject!: (reason:unknown) => void;
  const promise = new Promise<T>((done,fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
}

it.each(["before", "renewed", "after", "other", "logout"])("distinguishes an unsent creation after a login outage (%s)", async path => {
  const page = await tab(true);
  page.change("name","大会");
  page.change("organizerName","運営");
  const auth = vi.spyOn(transport,"tournamentSession");
  if (path === "after") auth.mockResolvedValueOnce({userId:"owner",sessionId:"same"});
  auth.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({
    userId:path === "other" ? "other" : "owner", sessionId:path === "before" ? "same" : "renewed",
  });
  const requests = vi.spyOn(transport,"management").mockImplementation(async (_, __, input) => {
    if (input) throw new transport.ManagementError(503);
    return {now:Date.now(),tournaments:[]};
  });
  const unsent = "大会の作成指示は送信していません";
  await page.click("下書きを作成");
  expect(page.host.textContent).toContain("ログインを確認できません");
  expect(page.host.textContent).not.toContain(unsent);
  expect(page.host.textContent).not.toContain("期限の近い大会");
  if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  if (path === "before") await page.click("もう一度確認");
  else await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.host.textContent).toContain("まだ大会がありません");
  expect(page.host.textContent).not.toContain("期限の近い大会");
  expect(page.host.textContent?.includes(unsent)).toBe(path === "before" || path === "renewed");
  if (path === "after") expect(page.host.textContent).toContain("結果を確認できません");
  expect(requests.mock.calls.filter(([, , input]) => input)).toHaveLength(path === "after" ? 1 : 0);
});

it.each(["approval", "origin", "expired", "other", "failed", "unconfirmed", "late401", "late403"])(
  "isolates the list at creation refusal before the identity check settles (%s)", async path => {
    const page = await tab(true);
    page.change("name","本人の大会");
    page.change("organizerName","運営");
    const original = fetch;
    const post = deferred<Response>();
    const old = deferred<Response>();
    const check = deferred<Response>();
    let sessionId = "same";
    let owner = "owner";
    let waiting = false;
    let reads = 0;
    let posts = 0;
    vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
      if (url === "/api/auth/tournament-session") return waiting ? check.promise : Response.json({userId:owner, sessionId});
      if (init.body) { posts++; return post.promise; }
      if (++reads === 1) return old.promise;
      if (path === "approval") return Response.json({code:"approval-required"},{status:403});
      return Response.json({now:Date.now(), tournaments:[]});
    });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await page.click("下書きを作成");
    expect(posts).toBe(1);
    const late = path.startsWith("late");
    if (late) {
      sessionId = "new";
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    }
    const formButton = () => [...page.host.querySelectorAll("button")].find(b => b.textContent === "大会を作る");
    const listIntro = () => [...page.host.querySelectorAll("p")].find(p => p.textContent?.includes("試合ごとに専用"));
    const renewed = listIntro();
    if (late) expect(renewed).toBeDefined();
    else expect(page.host.textContent).toContain("期限の近い大会");
    waiting = true;
    const expired = path === "expired" || path === "late401";
    const body = path === "unconfirmed" ? {code:"unconfirmed"} : path === "origin" ? {error:"同じサイトから操作してください。"} :
      {code:expired ? "unauthenticated" : "approval-required"};
    await act(async () => post.resolve(Response.json(body,{status:path === "unconfirmed" ? 503 : expired ? 401 : 403})));
    const assertList = () => {
      expect(page.host.textContent?.includes("ログインが必要です")).toBe(path === "expired");
      if (late) expect(listIntro()).toBe(renewed);
      else if (path === "unconfirmed") expect(page.host.textContent).toContain("期限の近い大会");
      else expect(page.host.textContent).not.toContain("期限の近い大会");
    };
    assertList();
    await act(async () => old.resolve(await original("/api/tournaments",{})));
    assertList();
    if (!late) expect(reads).toBe(1);
    if (path === "other") owner = "other";
    waiting = false;
    await act(async () => {
      if (path === "failed") check.reject(new Error());
      else check.resolve(Response.json({userId:owner, sessionId}));
    });
    expect(page.host.textContent).not.toContain("期限の近い大会");
    if (path === "other") expect(page.host.textContent).not.toContain("承認が必要");
    if (path === "approval") expect(page.host.textContent).toContain("大会運営の申請・確認");
    if (path === "failed") expect(page.host.textContent).toContain("ログインを確認できません");
    if (late) expect(listIntro()).toBe(renewed);
    if (path === "origin" || path === "expired") expect(formButton()).toBeDefined();
    expect(posts).toBe(1);
  });

it.each(["renewed", "other", "logout", "unconfirmed"])(
  "checks the old form submitted before React commits a renewed login (%s)", async path => {
    const page = await tab(true);
    page.change("name","本人の大会");
    page.change("organizerName","運営");
    const button = [...page.host.querySelectorAll("button")].find(b => b.textContent === "下書きを作成")!;
    const submitted = vi.fn();
    button.form!.addEventListener("submit",submitted);
    const renewed = {userId:"owner",sessionId:"new"};
    const confirmation = deferred<typeof renewed>();
    const auth = vi.spyOn(transport,"tournamentSession");
    if (path === "other") auth.mockResolvedValueOnce({userId:"other",sessionId:"other"});
    const interrupted = path === "other" || path === "logout";
    auth.mockResolvedValue(renewed);
    if (!interrupted) auth.mockResolvedValueOnce(renewed).mockReturnValueOnce(confirmation.promise);
    const requests = vi.spyOn(transport,"management").mockImplementation(async (_, __, input) => {
      if (input) throw new transport.ManagementError(403);
      return {now:Date.now(),tournaments:[]};
    });
    const posts = () => requests.mock.calls.flatMap(([, , input]) => input ? [input] : []);
    await act(async () => {
      if (path === "logout") window.dispatchEvent(new Event("dakenbu-logout"));
      if (path === "other") {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      }
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve(); // apply has updated the ref, but the old form is still mounted.
      expect(button.isConnected).toBe(true);
      const checks = auth.mock.calls.length;
      button.click();
      if (interrupted) expect(auth).toHaveBeenCalledTimes(checks);
    });
    expect(submitted).toHaveBeenCalledOnce();
    expect(button.isConnected).toBe(false);
    expect(posts()).toHaveLength(0);
    if (interrupted) return;
    expect(page.host.textContent).toContain("大会を作成しています");
    await act(async () => {
      if (path === "unconfirmed") confirmation.reject(new Error());
      else confirmation.resolve(renewed);
    });
    expect(posts()).toEqual(path === "unconfirmed" ? [] : [
      {expectedUserId:"owner",input:expect.objectContaining({name:"本人の大会",organizerName:"運営"})},
    ]);
    if (path === "renewed") expect(page.host.textContent).toContain("承認が必要");
  });

it.each(["focus", "interval", "logout", "other", "offline", "anonymous", "unchanged", "waiting", "late", "preflight-first"])(
  "orders anonymous checks around creation without restoring the old list (%s)", async path => {
    const page = await tab(true);
    page.change("name","本人の大会");
    page.change("organizerName","運営");
    const renewed = {userId:"owner", sessionId:"new"};
    const anonymous = {userId:null, sessionId:null};
    const first = deferred<typeof anonymous>();
    const second = deferred<typeof renewed>();
    const auth = vi.spyOn(transport,"tournamentSession").mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise).mockResolvedValue(renewed);
    const requests = vi.spyOn(transport,"management").mockImplementation(async (_, __, input) => {
      if (input) throw new transport.ManagementError(403);
      return {now:Date.now(),tournaments:[]};
    });
    const posts = () => requests.mock.calls.flatMap(([, , input]) => input ? [input] : []);
    const focus = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    if (path === "preflight-first") await page.click("下書きを作成");
    if (path === "interval") await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    else await focus();
    if (path !== "preflight-first") await page.click("下書きを作成");
    expect(auth).toHaveBeenCalledTimes(2);
    if (path === "late" || path === "preflight-first") {
      await act(async () => second.resolve(renewed));
      if (path === "preflight-first") expect(posts()).toHaveLength(0);
      await act(async () => first.resolve(anonymous));
    } else {
      if (path === "other") auth.mockResolvedValue({userId:"other",sessionId:"other"});
      const recovery = deferred<typeof renewed>();
      if (path === "waiting") auth.mockReturnValueOnce(recovery.promise);
      if (path === "unchanged") auth.mockResolvedValue({userId:"owner",sessionId:"same"});
      if (path === "anonymous") auth.mockResolvedValue(anonymous);
      if (path === "offline") auth.mockRejectedValue(new Error());
      await act(async () => first.resolve(anonymous));
      expect(page.host.textContent).not.toContain("期限の近い大会");
      expect(posts()).toHaveLength(0);
      if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
      await act(async () => second.resolve(renewed));
      if (path === "waiting") {
        expect(posts()).toHaveLength(0);
        expect(page.host.textContent).not.toContain("期限の近い大会");
        await act(async () => recovery.resolve(renewed));
      }
    }
    expect(page.host.textContent).not.toContain("期限の近い大会");
    // Each refreshed list also verifies its response, as does the refused POST.
    const reads = requests.mock.calls.length - posts().length;
    expect(auth.mock.calls.length - reads - posts().length).toBeLessThanOrEqual(3);
    expect(posts()).toEqual(["logout","other","offline","anonymous","unchanged"].includes(path) ? [] : [
      {expectedUserId:"owner",input:expect.objectContaining({name:"本人の大会"})},
    ]);
  });

it.each(["401-first", "same-turn", "creator-first", "renewal-first", "post", "receipt",
  "logout", "other", "return", "failed", "retry", "storage", "post-logout", "post-other", "stale-other", "stale-failed"])(
  "retires a refused list without replaying creation (%s)", async path => {
    const page = await tab(true);
    page.change("name","本人の大会");
    page.change("organizerName","運営");
    const list = deferred<never>();
    const creator = deferred<{userId:string;sessionId:string}>();
    const renewal = deferred<{userId:string;sessionId:string}>();
    const post = deferred<Awaited<ReturnType<typeof transport.management>>>();
    const renewed = {userId:"owner", sessionId:"new"};
    const other = {userId:"other", sessionId:"other"};
    const read = vi.spyOn(transport,"management").mockReturnValueOnce(list.promise)
      .mockImplementation(async (_, __, input) => input ? post.promise : {now:Date.now(), tournaments:[]});
    const posts = () => read.mock.calls.flatMap(([, , input]) => input ? [input] : []);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    const auth = vi.spyOn(transport,"tournamentSession").mockReturnValueOnce(creator.promise)
      .mockReturnValueOnce(renewal.promise).mockResolvedValue(renewed);
    vi.spyOn(window,"scrollTo").mockImplementation(() => {});
    const previous = location.href;
    try {
      await page.click("下書きを作成");
      if (["creator-first","post","receipt","post-logout","post-other"].includes(path)) {
        await act(async () => creator.resolve(path === "creator-first" ? renewed : {userId:"owner",sessionId:"same"}));
        expect(posts()).toHaveLength(1);
      }
      const finish = () => post.resolve({now:Date.now(), tournament:{
        status:"draft", version:1, listVersion:1, generation:1, createdAt:Date.now(), openedAt:null,
        endedAt:null, currentMatch:null, matchCount:0,
        ...tournamentExample, id:"created", matches:[], expiresAt:Date.now()+60000,
      }});
      if (path === "receipt") await act(async () => finish());
      await act(async () => {
        if (path === "same-turn") creator.resolve({userId:"owner",sessionId:"same"});
        list.reject(new transport.ManagementError(401));
      });
      expect(page.host.textContent).not.toContain("期限の近い大会");
      if (path === "logout" || path === "post-logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
      if (path === "storage") await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", {key:"dakenbu_logout"}));
      });
      if (path === "401-first") {
        await act(async () => creator.resolve(renewed));
        expect(posts()).toHaveLength(0);
      }
      const switched = ["other","return","post-other"].includes(path);
      if (switched) auth.mockResolvedValue(other);
      await act(async () => {
        if (path === "failed" || path === "retry") renewal.reject(new Error());
        else renewal.resolve(switched ? other : renewed);
      });
      if (path === "retry") await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      if (path === "return") {
        auth.mockResolvedValue(renewed);
        await act(async () => { window.dispatchEvent(new Event("focus")); });
      }
      await act(async () => {
        if (path === "stale-failed") creator.reject(new Error());
        else creator.resolve(path === "stale-other" ? other : renewed);
      });
      await act(async () => finish());
      await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
      if (switched || ["logout","failed","retry","storage","post-logout","stale-other","stale-failed"].includes(path)) {
        expect(posts()).toHaveLength(path.startsWith("post-") ? 1 : 0);
        expect(location.href).toBe(previous);
        expect(page.host.textContent).not.toContain("大会を作成しました");
      } else {
        expect(posts()).toEqual([{expectedUserId:"owner",input:expect.objectContaining({name:"本人の大会"})}]);
        expect(location.pathname).toMatch(/\/created$/);
      }
    } finally { history.replaceState(null,"",previous); }
  });

const removal = (host:HTMLElement) => host.querySelector<HTMLElement>('[role="group"][aria-label="試合削除の確認"]');

it("keeps the page running during removal and returns focus on cancellation", async () => {
  const dialog = vi.spyOn(window,"confirm").mockReturnValue(false);
  const {host,click} = await tab(false,false);
  await click("試合を削除");
  expect(dialog).not.toHaveBeenCalled();
  expect(removal(host)?.textContent).toContain(match.name);
  expect(document.activeElement?.textContent).toBe("キャンセル");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(removal(host)).not.toBeNull();
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})); });
  expect(document.activeElement?.textContent).toBe("試合を削除");
  await click("試合を削除");
  await click("キャンセル");
  expect(removal(host)).toBeNull();
  expect(writes).toEqual([]);
});

it("keeps editing live and sends only the original versions if another tab saves before the poll", async () => {
  const page = await directing();
  await page.click("試合を削除");
  await act(async () => vi.advanceTimersByTimeAsync(1400));
  page.change("name","確認中も入力");
  expect(page.field("name").value).toBe("確認中も入力");
  expect(removal(page.host)).not.toBeNull();
  match = {...match,version:2,name:"別タブの試合"};
  listVersion++;
  await page.click("削除を確定");
  expect(writes).toEqual([{op:"remove",matchId:"first",version:1,listVersion:1}]);
  expect(page.host.querySelector("ol")).toBeNull();
  expect(page.disconnect).not.toHaveBeenCalled();
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("別タブの試合");
  expect(removal(page.host)).toBeNull();
});

it("removes the confirmed pending match once even on repeated clicks", async () => {
  const {host,click} = await tab(false,false);
  await click("試合を削除");
  const submit = removal(host)!.querySelectorAll("button")[1];
  await act(async () => { submit.click(); submit.click(); });
  expect(writes).toEqual([{op:"remove",matchId:"first",version:1,listVersion:1}]);
  expect(host.textContent).toContain("まだ試合がありません");
});

it.each(["version","list","replacement","closed","permission"])("drops removal on a %s change during polling", async cause => {
  const {host,click} = await tab(false,false);
  await click("試合を削除");
  const submit = removal(host)!.querySelectorAll("button")[1];
  if (cause === "version") match = {...match,version:2};
  if (cause === "list") listVersion++;
  if (cause === "replacement") match = {...match,id:"replacement"};
  if (cause === "closed") match = {...match,status:"closed"};
  if (cause === "permission") readFailure = 403;
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(removal(host)).toBeNull();
  await act(async () => submit.click());
  expect(writes).toEqual([]);
});

async function concurrentEdit() {
  const first = await tab();
  first.change("name","入力中");
  const second = await tab();
  second.change("mode","wins");
  second.change("teamSize","4");
  second.change("packId","preset-ja-academic");
  second.change("name","別タブの試合");
  act(() => second.field("passcodeRequired").click());
  await second.click("試合の変更を保存");
  expect(match).toMatchObject({version:2, config:{mode:"wins",teamSize:4}, passcodeRequired:true});
  return first;
}

it("saves a rename from the version explicitly reopened after a poll", async () => {
  const first = await concurrentEdit();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(first.host.querySelector("li h3")?.textContent).toContain("別タブの試合");
  expect(first.field("name").value).toBe("入力中");
  expect(first.field("mode").value).toBe("total");
  expect(first.host.textContent).toContain("入力中の内容を破棄");
  await first.click("編集");
  expect(first.host.textContent).not.toContain("入力中の内容を破棄");
  const displayed = ["name","mode","teamSize","packId"].map(name => first.field(name).value);
  first.change("name","決勝");
  await first.click("試合の変更を保存");
  expect.soft(displayed).toEqual(["別タブの試合","wins","4","preset-ja-academic"]);
  expect.soft(writes[1]).toEqual({op:"editMatch",matchId:"first",version:2,input:{
    name:"決勝", config:{mode:"wins",teamSize:4,signupMinutes:60}, packId:"preset-ja-academic", passcodeRequired:true}});
  expect.soft(match).toMatchObject({version:3,name:"決勝",config:{mode:"wins"}});
  expect(first.host.querySelector("li")?.textContent).toContain("1対1の勝ち数");
});

it("keeps unsaved fields when editing the same version again", async () => {
  const first = await tab();
  first.change("name","準決勝");
  first.change("teamSize","3");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  await first.click("編集");
  expect(first.field("name").value).toBe("準決勝");
  expect(first.host.textContent).not.toContain("入力中の内容を破棄");
  expect(first.field("teamSize").value).toBe("3");
  await first.click("試合の変更を保存");
  expect(writes).toMatchObject([{op:"editMatch", version:1, input:{name:"準決勝", config:{teamSize:3}}}]);
});

it("submits the original version after focus and allows a fresh edit after conflict", async () => {
  const first = await concurrentEdit();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(first.host.querySelector("li h3")?.textContent).toContain("別タブの試合");
  await first.click("試合の変更を保存");
  expect(writes[1]).toMatchObject({op:"editMatch",matchId:"first",version:1,input:{...matchExample,name:"入力中"}});
  expect(first.host.querySelector('[role="alert"]')?.textContent).toContain("別の画面で変更がありました");
  expect(first.host.textContent).toContain("試合の変更は保存されませんでした");
  expect(match.version).toBe(2);
  await first.click("最新の状態を読み直す");
  await first.click("編集");
  expect(first.field("mode").value).toBe("wins");
  expect(first.field("name").value).toBe("別タブの試合");
  first.change("name","再編集");
  await first.click("試合の変更を保存");
  expect(writes[2]).toMatchObject({op:"editMatch",version:2,input:{name:"再編集",config:{mode:"wins"}}});
  expect(match).toMatchObject({version:3,name:"再編集",config:{mode:"wins"}});
});

async function directing({tournamentId,matchId} = {tournamentId:"event",matchId:"live"}) {
  eventId = tournamentId;
  active = {...match,id:matchId,status:"open",generation:1,controlGeneration:1,phase:"lobby",openedAt:Date.now()};
  const disconnect = vi.fn();
  const clock = new RoomClock();
  const deadline = Date.now()+120000;
  const view: TournamentView = {tournamentId, matchId, generation:1, role:"director",
    tournament:tournamentExample, match:active, revision:3, noticeVersion:1, startBy:deadline, viewUntil:deadline,
    eraseBy:deadline, closesAt:deadline, hostConfirmed:true, canStart:false, phase:"lobby", roster:[]};
  vi.spyOn(connection, "useRoom").mockImplementation((access) => {
    useEffect(() => () => { disconnect(); }, []);
    return "role" in access && access.role === "director" ? {view, clock, reconnecting:false} : undefined;
  });
  const page = await tab();
  await page.click("進行を引き取る");
  await page.click("編集");
  expect(page.host.textContent).toContain("運営者の確認　済み");
  page.change("name","入力中");
  return {...page,disconnect};
}

it("keeps the original input and version during a manual refresh", async () => {
  const page = await concurrentEdit();
  await page.click("最新の状態を読み直す");
  expect(page.field("name")?.value).toBe("入力中");
  expect(page.field("mode").value).toBe("total");
  await page.click("試合の変更を保存");
  expect(writes[1]).toMatchObject({op:"editMatch",version:1});
  expect(page.host.textContent).toContain("別の画面で変更がありました");
});

it.each(["poll", "manual", "offline", "switched"])("stops the old director before verifying a management handoff (%s)", async path => {
  extra = [savedMatch()];
  const page = await directing();
  expect(page.host.textContent).toContain("中止して閉室");
  expect(page.host.textContent).toContain("青の勝ち");
  const pending = deferred<{userId:string; sessionId:string}>();
  const check = vi.spyOn(transport,"tournamentSession").mockReturnValueOnce(pending.promise);
  const read = vi.spyOn(transport,"management");
  active = {...active!,controlGeneration:3,name:"引継ぎ後の試合"};
  if (path === "poll") await act(async () => vi.advanceTimersByTimeAsync(5000));
  else await page.click("最新の状態を読み直す");
  expect(check).toHaveBeenCalledOnce();
  expect(check.mock.calls[0][0].aborted).toBe(false);
  expect(read).toHaveBeenCalledOnce();
  expect(page.disconnect).toHaveBeenCalledOnce();
  expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");
  expect(page.host.textContent).not.toMatch(/中止して閉室|進行を引き取る|試合一覧|冬の交流戦|引継ぎ後の試合|青の勝ち/);
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  if (path === "offline") {
    await act(async () => pending.reject(new Error("offline")));
    expect(page.host.textContent).toContain("ログインを確認できません");
    expect(page.host.textContent).not.toContain("引継ぎ後の試合");
    active = {...active,controlGeneration:2};
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  } else {
    if (path === "switched") {
      login = "other";
      readFailure = 403;
    }
    await act(async () => pending.resolve({userId:login!,sessionId:"same"}));
  }
  expect(page.host.textContent).not.toContain("中止して閉室");
  if (path === "switched") {
    expect(page.host.textContent).toContain("承認が必要");
    expect(page.host.textContent).not.toMatch(/引き取りました|引継ぎ後の試合|青の勝ち/);
    expect(page.host.querySelector("form")).toBeNull();
  } else {
    expect(page.host.textContent).toContain("進行を引き取る");
    expect(page.host.textContent).toContain("引継ぎ後の試合");
    expect(page.host.textContent).toContain("青の勝ち");
    expect(page.field("name").value).toBe("入力中");
    if (path !== "offline") expect(read).toHaveBeenCalledOnce();
  }
  expect(writes).toEqual([]);
});

it.each(["older", "same", "match", "generation", "closed"])("does not infer a handoff from a different or unchanged room (%s)", async path => {
  const page = await directing();
  const pending = deferred<{userId:string; sessionId:string}>();
  vi.spyOn(transport,"tournamentSession").mockReturnValueOnce(pending.promise);
  active = {...active!, controlGeneration:path === "older" ? 1 : path === "same" ? 2 : 3};
  if (path === "match") active.id = "another";
  if (path === "generation") active.generation = 2;
  if (path === "closed") active = {...savedMatch(),id:active.id,controlGeneration:3};
  await page.click("最新の状態を読み直す");
  expect(page.disconnect).not.toHaveBeenCalled();
  expect(page.host.textContent).toContain("中止して閉室");
  await act(async () => pending.resolve({userId:"owner",sessionId:"same"}));
  expect(page.host.textContent).not.toContain("別の画面が進行を引き取りました。");
  if (path === "closed") expect(page.host.textContent).toContain("青の勝ち");
  else expect(page.disconnect).not.toHaveBeenCalled();
});

it.each([4, 5])("compares the first read after retaking control with the new director (generation %i)", async generation => {
  const page = await directing();
  const end = vi.mocked(connection.useRoom).mock.calls.at(-1)![1];
  active = {...active!,controlGeneration:3};
  const old = await transport.management(new AbortController().signal,eventId);
  const delayed = deferred<typeof old>();
  const read = vi.spyOn(transport,"management").mockReturnValueOnce(delayed.promise);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  await act(async () => end("replaced"));
  expect(read.mock.calls[0][0].aborted).toBe(true);
  expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");

  vi.spyOn(transport,"perform").mockResolvedValueOnce({status:"opened",tournamentId:eventId,matchId:active.id,
    generation:1,controlGeneration:4});
  active = {...active,controlGeneration:generation};
  const pending = deferred<{userId:string; sessionId:string}>();
  const check = vi.spyOn(transport,"tournamentSession").mockReturnValueOnce(pending.promise);
  await page.click("進行を引き取る");
  const checkDirector = () => {
    expect(page.host.textContent?.includes("中止して閉室")).toBe(generation === 4);
    expect(page.host.textContent?.includes("別の画面が進行を引き取りました。")).toBe(generation === 5);
  };
  checkDirector();
  await act(async () => delayed.resolve(old));
  await act(async () => end("replaced"));
  checkDirector();
  expect(check).toHaveBeenCalledOnce();
  expect(check.mock.calls[0][0].aborted).toBe(false);
  await act(async () => pending.resolve({userId:"owner",sessionId:"same"}));
  checkDirector();
  expect(read).toHaveBeenCalledTimes(3);
});

it("explains why an unsent edit was closed during a handoff", async () => {
  const page = await directing();
  active = {...active!,controlGeneration:3};
  await act(async () => vi.mocked(connection.useRoom).mock.calls.at(-1)![1]("replaced"));
  expect(page.host.textContent).toContain("入力中の変更は保存されていません");
  expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");
  const open = active;
  active = {...savedMatch(),id:active.id};
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("青の勝ち");
  expect(page.host.textContent).not.toContain("別の画面が進行を引き取りました。");
  active = open;
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(page.host.textContent).not.toMatch(/進行を引き取る|募集中/);
  expect(writes).toEqual([]);
});

it.each(["focus","socket","cancel","save","renewed","other","logout","expiry","tournament"])(
  "restores a new match only after verifying the same login and tournament at handoff (%s)", async path => {
    const page = await directing();
    await page.click("試合を追加");
    page.change("name"," 追加分 ");
    page.change("mode","cup");
    page.change("size","8");
    const original = {userId:"owner",sessionId:"same"};
    const verify = deferred<typeof original>();
    const checks = vi.spyOn(transport,"tournamentSession").mockResolvedValueOnce(original).mockReturnValueOnce(verify.promise);
    active = {...active!,controlGeneration:3};
    if (path !== "save") listVersion++;
    const focus = () => act(async () => { window.dispatchEvent(new Event("focus")); });
    if (path === "socket") await act(async () => vi.mocked(connection.useRoom).mock.calls.at(-1)![1]("replaced"));
    else await focus();
    expect(checks).toHaveBeenCalledTimes(2);
    expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");
    expect(page.host.querySelector("form, ol, header h2")).toBeNull();
    expect(page.host.textContent).not.toMatch(/進行を引き取る|中止して閉室/);
    if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
    if (path === "expiry") await act(async () => vi.advanceTimersByTimeAsync(60000));
    if (path === "tournament") {
      eventId = "another";
      await act(async () => tabs[0].root.render(createElement(TournamentOrganizerPage,{user:null,tournamentId:eventId})));
    }
    const login = path === "renewed" ? {...original,sessionId:"new"} : path === "other" ? {...original,userId:"other"} : original;
    checks.mockResolvedValue(login);
    await act(async () => verify.resolve(login));
    expect(writes).toEqual([]);
    if (["renewed","other","logout","expiry","tournament"].includes(path)) {
      expect(page.host.querySelector("form")).toBeNull();
      checks.mockResolvedValue(original);
      await focus();
      if (path !== "expiry") expect(page.host.textContent).toContain("試合一覧");
      expect(page.host.querySelector("form")).toBeNull();
      return;
    }
    expect(page.host.textContent).toContain("進行を引き取る");
    expect(["name","mode","size"].map(name => page.field(name)?.value)).toEqual([" 追加分 ","cup","8"]);
    if (path === "cancel") {
      await page.click("キャンセル");
      expect(writes).toEqual([]);
    } else {
      await page.click("試合を保存");
      expect(writes).toMatchObject([{op:"add",listVersion:1,input:{name:"追加分",config:{mode:"cup",size:8}}}]);
      if (path === "save") expect(page.host.querySelector("ol")?.textContent).toContain("追加分");
      else expect(page.host.textContent).toContain("別の画面で変更がありました");
    }
    await focus();
    expect(page.host.querySelector("form")).toBeNull();
  });

it.each(["editing","saved"])("keeps only unsaved corrections to a rejected new match at handoff (%s)", async state => {
  const page = await directing();
  await page.click("試合を追加");
  page.change("name","追\t加");
  failure = 400;
  await page.click("試合を保存");
  expect(page.host.textContent).toContain("入力内容を確認してください。");
  failure = undefined;
  page.change("name","修正後");
  page.change("mode","wins");
  active = {...active!,controlGeneration:3};
  if (state === "saved") await page.click("試合を保存");
  else {
    listVersion++;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
  }
  expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");
  if (state === "saved") {
    expect(page.host.querySelector("form")).toBeNull();
    expect(page.host.querySelector("ol")?.textContent).toContain("修正後");
  } else {
    expect(writes).toHaveLength(1);
    expect(page.field("name")?.value).toBe("修正後");
    expect(page.field("mode")?.value).toBe("wins");
    await page.click("試合を保存");
    expect(page.host.textContent).toContain("別の画面で変更がありました");
  }
  expect(writes).toMatchObject([
    {op:"add",listVersion:1,input:{name:"追\t加"}},
    {op:"add",listVersion:1,input:{name:"修正後",config:{mode:"wins"}}},
  ]);
});

it("does not resume a new match when a socket handoff interrupts its save", async () => {
  const page = await directing();
  await page.click("試合を追加");
  page.change("name","送信中");
  const reply = deferred<never>();
  const requests = vi.spyOn(transport,"management").mockReturnValueOnce(reply.promise);
  await page.click("試合を保存");
  active = {...active!,controlGeneration:3};
  await act(async () => vi.mocked(connection.useRoom).mock.calls.at(-1)![1]("replaced"));
  expect(requests.mock.calls[0][0].aborted).toBe(true);
  await act(async () => reply.reject(new transport.ManagementError(400)));
  expect(page.host.textContent).toContain("進行を引き取る");
  expect(page.host.querySelector("form")).toBeNull();
  expect(requests.mock.calls.filter(([, , input]) => input)).toHaveLength(1);
});

it.each([401,403,404])("discards the new match when a handoff read is refused (%i)", async status => {
  const page = await directing();
  await page.click("試合を追加");
  page.change("name","追加分");
  readFailure = status;
  await act(async () => vi.mocked(connection.useRoom).mock.calls.at(-1)![1]("replaced"));
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  readFailure = undefined;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.host.querySelector("form")).toBeNull();
  expect(writes).toEqual([]);
});

it.each(["poll", "manual"])("keeps the new match form but blocks saving while the closing read catches up (%s)", async path => {
  const page = await directing();
  await page.click("試合を追加");
  page.change("name","追加の試合");
  page.change("mode","wins");
  const form = page.host.querySelector("form")!;
  const open = await transport.management(new AbortController().signal,eventId);
  const pending = deferred<typeof open>();
  const read = vi.spyOn(transport,"management").mockReturnValueOnce(pending.promise);
  const close = vi.spyOn(transport,"perform").mockResolvedValueOnce({status:"closed"});
  vi.stubGlobal("confirm", () => true);
  await page.click("中止して閉室");
  expect(close.mock.calls[0][0]).toMatchObject({action:"close",matchId:"live"});
  expect(read).toHaveBeenCalledOnce();
  const checkForm = (busy:boolean) => {
    expect(page.host.querySelector("form")).toBe(form);
    expect(page.field("name").value).toBe("追加の試合");
    expect(page.field("mode").value).toBe("wins");
    expect(form.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(busy);
    if (busy) expect(page.host.textContent).not.toMatch(/進行を引き取る|募集中|試合一覧|大会を削除|冬の交流戦/);
  };
  checkForm(true);
  await act(async () => pending.resolve(open));
  checkForm(true);
  await act(async () => form.requestSubmit());
  expect(writes).toEqual([]);
  active = {...savedMatch(),id:active!.id};
  if (path === "poll") await act(async () => vi.advanceTimersByTimeAsync(5000));
  else await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("青の勝ち");
  checkForm(false);
});

it.each(["takeover", "director"])("hides a closed room during and after a stale read while keeping the edit (%s)", async path => {
  const page = await directing();
  const end = vi.mocked(connection.useRoom).mock.calls.at(-1)![1];
  if (path === "takeover") {
    active = {...active!,controlGeneration:3};
    await act(async () => end("replaced"));
    expect(page.host.textContent).toContain("別の画面が進行を引き取りました。");
    await page.click("編集");
    page.change("name","入力中");
  }
  const form = page.host.querySelector("form");
  const open = await transport.management(new AbortController().signal,eventId);
  const pending = deferred<typeof open>();
  const read = vi.spyOn(transport,"management").mockReturnValueOnce(pending.promise);
  if (path === "takeover") {
    vi.spyOn(transport,"perform").mockResolvedValueOnce({status:"closed"});
    await page.click("進行を引き取る");
  } else await act(async () => end("closed"));
  const checkClosed = () => {
    expect(page.host.textContent).toContain("閉室しました。");
    expect(page.host.textContent).not.toMatch(/進行を引き取る|募集中|別の画面が進行を引き取りました|試合一覧/);
    expect(page.host.querySelector("header h2")).toBeNull();
    expect(page.host.querySelector("form")).toBe(form);
    expect(page.field("name").value).toBe("入力中");
    expect(page.host.querySelector<HTMLButtonElement>("form button[type=submit]")?.disabled).toBe(true);
  };
  expect(read).toHaveBeenCalledOnce();
  checkClosed();
  await act(async () => pending.resolve(open));
  checkClosed();
  active = {...active!,status:"opening",phase:null,controlGeneration:null,openedAt:null};
  await page.click("最新の状態を読み直す");
  checkClosed();
  active = {...savedMatch(),id:active.id};
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(page.host.textContent).toContain("青の勝ち");
  expect(page.field("name").value).toBe("入力中");
  expect(page.host.querySelector<HTMLButtonElement>("form button[type=submit]")?.disabled).toBe(false);
  expect(writes).toEqual([]);
});

it.each(["before", "after", "poll", "success", "saved-only", "lost", "denied", "logout", "read-failed"])(
  "reports a pending match edit across a director handoff (%s)", async path => {
    const page = await directing();
    const conflict = !["success","saved-only","lost"].includes(path);
    if (conflict) {
      const other = await tab();
      other.change("mode","wins");
      other.change("name","別タブの試合");
      await other.click("試合の変更を保存");
    }
    if (path === "lost") failure = "lost";
    const original = fetch;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
      if (url === "/api/tournaments/event" && init.body) {
        try {
          const response = await original(url,init);
          return path === "saved-only" ? Response.json({editSaved:true}) : response;
        }
        finally { await wait; }
      }
      return original(url,init);
    });
    const end = vi.mocked(connection.useRoom).mock.calls.at(-1)![1];
    await page.click("試合の変更を保存");
    expect(writes.at(-1)).toMatchObject({op:"editMatch",version:1,input:{name:"入力中"}});
    if (path === "after" || path === "poll") await act(async () => release());
    if (path === "denied") readFailure = 403;
    if (path === "read-failed") readFailure = 503;
    if (path !== "poll") {
      active = {...active!,controlGeneration:3};
      await act(async () => end("replaced"));
      expect(page.disconnect).toHaveBeenCalledOnce();
      if (path !== "after") {
        expect(page.host.querySelector("ol")).toBeNull();
        expect(page.host.textContent).toContain("保存できたか確認しています");
      }
      if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
      await act(async () => release());
    }
    if (path === "denied" || path === "logout") {
      expect(page.host.querySelector("ol")).toBeNull();
      expect(page.host.textContent).not.toContain("別の画面で変更がありました");
      if (path === "denied") expect(page.host.textContent).toContain("承認が必要");
      return;
    }
    const message = conflict ? "別の画面で変更がありました" :
      path === "lost" ? "保存結果を確認できません" : "試合の変更を保存しました";
    if (path === "read-failed") {
      expect(page.host.textContent).toContain(message);
      expect(page.host.textContent).toContain("最新の大会情報を取得できませんでした");
      expect(page.host.querySelector("ol")).toBeNull();
      readFailure = undefined;
      await page.click("最新の状態を読み直す");
    }
    if (path !== "poll") expect(page.host.querySelector("ol")?.textContent).toContain(conflict ? "別タブの試合" : "入力中");
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(page.host.textContent).toContain(message);
    if (path === "poll") expect(page.disconnect).not.toHaveBeenCalled();
    await page.click("編集");
    expect(page.field("name").value).toBe(conflict ? "別タブの試合" : "入力中");
    expect(page.field("mode").value).toBe(conflict ? "wins" : "total");
    expect(writes).toHaveLength(conflict ? 2 : 1);
  });

it.each(["switched", "expired"])("hides a saved edit when access changes (%s)", async cause => {
  const page = await directing();
  const original = fetch;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    const response = await original(url, init);
    if (url === "/api/tournaments/event" && init.body) {
      if (cause === "switched") login = "other";
      // The new account cannot read the original owner's tournament either.
      readFailure = 404;
      return Response.json({editSaved:true});
    }
    return response;
  });
  await page.click("試合の変更を保存");
  expect(page.host.querySelector("ol")).toBeNull();
  expect(page.host.textContent).not.toContain("試合の変更を保存しました");
  expect(page.disconnect).toHaveBeenCalledOnce();
  expect(writes).toHaveLength(1);
});

it.each(["before", "same", "renewed", "other", "logout", 401, 403, 404] as const)(
  "asks only the original owner to check an edit sent before a login outage (%s)", async path => {
    const page = await tab();
    page.change("name","保存した試合");
    const auth = vi.spyOn(transport,"tournamentSession");
    if (path !== "before") auth.mockResolvedValueOnce({userId:"owner",sessionId:"same"});
    auth.mockRejectedValueOnce(new TypeError("offline"));
    await page.click("試合の変更を保存");
    expect(match.version).toBe(path === "before" ? 1 : 2);
    expect(page.host.textContent).toContain("ログインを確認できません");
    expect(page.host.textContent).not.toContain("保存結果");
    expect(page.host.querySelector("ol")).toBeNull();
    if (path === "renewed") auth.mockResolvedValue({userId:"owner",sessionId:"new"});
    if (path === "other") {
      login = "other";
      match = {...match,name:"別の試合"};
    }
    if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
    if (typeof path === "number") readFailure = path;
    const focus = () => act(async () => { window.dispatchEvent(new Event("focus")); });
    if (path === "same") await page.click("もう一度確認");
    else await focus();
    if (path === "same" || path === "renewed") {
      expect(page.host.textContent).toContain("試合の保存結果を確認できません");
      expect(page.host.textContent).toContain("もう一度保存する前に、試合一覧");
      expect(page.host.querySelector("ol")?.textContent).toContain("保存した試合");
      expect(page.host.querySelector("form")).toBeNull();
      await page.click("編集");
      expect(page.field("name").value).toBe("保存した試合");
    } else if (readFailure) {
      expect(page.host.querySelector("ol")).toBeNull();
      readFailure = undefined;
      await focus();
      expect(!!page.host.querySelector("ol")).toBe(path !== 404);
    } else {
      expect(page.host.querySelector("ol")).not.toBeNull();
      if (path === "other") expect(page.host.textContent).not.toContain("保存した試合");
    }
    expect(page.host.textContent).not.toContain("保存結果");
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(page.host.textContent).not.toContain("保存結果");
    expect(writes).toHaveLength(path === "before" ? 0 : 1);
  });

it.each([undefined, 409, 503])("refreshes only the list after a saved edit without a snapshot (GET %s)", async status => {
  const page = await directing();
  const original = fetch;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    const response = await original(url, init);
    if (url === "/api/tournaments/event" && init.body) {
      readFailure = status;
      extra = [{...match, id:"extra", name:"追加された試合"}];
      return Response.json({editSaved:true});
    }
    return response;
  });
  await page.click("試合の変更を保存");
  expect(page.host.textContent).toContain("試合の変更を保存しました");
  if (status) {
    expect(page.host.querySelector("ol")).toBeNull();
    expect(page.host.textContent).toContain("最新の大会情報を取得できませんでした");
    readFailure = undefined;
    await act(async () => vi.advanceTimersByTimeAsync(5000));
  }
  expect(page.host.querySelector("ol")?.textContent).toContain("追加された試合");
  expect(page.host.textContent).toContain("試合の変更を保存しました");
  expect(page.host.textContent).not.toContain("保存されませんでした");
  expect(page.disconnect).not.toHaveBeenCalled();
  await page.click("編集");
  expect(page.field("name").value).toBe("入力中");
  expect(writes).toHaveLength(1);
});

it.each(["conflict", "lost"])("keeps the confirmed director across edit failure %s and reload", async status => {
  const page = await directing();
  if (status === "conflict") match = {...match,version:2,name:"別タブの試合"};
  else failure = "lost";
  await page.click("試合の変更を保存");
  expect(page.disconnect).not.toHaveBeenCalled();
  expect(page.host.textContent).toContain("運営者の確認　済み");
  expect(page.host.querySelector("ol")).toBeNull();
  expect(page.host.querySelector("header h2")).toBeNull();
  expect(page.host.querySelector("form [name=name]")).toBeNull();
  await page.click("最新の状態を読み直す");
  expect(page.disconnect).not.toHaveBeenCalled();
  expect(page.host.textContent).toContain("運営者の確認　済み");
  await page.click("編集");
  expect(page.field("name").value).toBe(status === "conflict" ? "別タブの試合" : "入力中");
  expect(writes).toMatchObject([{op:"editMatch",version:1}]);
});

it.each([401,403,404])("disconnects on an edit refusal with status %i", async status => {
  const page = await directing();
  failure = status;
  await page.click("試合の変更を保存");
  expect(page.disconnect).toHaveBeenCalledOnce();
  expect(page.host.textContent).not.toContain("この画面で進行中");
  expect(page.host.querySelector("ol")).toBeNull();
});

it.each(["closed","replaced","expired","switched","unknown"])("stops directing after conflict when %s", async cause => {
  const page = await directing();
  failure = 409;
  await page.click("試合の変更を保存");
  expect(page.disconnect).not.toHaveBeenCalled();
  if (cause === "closed") active = {...active!,status:"closed",closedAt:Date.now()};
  if (cause === "replaced") active = {...active!,controlGeneration:3};
  if (cause === "switched") login = "other";
  if (cause === "unknown") login = undefined;
  if (cause === "expired") {
    offline = true;
    await act(async () => vi.advanceTimersByTimeAsync(59000));
    expect(page.disconnect).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  } else await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.disconnect).toHaveBeenCalledOnce();
  expect(page.host.textContent).not.toContain("この画面で進行中");
});

it.each([
  ["試合を追加","add",409],
  ["再試合を追加","add",503],
  ["下へ","reorder",409],
  ["試合を削除","remove",409],
  ["試合を削除","remove",503],
  ["試合を削除","remove","lost"],
] as const)("keeps the director through %s (%s, %s) and a conflicting re-read", async (label,op,status) => {
  extra = [{...match,id:"next"}, {...match,id:"past",status:"closed",outcome:"completed",closedAt:Date.now()}];
  const page = await directing();
  failure = status;
  await page.click(label);
  if (op === "remove") await page.click("削除を確定");
  if (label === "試合を追加") {
    page.change("name","追加分");
    await act(async () => page.host.querySelector<HTMLButtonElement>("form button[type=submit]")!.click());
  }
  expect(writes).toMatchObject([{op,listVersion:1}]);
  const check = () => {
    expect(page.disconnect).not.toHaveBeenCalled();
    expect(page.host.textContent).toContain("運営者の確認　済み");
    expect(page.host.textContent).not.toContain("試合一覧");
    expect(page.host.querySelector("form")).toBeNull();
  };
  check();
  readFailure = 409;
  await page.click("最新の状態を読み直す");
  check();
  readFailure = undefined;
  match = {...match,version:2,name:"更新後"};
  await page.click("最新の状態を読み直す");
  expect(page.disconnect).not.toHaveBeenCalled();
  expect(page.host.textContent).toContain("更新後");
  expect(writes).toHaveLength(1);
});

it.each([409,503,"offline"] as const)("keeps only the pending edit and director when a manual read fails (%s)", async status => {
  extra = [{...savedMatch(),name:"前の試合"}];
  const page = await directing();
  page.change("mode","wins");
  page.change("teamSize","4");
  page.change("packId","preset-ja-academic");
  const minutes = () => page.host.querySelector<HTMLInputElement>("form input[type=number]")!;
  act(() => {
    minutes().valueAsNumber = 15;
    minutes().dispatchEvent(new Event("input",{bubbles:true}));
    page.field("passcodeRequired").click();
  });
  expect(page.host.textContent).toContain("987");
  const form = page.host.querySelector("form")!;
  if (status === "offline") offline = true;
  else readFailure = status;
  await page.click("最新の状態を読み直す");
  expect(page.disconnect).not.toHaveBeenCalled();
  expect(page.host.querySelector("header h2")).toBeNull();
  expect(page.host.querySelector("form")).toBe(form);
  expect([...page.host.querySelectorAll("ol > li")].map(row => row.textContent)).toEqual([form.textContent]);
  expect(page.host.textContent).not.toMatch(/試合一覧|試合を追加|試合を削除|前の試合|987/);
  expect(page.host.textContent).toContain("最新の大会情報を取得できませんでした");
  expect(["name","mode","teamSize","packId"].map(name => page.field(name)?.value))
    .toEqual(["入力中","wins","4","preset-ja-academic"]);
  expect(minutes().valueAsNumber).toBe(15);
  expect((page.field("passcodeRequired") as HTMLInputElement).checked).toBe(true);
  expect(page.host.textContent).not.toContain("保存されていません");
  expect(page.host.querySelector<HTMLButtonElement>("form button[type=submit]")?.disabled).toBe(true);
  expect(writes).toHaveLength(0);
  offline = false;
  readFailure = undefined;
  match = {...match,version:2,name:"別タブの試合"};
  if (status === 503) await act(async () => vi.advanceTimersByTimeAsync(5000));
  else await page.click("最新の状態を読み直す");
  expect(page.host.querySelector("ol")?.textContent).toContain("別タブの試合");
  expect(page.field("name").value).toBe("入力中");
  await page.click("試合の変更を保存");
  expect(writes).toEqual([{op:"editMatch",matchId:"first",version:1,input:{
    name:"入力中",config:{mode:"wins",teamSize:4,signupMinutes:15},packId:"preset-ja-academic",passcodeRequired:true,
  }}]);
  expect(page.host.textContent).toContain("試合の変更は保存されませんでした");
  expect(page.host.querySelector("ol")).toBeNull();
  expect(page.disconnect).not.toHaveBeenCalled();
});

it.each(["verify","poll"])("restores only the unsent edit after a manual read loses login confirmation (%s)", async path => {
  const page = await tab();
  page.change("name"," 準決勝 ");
  page.change("mode","cup");
  page.change("size","8");
  page.change("packId","preset-ja-academic");
  act(() => page.field("passcodeRequired").click());
  const times = () => [...page.host.querySelectorAll<HTMLInputElement>("form input[type=number]")];
  const setTimes = (reply:number, minutes:number) => act(() => {
    times().forEach((input,i) => {
      input.valueAsNumber = i ? minutes : reply;
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
  });
  setTimes(path === "verify" ? NaN : 90, path === "poll" ? NaN : 15);
  const auth = vi.spyOn(transport,"tournamentSession").mockRejectedValue(new TypeError("offline"));
  offline = path === "poll";
  await page.click("最新の状態を読み直す");
  if (offline) {
    expect(page.field("name").value).toBe(" 準決勝 ");
    await act(async () => vi.advanceTimersByTimeAsync(10000));
  }
  expect(page.host.textContent).toContain("ログインを確認できません");
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  expect(writes).toEqual([]);

  offline = false;
  const owner = {userId:"owner",sessionId:path === "verify" ? "same" : "renewed"};
  const verified = deferred<typeof owner>();
  auth.mockResolvedValueOnce(owner).mockReturnValueOnce(verified.promise).mockResolvedValue(owner);
  match = {...match,version:2,name:"別タブの試合"};
  await page.click("もう一度確認");
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  await act(async () => verified.resolve(owner));
  expect(page.host.querySelector("li h3")?.textContent).toContain("別タブの試合");
  expect(writes).toEqual([]);
  expect(["name","mode","size","packId"].map(name => page.field(name)?.value))
    .toEqual([" 準決勝 ","cup","8","preset-ja-academic"]);
  expect((page.field("passcodeRequired") as HTMLInputElement).checked).toBe(true);
  expect(times().map(input => input.value)).toEqual(path === "verify" ? ["","15"] : ["90",""]);
  setTimes(90,15);
  await page.click("試合の変更を保存");
  expect(writes).toEqual([{op:"editMatch",matchId:"first",version:1,input:{
    name:"準決勝",config:{mode:"cup",size:8,replySeconds:90,signupMinutes:15},packId:"preset-ja-academic",passcodeRequired:true,
  }}]);
  expect(page.host.textContent).toContain("試合の変更は保存されませんでした");
  await page.click("最新の状態を読み直す");
  expect(page.host.querySelector("form")).toBeNull();
});

it.each(["other","logout"])("discards the hidden match edit across %s even if the owner returns", async cause => {
  const page = await tab();
  page.change("name","入力中");
  login = undefined;
  await page.click("最新の状態を読み直す");
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  if (cause === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  else login = "other";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.host.querySelector("form")).toBeNull();
  login = "owner";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.host.querySelector("li h3")).not.toBeNull();
  expect(page.host.querySelector("form")).toBeNull();
  expect(writes).toEqual([]);
});

it.each([401,403,404,"expiry"] as const)("hides the retained form on loss of access (%s)", async cause => {
  const page = await tab();
  page.change("name","入力中");
  readFailure = 503;
  await page.click("最新の状態を読み直す");
  expect(page.field("name").value).toBe("入力中");
  if (cause === "expiry") await act(async () => vi.advanceTimersByTimeAsync(60000));
  else {
    readFailure = cause;
    await page.click("最新の状態を読み直す");
  }
  expect(page.host.querySelector("form, ol, header h2")).toBeNull();
  readFailure = undefined;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.host.querySelector("form")).toBeNull();
  expect(writes).toHaveLength(0);
});

it("hides the director when tournament deletion is uncertain", async () => {
  const page = await directing();
  failure = 503;
  await page.click("大会を削除");
  await page.click("確認して大会を削除");
  expect(page.disconnect).toHaveBeenCalledOnce();
  expect(page.host.querySelector("ol")).toBeNull();
});

function savedMatch(): TournamentMatch {
  return {...match, id:"past", status:"closed", outcome:"completed", closedAt:Date.now(), publishedAt:Date.now(), generation:1,
    result:{mode:"total",outcome:"blue",values:{blue:987,white:123}}};
}

function wallClock() {
  const start = Date.now() + 86400000;
  const wall = vi.spyOn(Date, "now").mockReturnValue(start);
  return (elapsed:number) => wall.mockReturnValue(start + elapsed);
}

it.each([59999,60000,60001])("checks expiry between render and first paint at %i ms", elapsed => {
  const setElapsed = wallClock();
  const sample = {now:0, ...startRequestClock(), deadlines:[60000]};
  const item = {expiresAt:60000};
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  tabs.push({root, host});
  function Preview() {
    const now = useNow(sample, [item]);
    return createElement("div", {ref: () => { setElapsed(elapsed); }}, now < item.expiresAt ? "987" : "");
  }
  act(() => {
    flushSync(() => root.render(createElement(Preview)));
    expect(host.textContent).toBe(elapsed < item.expiresAt ? "987" : "");
  });
});

it("checks frames without rendering before expiry and cancels on unmount", () => {
  const sample = {now:0, ...startRequestClock(), deadlines:[60000]};
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const request = vi.spyOn(window, "requestAnimationFrame");
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  let renders = 0;
  function Preview() {
    renders++;
    return String(useNow(sample, [{expiresAt:60000}]));
  }
  act(() => root.render(createElement(Preview)));
  const initial = renders;
  request.mockClear();
  act(() => { vi.advanceTimersByTime(80); });
  expect(request).toHaveBeenCalled();
  expect(renders).toBe(initial);
  act(() => root.unmount());
  host.remove();
  expect(cancel).toHaveBeenCalledWith(request.mock.results.at(-1)?.value);
});

it.each([60000,60001])("hides expired detail and list entries in the first resumed frame at %i ms", async elapsed => {
  match = savedMatch();
  const setElapsed = wallClock();
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback:FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key:number) => frames.delete(key));
  const detail = await tab(false,false);
  const list = await tab(true,false);
  offline = true;
  const paint = (time:number) => {
    setElapsed(time);
    for (const [key, callback] of [...frames]) {
      if (frames.delete(key)) callback(performance.now());
    }
  };
  await act(async () => {
    paint(59999);
    expect(detail.host.textContent).toContain("987");
    expect(list.host.textContent).toContain("期限の近い大会");
    paint(elapsed);
    expect.soft(detail.host.textContent).not.toContain("987");
    expect.soft(list.host.textContent).not.toContain("期限の近い大会");
    expect(list.host.textContent).toContain("次の大会");
    paint(120000);
    expect(list.host.textContent).not.toContain("次の大会");
    expect(frames.size).toBe(0);
  });
});

it("expires displayed scores and list rows on resume without reviving them on rollback", async () => {
  match = savedMatch();
  const setElapsed = wallClock();
  const detail = await tab(false,false);
  const list = await tab(true,false);
  offline = true;
  const resume = (elapsed:number) => {
    setElapsed(elapsed);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  resume(59999);
  expect(detail.host.textContent).toContain("987");
  expect(list.host.textContent).toContain("期限の近い大会");
  for (const elapsed of [60000,60001,0]) {
    resume(elapsed);
    expect.soft(detail.host.textContent).not.toContain("987");
    expect.soft(list.host.textContent).not.toContain("期限の近い大会");
    expect(list.host.textContent).toContain("次の大会");
  }
});

it.each(["response","verification","pageshow","rollback"])("discards a stale detail after sleeping during %s and reads again", async stage => {
  match = savedMatch();
  const setElapsed = wallClock();
  const original = fetch;
  let reads = 0;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url === "/api/tournaments/event" && ++reads > 1) return new Response(null,{status:404});
    const response = await original(url,init);
    if (reads === 1) {
      if (url === "/api/tournaments/event") {
        if (stage === "response" || stage === "rollback") setElapsed(60001);
        if (stage === "pageshow") {
          setElapsed(60000);
          window.dispatchEvent(new Event("pageshow"));
          setElapsed(0);
        }
      } else if (stage === "verification") setElapsed(60000);
      else if (stage === "rollback") setElapsed(0);
    }
    return response;
  });
  const page = await tab(false,false);
  expect(page.host.textContent).not.toContain("987");
  expect(reads).toBe(2);
});

it("keeps the director until expiry across sleep and a conflicting edit", async () => {
  extra = [savedMatch()];
  const setElapsed = wallClock();
  const page = await directing();
  expect(page.host.textContent).toContain("987");
  failure = 409;
  setElapsed(59999);
  await page.click("試合の変更を保存");
  expect(page.host.textContent).not.toContain("987");
  expect(page.disconnect).not.toHaveBeenCalled();
  offline = true;
  setElapsed(60000);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(page.disconnect).toHaveBeenCalledOnce();
});

it("counts awake time after a clock rollback even when the re-read fails", async () => {
  match = savedMatch();
  const setElapsed = wallClock();
  const page = await tab(false,false);
  setElapsed(59999);
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  expect(page.host.textContent).toContain("987");
  offline = true;
  setElapsed(0);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(page.host.textContent).not.toContain("987");
});

it("ignores a late response after unmount without retrying", async () => {
  const setElapsed = wallClock();
  const original = fetch;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    const response = await original(url,init);
    if (url === "/api/tournaments/event") {
      reads++;
      await wait;
    }
    return response;
  });
  await tab(false,false);
  expect(reads).toBe(1);
  const {root,host} = tabs.pop()!;
  act(() => root.unmount());
  host.remove();
  setElapsed(60000);
  await act(async () => { release(); });
  expect(reads).toBe(1);
});

it.each(["denied", "uncertain", "timed"] as const)("keeps only a current fixed opening entry (%s)", async mode => {
  match = {...match, passcodeRequired:true,
    config:{mode:"relay", teamSize:2, teamCount:2, signupMinutes:5, ...(mode !== "timed" && {wordsPerLeg:1})}};
  const page = await tab(false,false);
  await page.click("開室する");
  const entry = "sample-entry";
  page.change("passcode",entry);
  const perform = vi.spyOn(transport,"perform");
  if (mode === "uncertain") perform.mockRejectedValueOnce(new TypeError("lost"));
  else perform.mockResolvedValueOnce({status:"denied", reason:"throttled"});
  await page.click("確認して開室");
  expect(perform).toHaveBeenCalledOnce();
  expect(page.host.textContent).toContain(mode === "uncertain" ? "通信が途切れました" : "開室できませんでした");
  expect(page.field("passcode")?.value).toBe(mode === "timed" ? "" : entry);
  expect(writes).toHaveLength(0);
  await page.click("キャンセル");
  await page.click("開室する");
  expect(page.field("passcode").value).toBe("");
});

it.each(["opened", "other owner", "changed match"] as const)(
  "discards the fixed opening field on %s", async mode => {
    match = {...match, passcodeRequired:true,
      config:{mode:"relay", teamSize:2, teamCount:2, signupMinutes:5, wordsPerLeg:1}};
    const page = await tab(false,false);
    await page.click("開室する");
    page.change("passcode","sample-entry");
    const perform = vi.spyOn(transport,"perform");
    if (mode === "opened") {
      vi.spyOn(connection,"useRoom").mockReturnValue(undefined);
      perform.mockResolvedValueOnce({status:"opened", tournamentId:eventId, matchId:match.id,
        generation:2, controlGeneration:1});
      await page.click("確認して開室");
      expect(perform).toHaveBeenCalledOnce();
    } else {
      if (mode === "other owner") login = "other";
      else match = {...match,version:2};
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(perform).not.toHaveBeenCalled();
    }
    expect(page.field("passcode")).toBeNull();
    expect(writes).toHaveLength(0);
    expect(JSON.stringify(sessionStorage)).not.toContain("sample-entry");
    expect(JSON.stringify(localStorage)).not.toContain("sample-entry");
  });

it("hides management on an opening refusal before the next read completes", async () => {
  const page = await tab(false,false);
  await page.click("開室する");
  const perform = vi.spyOn(transport,"perform").mockResolvedValue({status:"denied",reason:"login-required"});
  const read = vi.spyOn(transport,"management").mockImplementation(() => new Promise(() => {}));
  await page.click("確認して開室");
  expect(perform.mock.calls[0][0]).toMatchObject({action:"open"});
  expect(read).toHaveBeenCalledOnce();
  expect(page.host.querySelector("header h2")).toBeNull();
  expect(page.host.querySelector("ol")).toBeNull();
});

it.each(["takeover","takeover-status","open","open-status"])(
  "drops saved wins and rejects a late poll on login-required from %s", async action => {
    const takeover = action.startsWith("takeover");
    const lookup = action.endsWith("-status");
    extra = [{...savedMatch(), config:{mode:"wins",teamSize:2,signupMinutes:60},
      result:{mode:"wins",outcome:"blue",values:{blue:2,white:0}}}];
    if (takeover) active = {...match,id:"live",status:"open",generation:2,controlGeneration:1,phase:"lobby",openedAt:Date.now()};
    const page = await tab(false,false);
    expect(page.host.textContent).toContain("青の勝ち");
    if (!takeover) await page.click("開室する");
    const original = fetch;
    const actions: string[] = [];
    vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
      if (url !== "/api/tournaments/live") return original(url,init);
      actions.push(JSON.parse(String(init.body)).action);
      if (lookup && actions.length === 1) throw new TypeError("lost reply");
      return Response.json({status:"denied",reason:"login-required"});
    });
    const old = await transport.management(new AbortController().signal,"event");
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const read = vi.spyOn(transport,"management").mockImplementationOnce(async () => {
      await wait;
      return old;
    }).mockImplementation(() => new Promise(() => {}));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(read).toHaveBeenCalledOnce();
    const check = vi.spyOn(transport,"tournamentSession").mockImplementation(() => new Promise(() => {}));
    await page.click(takeover ? "進行を引き取る" : "確認して開室");
    if (lookup) await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(actions).toEqual(lookup ? [action.split("-")[0],action] : [action]);
    expect(page.host.querySelector("ol")).toBeNull();
    expect(read.mock.calls[0][0].aborted).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledOnce();
    await act(async () => { release(); });
    expect(page.host.querySelector("ol")).toBeNull();
    expect(check).toHaveBeenCalledOnce();
  });

it.each(["conflict","replaced","closed"])("keeps another director and an outstanding lookup after %s", async reason => {
  const director = await directing();
  const waiting = await tab(false,false);
  // Another tab still shows the preceding match when the new one is live.
  const current = active!;
  active = {...current,id:"previous"};
  const other = await tab(false,false);
  active = current;
  const original = fetch;
  const commands: {action:string;operationId:string;matchId:string}[] = [];
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url !== "/api/tournaments/live") return original(url,init);
    commands.push(JSON.parse(String(init.body)));
    if (commands.length === 1) throw new TypeError("lost reply");
    return Response.json(reason === "closed" ? {status:"closed"} : {status:"denied",reason});
  });
  await waiting.click("進行を引き取る");
  await other.click("進行を引き取る");
  expect(waiting.host.textContent).toContain("操作の結果を確認中です");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(commands.map(c => c.action)).toEqual(["takeover","takeover","takeover-status"]);
  expect(commands.map(c => c.matchId)).toEqual(["live","previous","live"]);
  expect(commands[2].operationId).toBe(commands[0].operationId);
  expect(commands[1].operationId).not.toBe(commands[0].operationId);
  expect(director.disconnect).not.toHaveBeenCalled();
  expect(director.host.textContent).toContain("運営者の確認　済み");
});

it.each(["seat-first","close-first","handoff"])("closes the player during an application (%s)", async order => {
  sessionStorage.clear();
  const scope = {...scopeExample,generation:1};
  const page = await directing(scope);
  const expiresAt = Date.now()+60000;
  vi.stubGlobal("confirm", () => true);
  const perform = vi.spyOn(transport,"perform").mockResolvedValueOnce({status:"admitted",...scope,receipt:crypto.randomUUID()});
  vi.spyOn(transport,"live").mockResolvedValue({status:"info",info:{...scope,tournament:tournamentExample,
    match:active!,noticeVersion:TOURNAMENT_NOTICE_VERSION,startBy:expiresAt,viewUntil:expiresAt,eraseBy:expiresAt}});
  await page.click("自分も打つ");
  let seat!: () => void;
  let close!: () => void;
  perform.mockImplementationOnce(() => new Promise(resolve => {
    seat = () => resolve({status:"seated",...scope,seatNumber:1,seatVersion:1,loginRequired:true,expiresAt});
  })).mockImplementationOnce(() => new Promise(resolve => { close = () => resolve({status:"closed"}); }));
  act(() => page.host.querySelector<HTMLInputElement>("form input[type=checkbox]")!.click());
  page.change("name","選手");
  page.change("team","blue");
  await page.click("参加を申し込む");
  expect(seat).toBeDefined();
  if (order === "handoff") {
    active = {...active!,controlGeneration:3};
    await page.click("最新の状態を読み直す");
    expect(page.host.textContent).toContain("申し込んだ選手席を確認");
    await page.click("進行を引き取る");
  } else await page.click("中止して閉室");
  vi.spyOn(transport,"management").mockImplementation(() => new Promise(() => {}));
  if (order === "seat-first") {
    await act(async () => seat());
    expect(page.host.textContent).toContain("選手席の接続");
  }
  await act(async () => close());
  expect(page.host.textContent).not.toContain("申し込んだ選手席を確認");
  if (order !== "seat-first") await act(async () => seat());
  expect(page.host.textContent).not.toContain("選手席の接続");
  expect(page.host.textContent).not.toContain("この画面で進行中");
});

it.each(["management","socket","delayed","logout","switch","new-login","deleted"])("checks the pending seat after director access changes (%s)", async path => {
  sessionStorage.clear();
  const scope = {...scopeExample,generation:1};
  const page = await directing(scope);
  const expiresAt = Date.now()+60000;
  vi.spyOn(transport,"perform").mockResolvedValueOnce({status:"admitted",...scope,receipt:crypto.randomUUID()});
  vi.spyOn(transport,"live").mockResolvedValue({status:"info",info:{...scope,tournament:tournamentExample,
    match:active!,noticeVersion:TOURNAMENT_NOTICE_VERSION,startBy:expiresAt,viewUntil:expiresAt,eraseBy:expiresAt}});
  await page.click("自分も打つ");
  const original = fetch;
  const commands: {action:string;operationId:string}[] = [];
  let resume: (() => void) | undefined;
  let answer!: () => void;
  let deny!: () => void;
  let signal!: AbortSignal;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url === "/api/tournaments/"+scope.tournamentId && path === "delayed") {
      return new Promise<Response>(resolve => { deny = () => resolve(new Response(null,{status:403})); });
    }
    if (url !== "/api/tournaments/live") return original(url,init);
    const command = JSON.parse(String(init.body));
    commands.push(command);
    const seated = {status:"seated",...scope,seatNumber:1,seatVersion:1,loginRequired:true,expiresAt};
    // A renewed login can start a separate return. Keep the original
    // lookup's signal and late reply independent of that new request.
    if (command.action === "return" && path === "new-login" && !resume) {
      return new Promise<Response>(resolve => { resume = () => resolve(Response.json(seated)); });
    }
    return new Promise<Response>((resolve,reject) => {
      const current = init.signal!;
      signal = current;
      current.addEventListener("abort", () => reject(current.reason));
      answer = () => resolve(Response.json(seated));
    });
  });
  act(() => page.host.querySelector<HTMLInputElement>("form input[type=checkbox]")!.click());
  page.change("name","選手");
  page.change("team","blue");
  await page.click("参加を申し込む");
  expect(commands.map(c => c.action)).toEqual(["apply"]);
  readFailure = path === "deleted" ? 404 : 403;
  if (path === "management" || path === "deleted") await page.click("最新の状態を読み直す");
  else await act(async () => vi.mocked(connection.useRoom).mock.calls.at(-1)![1]("signed-out"));
  expect(page.host.textContent).not.toContain("運営者の確認");
  expect(page.host.querySelector("ol")).toBeNull();
  if (path === "logout") await act(async () => { window.dispatchEvent(new Event("dakenbu-logout")); });
  if (path === "switch" || path === "new-login") {
    if (path === "switch") login = "other";
    else vi.spyOn(transport,"tournamentSession").mockResolvedValue({userId:"owner",sessionId:"new"});
    await act(async () => { window.dispatchEvent(new Event("focus")); });
  }
  const cancelled = ["deleted","logout","switch","new-login"].includes(path);
  expect(signal.aborted).toBe(cancelled);
  await act(async () => answer());
  expect(page.host.textContent?.includes("選手席の接続")).toBe(!cancelled);
  if (path === "delayed") {
    await act(async () => deny());
    expect(page.host.textContent).toContain("選手席の接続");
    expect(page.host.textContent).toContain("承認が必要");
  }
  expect(commands.map(c => c.action)).toEqual(path === "deleted" ? ["apply"] :
    path === "new-login" ? ["apply","apply-status","return"] : ["apply","apply-status"]);
  if (path !== "deleted") expect(commands[1]).toMatchObject({...scope,operationId:commands[0].operationId});
  if (path === "new-login") {
    expect(resume).toBeDefined();
    await act(async () => resume!());
    expect(page.host.textContent).toContain("選手席の接続");
  }
});

it.each(["before","after"])("keeps the opened room when its reply arrives %s draft expiry and the GET is lost", async timing => {
  sessionStorage.clear();
  const scope = {...scopeExample,generation:2};
  eventId = scope.tournamentId;
  match = {...match,id:scope.matchId,config:{mode:"total",teamSize:2,signupMinutes:60},passcodeRequired:false};
  const page = await tab(false,false);
  await page.click("開室する");
  const clock = new RoomClock();
  vi.spyOn(clock,"ready","get").mockReturnValue(true);
  const expiresAt = Date.now()+3600000;
  const info = {...scope,tournament:tournamentExample,match,noticeVersion:TOURNAMENT_NOTICE_VERSION,startBy:expiresAt,
    viewUntil:expiresAt,eraseBy:expiresAt,closesAt:expiresAt};
  const roster = Array.from({length:4},(_,i) => ({seatNumber:i+1,name:"選手名"+i,
    team:i<2 ? "blue" as const : "white" as const,connected:true,confirmed:false,self:i===0,organizer:i===0}));
  const view: TournamentView = {...info,role:"player",phase:"lobby",revision:2,roster,hostConfirmed:false,canStart:false};
  let director: TournamentView | undefined = {...view,role:"director",roster:[]};
  const disconnect = vi.fn();
  vi.spyOn(connection,"useRoom").mockImplementation(access => {
    const directing = access.role === "director";
    useEffect(() => () => { if (directing) disconnect(); }, []);
    return directing && !director ? undefined : {clock,reconnecting:false,view:directing ? director! : view};
  });
  let opened!: () => void;
  const perform = vi.spyOn(transport,"perform").mockImplementationOnce(() => new Promise(resolve => {
    opened = () => resolve({...scope,status:"opened",controlGeneration:1});
  })).mockResolvedValueOnce({...scope,status:"admitted",receipt:crypto.randomUUID()})
    .mockResolvedValueOnce({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt});
  vi.spyOn(transport,"live").mockResolvedValue({status:"info",info});
  await page.click("確認して開室");
  expect(perform.mock.calls[0][0]).toMatchObject({action:"open",generation:1});
  // Opening commits and extends the deadline before either reply reaches this tab.
  const openedAt = Date.now();
  const extended = { ...tournamentExample,id:eventId,name:"延長後の大会",status:"active" as const,
    openedAt,createdAt:openedAt,endedAt:null,expiresAt,generation:2,version:2,listVersion:1,
    matchCount:1,currentMatch:match.id,matches:[{...match,status:"open" as const,generation:2,controlGeneration:1,openedAt}]};
  const read = vi.spyOn(transport,"management").mockRejectedValue(new TypeError("lost"));
  // Leave the first GET pending until expiry or the open response forces a fresh read.
  read.mockImplementationOnce(() => new Promise(() => {}));
  const expire = () => act(async () => vi.advanceTimersByTimeAsync(60000));
  if (timing === "after") await expire();
  await act(async () => opened());
  await page.click("自分も打つ");
  act(() => page.host.querySelector<HTMLInputElement>("form input[type=checkbox]")!.click());
  page.change("name","選手名0");
  page.change("team","blue");
  director = {...view,role:"director"};
  await page.click("参加を申し込む");
  if (timing === "before") await expire();
  expect(read.mock.calls[0][0].aborted).toBe(true);
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(page.host.querySelector("header h2")).toBeNull();
  const prepare = () => [...page.host.querySelectorAll("button")].find(b => b.textContent === "名簿を確認して準備OK");
  const checkSeat = () => {
    expect(page.host.textContent?.match(/選手名1/g)).toHaveLength(1);
    expect(page.host.textContent?.match(/開始期限/g)).toHaveLength(1);
    expect(prepare()?.disabled).toBe(false);
  };
  checkSeat();
  expect(disconnect).not.toHaveBeenCalled();
  director = undefined;
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("進行画面の接続を確認中です。");
  expect(page.host.textContent?.match(/開始期限/g)).toHaveLength(1);
  expect([...page.host.querySelectorAll("h3")].some(h => h.textContent === "出場名簿")).toBe(false);
  expect(page.host.textContent).not.toContain("選手名1");
  expect(page.host.textContent).toContain("最新の出場名簿を確認しています");
  expect(prepare()?.disabled).toBe(true);
  director = {...view,role:"director",revision:1};
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("最新の出場名簿を確認しています");
  expect(prepare()?.disabled).toBe(true);
  director = {...view,role:"director"};
  await page.click("最新の状態を読み直す");
  checkSeat();
  director = undefined;
  view.phase = "saving";
  await act(async () => tabs.at(-1)!.root.render(createElement(TournamentOrganizerPage, {user:null, tournamentId:eventId})));
  expect(page.host.textContent).toContain("保存待ち　結果の発表までお待ちください。");
  expect(page.host.textContent).not.toContain("青の勝ち");
  director = {...view,role:"director"};
  read.mockResolvedValue({now:Date.now(),tournament:extended});
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("延長後の大会");
  expect(page.host.textContent?.match(/保存待ち　結果の発表までお待ちください。/g)).toHaveLength(1);
  expect(page.host.textContent).toContain("この画面で進行中");
  expect(disconnect).not.toHaveBeenCalled();
  sessionStorage.clear();
});

it("edits and opens a fixed relay with its original duration, team count and pack", async () => {
  match.config = { mode: "relay", teamSize: 10, teamCount: 2, signupMinutes: 60, wordsPerLeg: 20 };
  match.packId = "preset-ja-it-ai";
  const page = await tab(false, false);
  expect(page.host.textContent).toContain("固定題数リレー");
  expect(page.host.textContent).toContain("1人20題・チーム計200題・最長50分27秒");
  expect(page.host.textContent).toContain("開室から9分29秒");
  expect(page.host.textContent).not.toContain("60秒");
  await page.click("開室する");
  expect(page.host.textContent).toContain("情報科学・AI");
  await page.click("キャンセル");
  await page.click("編集");
  expect(page.field("wordsPerLeg").value).toBe("20");
  expect(page.field("signupMinutes").value).toBe("60");
  expect(page.field("teamSize").value).toBe("10");
  page.change("teamCount", "10");
  page.change("wordsPerLeg", "1");
  expect(page.field("teamSize").value).toBe("2");
  await page.click("試合の変更を保存");
  expect(writes).toMatchObject([{ op: "editMatch", input: { packId: "preset-ja-it-ai",
    config: { mode: "relay", teamCount: 10, teamSize: 2, wordsPerLeg: 1, signupMinutes: 60 } } }]);
});

it.each([true, false])("defaults to timed relay and retains explicit settings (changed %s)", async changed => {
  const page = await tab(false, false);
  await page.click("試合を追加");
  page.change("name", "リレー");
  page.change("mode", "relay");
  const format = (value: string) => page.host.querySelector<HTMLInputElement>(`[name=relayFormat][value=${value}]`)!;
  expect(format("timed").checked).toBe(true);
  if (changed) {
    page.change("teamSize", "4");
    page.change("signupMinutes", "29");
    page.change("packId", "preset-ja-academic");
  }
  await act(async () => format("fixed").click());
  expect(page.field("teamSize").value).toBe(changed ? "4" : "3");
  expect(page.field("signupMinutes").value).toBe(changed ? "29" : "15");
  expect(page.field("wordsPerLeg").value).toBe("10");
  page.change("wordsPerLeg", "7");
  await act(async () => format("timed").click());
  expect(page.field("wordsPerLeg")).toBeNull();
  if (changed) {
    await act(async () => format("fixed").click());
    expect(page.field("wordsPerLeg").value).toBe("7");
    failure = 400;
    await page.click("試合を保存");
    expect(page.host.textContent).toContain("入力内容を確認してください");
    expect(page.field("wordsPerLeg").value).toBe("7");
    expect(writes).toMatchObject([{ op: "add", input: {packId: "preset-ja-academic",
      config: { mode: "relay", teamCount: 2, teamSize: 4, wordsPerLeg: 7, signupMinutes: 29 }} }]);
  } else {
    await page.click("試合を保存");
    expect(writes).toHaveLength(1);
    expect(extra[0].config).toEqual({ mode: "relay", teamCount: 2, teamSize: 2, signupMinutes: 10 });
  }
});

it("checks the list after losing a fixed relay edit reply without writing twice", async () => {
  match.config = { mode: "relay", teamSize: 3, signupMinutes: 30, wordsPerLeg: 1 };
  const page = await tab();
  page.change("wordsPerLeg", "18");
  failure = "lost";
  await page.click("試合の変更を保存");
  expect(page.host.textContent).toContain("保存結果を確認できません");
  failure = undefined;
  await page.click("最新の状態を読み直す");
  expect(page.host.textContent).toContain("1人18題");
  expect(writes).toHaveLength(1);
});
