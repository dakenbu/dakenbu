// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { tournamentDeadlines, type TournamentDetail, type TournamentMatch } from "../../shared/tournament";
import { matchExample, resultExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import { availableActions, movePending, rematch } from "./management";
import { Reception } from "./admission";
import { ranking } from "./Results";
import { pruneSeats, SeatAccess } from "./seat-access";
import { perform, refusal, statusCommand } from "./transport";

const account = {userId:"one", sessionId:"session"};
const later = {...account, sessionId:"fresh"};
const expiresAt = Date.now() + 60000;
const response = (loginRequired=true, seatVersion=1) => ({
  ...scopeExample, status:"seated" as const, seatNumber:2, seatVersion, loginRequired, expiresAt,
});
function issue(required=true) {
  const access=SeatAccess.issue(scopeExample, required, expiresAt, crypto.randomUUID());
  expect(access.seated(response(required),account)).toBe(true);
  return access;
}
afterEach(()=>{
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([true,false])("a duplicate tab gets a recovery proof without the active input or login (required=%s)",required=>{
  const original=issue(required).prepareInput()!;
  const copy=SeatAccess.restore()!;
  const command=copy.beginReturn(later)!;
  expect(command.action).toBe("return");
  expect(command.screenProof).not.toBe(original.screenProof);
  expect(command.inputProof).toBeUndefined();
  expect(copy.beginReturn(later)).toEqual({...command,action:"return-status"});
  expect(copy.seated(response(required,2),later)).toBe(true);
  expect(copy.seat?.inputProof).toBeUndefined();
  expect(copy.seat?.returnProof).toBe(command.nextReturnProof);
  const record=JSON.parse(sessionStorage.getItem("dakenbu_tournament_seat")!);
  expect(record).toEqual({...scopeExample,expiresAt,loginRequired:required,returnProof:command.nextReturnProof});
  copy.forget();
  expect(sessionStorage.length).toBe(0);
});

it("keeps the same input proof when preparation is repeated before the roster refreshes",()=>{
  const access=issue();
  const first=access.prepareInput()?.inputProof;
  expect(first).toBeTruthy();
  expect(access.prepareInput()?.inputProof).toBe(first);
});

it("resumes a signed-out player's original screen only for the same account",()=>{
  const access=issue();
  const original=access.prepareInput()!;
  access.signedOut();
  expect(access.seat).toBeUndefined();
  expect(access.beginReturn(later)).toMatchObject({screenProof:original.screenProof,inputProof:original.inputProof});
  expect(access.seated(response(true,2),later)).toBe(true);
  expect(access.seat?.inputProof).toBe(original.inputProof);
  access.signedOut();
  expect(access.beginReturn({...account,userId:"other"})).toBeUndefined();
  expect(access.beginReturn(later)).toBeUndefined();
  expect(sessionStorage.length).toBe(0);
});

it("does not bind ordinary guests to a browser login, and prunes expired organizer seats too",()=>{
  const guest=issue(false);
  const input=guest.prepareInput()!;
  guest.signedOut();
  expect(guest.seat).toBe(input);
  SeatAccess.issue(scopeExample,true,expiresAt,crypto.randomUUID(),true);
  sessionStorage.setItem("another","ok");
  pruneSeats(expiresAt);
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem("another")).toBe("ok");
});

it("prefers a staged proof on reload and falls back only after an explicit rejection",()=>{
  const first=issue();
  first.signedOut();
  const staged=first.beginReturn(later)!;
  const copy=SeatAccess.restore()!;
  expect(copy.beginReturn(later)?.returnProof).toBe(staged.nextReturnProof);
  expect(copy.rejected("invalid")).toBe("previous");
  expect(copy.beginReturn(later)?.returnProof).toBe(staged.returnProof);
  expect(copy.rejected("replaced")).toBe("lost");
  expect(copy.beginReturn(later)).toBeUndefined();
});

it("ignores an admission response after this invitation has been replaced",async()=>{
  let respond!: (data:Response)=>void;
  vi.stubGlobal("fetch",()=>new Promise<Response>(resolve=>{respond=resolve;}));
  const show=vi.fn();
  const page=new Reception(show);
  const result=page.enter("invite");
  page.dispose();
  respond(Response.json({...scopeExample,status:"admitted",receipt:"late"}));
  await result;
  expect(show).not.toHaveBeenCalled();
  expect(page.proof()).toBeUndefined();
});

it("preserves on logout only a guest receipt confirmed by its own server notice",async()=>{
  const show=vi.fn();
  const admitted={...scopeExample,status:"admitted",receipt:"current"};
  const post=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(admitted))
    .mockResolvedValueOnce(Response.json(admitted))
    .mockResolvedValueOnce(Response.json({status:"login",exchange:"waiting"}));
  vi.stubGlobal("fetch",post);
  const guest=new Reception(show);
  await guest.enter("invite");
  guest.confirmGuest("current");
  guest.logout();
  expect(guest.proof()?.receipt).toBe("current");
  guest.dispose();
  expect(guest.proof()).toBeUndefined();

  const accountBound=new Reception(show);
  await accountBound.enter("invite");
  accountBound.confirmGuest("unrelated");
  accountBound.logout();
  expect(accountBound.proof()).toBeUndefined();
  expect(show).toHaveBeenLastCalledWith("invalid");

  const waiting=new Reception(show);
  await waiting.enter("invite");
  waiting.logout();
  await waiting.confirm();
  expect(post).toHaveBeenCalledTimes(3);
  expect(show).toHaveBeenLastCalledWith("invalid");
});

it.each(["missing","throttled"])("keeps checking a %s exchange in the original tab without a second exchange",async failure=>{
  vi.useFakeTimers();
  const show=vi.fn();
  const page=new Reception(show);
  const post=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({status:"login",exchange:"issued"}))
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(failure==="missing"?new Response("{"):new Response("later",{status:429}))
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(new Response("later",{status:429}))
    .mockResolvedValueOnce(Response.json({...scopeExample,status:"admitted",receipt:"ready"}))
    .mockResolvedValueOnce(Response.json(account));
  vi.stubGlobal("fetch",post);
  await page.enter("invitation");
  await page.confirm();
  expect(show).toHaveBeenLastCalledWith("unknown");
  const checking=page.confirm();
  await vi.runAllTimersAsync();
  await checking;
  expect(show).toHaveBeenLastCalledWith("admitted");
  const sent=post.mock.calls.flatMap(([,options])=>options?.body ? [JSON.parse(options.body as string)] : []);
  expect(sent.map(cmd=>cmd.action)).toEqual(["invite","exchange","exchange-status","exchange-status"]);
  expect(sent[2]).toEqual({...sent[1],action:"exchange-status"});
  expect(sent[3]).toEqual(sent[2]);
  page.dispose();
});

it.each(["consumed","expired"])("checks a replayed application after %s without a second form submission",async reason=>{
  const calls=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({status:"denied",reason},{status:409}))
    .mockResolvedValueOnce(Response.json(response()));
  vi.stubGlobal("fetch",calls);
  const proof={...scopeExample,receipt:"receipt",returnProof:"return",screenProof:"screen",operationId:"operation"};
  const result=await perform({...proof,action:"apply",name:"葵",affiliation:"未保存",team:"blue",accepted:true,
    noticeVersion:1,passcode:"仮の値"},new AbortController().signal,vi.fn());
  expect(result).toMatchObject({status:"seated"});
  expect(calls).toHaveBeenCalledTimes(2);
  expect(JSON.parse(calls.mock.calls[1][1]!.body as string)).toEqual({...proof,action:"apply-status"});
});

it("stops after an expired application and one definitive refusal of the status check",async()=>{
  const expired={status:"denied",reason:"expired"};
  const calls=vi.fn<typeof fetch>().mockImplementation(async()=>Response.json(expired,{status:409}));
  vi.stubGlobal("fetch",calls);
  const proof={...scopeExample,receipt:"receipt",returnProof:"return",screenProof:"screen",operationId:"operation"};
  const check=vi.fn();
  const result=await perform({...proof,action:"apply",name:"葵",team:"blue",accepted:true,
    noticeVersion:1},new AbortController().signal,check);
  expect(result).toEqual(expired);
  expect(check).toHaveBeenCalledTimes(1);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(JSON.parse(calls.mock.calls[1][1]!.body as string)).toEqual({...proof,action:"apply-status"});
});

it("binds a status check to the exact opening, close or publication decision",()=>{
  const command={...scopeExample,operationId:"operation",controlProof:"control"};
  expect(statusCommand({...command,action:"open",confirmed:true,passcode:"private",matchVersion:8,tournamentVersion:5}))
    .toEqual({...command,action:"open-status"});
  const director={...command,role:"director" as const,controlGeneration:7};
  const query={...director,action:"operation-status"};
  expect(statusCommand({...director,action:"start",revision:3})).toEqual({...query,operation:"start"});
  for(const phase of ["lobby","playing","published"] as const){
    expect(statusCommand({...director,action:"close",phase})).toEqual({...query,operation:"close",phase});
  }
  for(const action of ["retry","abort"] as const){
    expect(statusCommand({...director,action,choice:9,confirmed:true})).toEqual({...query,operation:action,choice:9});
  }
});

it("treats a rate-limited first response as unknown for every operation with a status query",async()=>{
  vi.useFakeTimers();
  const op={...scopeExample,operationId:"operation"};
  const control={...op,controlProof:"proof"};
  const handoff={...control,controlGeneration:2};
  const director={...handoff,role:"director" as const};
  const commands=[
    {...op,action:"apply",receipt:"receipt",returnProof:"return",screenProof:"screen",
      name:"葵",team:"blue",accepted:true,noticeVersion:1,passcode:"test"},
    {...control,action:"open",matchVersion:1,tournamentVersion:1,confirmed:true,passcode:"test"},
    {...handoff,action:"takeover"},
    {...director,action:"start",revision:1},
    {...director,action:"retry",choice:1,confirmed:true},
    {...director,action:"abort",choice:1,confirmed:true},
    {...director,action:"close",phase:"playing"},
  ] as const;
  for(const command of commands){
    const calls=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("later",{status:429}))
      .mockResolvedValueOnce(Response.json({status:"closed"}));
    vi.stubGlobal("fetch",calls);
    const operation=perform(command,new AbortController().signal,vi.fn());
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await operation).toEqual({status:"closed"});
    const query=statusCommand(command);
    expect(query).toBeDefined();
    expect(query).not.toHaveProperty("passcode");
    expect(calls.mock.calls.map(([,options])=>JSON.parse(options!.body as string))).toEqual([command,query]);
  }
});

it("reports the original limit only if the status query rules out success, never over an identity change",async()=>{
  vi.useFakeTimers();
  const op={...scopeExample,operationId:"operation"};
  const open={...op,action:"open",controlProof:"proof",matchVersion:1,tournamentVersion:1,confirmed:true} as const;
  const apply={...op,action:"apply",receipt:"receipt",returnProof:"return",screenProof:"screen",
    name:"葵",team:"blue",accepted:true,noticeVersion:1} as const;
  for(const [command,denial,expected] of [
    [open,"changed","throttled"],[apply,"expired","throttled"],[apply,"wrong-user","wrong-user"],
    [open,"login-required","login-required"],
  ] as const){
    const calls=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("later",{status:429}))
      .mockResolvedValueOnce(Response.json({status:"denied",reason:denial},{status:403}));
    vi.stubGlobal("fetch",calls);
    const result=perform(command,new AbortController().signal,vi.fn());
    await vi.runAllTimersAsync();
    const reply=await result;
    expect(reply).toEqual({status:"denied",reason:expected});
    if(command.action==="open" && expected==="throttled") expect(refusal(reply,command.action)).toContain("開室数");
    expect(calls).toHaveBeenCalledTimes(2);
  }
});

it("remembers a limit while resolving an opening, but a confirmed opening or logout takes precedence",async()=>{
  vi.useFakeTimers();
  const input={...scopeExample,action:"open",operationId:"operation",controlProof:"proof",matchVersion:1,
    tournamentVersion:1,confirmed:true} as const;
  const limited={status:"denied",reason:"throttled"};
  const signedOut={status:"denied",reason:"login-required"};
  const opened={...scopeExample,status:"opened",controlGeneration:1};
  for (const [last,expected] of [[{status:"denied",reason:"changed"},limited],[opened,opened],[signedOut,signedOut]]) {
    const calls=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({status:"pending",retryMs:250}))
      .mockResolvedValueOnce(new Response("later",{status:429}))
      .mockResolvedValueOnce(Response.json(last));
    vi.stubGlobal("fetch",calls);
    const answer=perform(input,new AbortController().signal,vi.fn());
    await vi.runAllTimersAsync();
    const reply=await answer;
    expect(reply).toEqual(expected);
    if(expected===limited) expect(refusal(reply,"open")).toContain("開室または確認の途中");
    const status=statusCommand(input);
    expect(calls.mock.calls.map(([,options])=>JSON.parse(options!.body as string))).toEqual([input,status,status]);
  }
});

it("keeps checking after HTTP 429 and a throttled query without replaying the original command",async()=>{
  vi.useFakeTimers();
  const control={...scopeExample,operationId:"operation",controlProof:"control",controlGeneration:2,role:"director" as const};
  const input={...control,action:"close" as const,phase:"published" as const};
  const calls=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({status:"pending",retryMs:250}))
    .mockResolvedValueOnce(new Response("later",{status:429}))
    .mockResolvedValueOnce(Response.json({status:"denied",reason:"throttled"},{status:409}))
    .mockResolvedValueOnce(Response.json({status:"closed"}));
  vi.stubGlobal("fetch",calls);
  const check=vi.fn();
  const result=perform(input,new AbortController().signal,check);
  await vi.runAllTimersAsync();
  expect(await result).toEqual({status:"closed"});
  expect(check).toHaveBeenCalledTimes(3);
  const sent=calls.mock.calls.map(([,options])=>JSON.parse(options!.body as string));
  const status=statusCommand(input);
  expect(sent).toEqual([input,status,status,status]);
});

it("checks an initially throttled return without losing either recovery proof",async()=>{
  vi.useFakeTimers();
  const access=issue();
  access.signedOut();
  const input=access.beginReturn(later)!;
  const post=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({status:"denied",reason:"throttled"},{status:429}))
    .mockResolvedValueOnce(Response.json(response(true,2)));
  vi.stubGlobal("fetch",post);
  const result=perform(input,new AbortController().signal,vi.fn());
  await vi.runAllTimersAsync();
  const reply=await result;
  if(reply.status!=="seated") throw new Error("return status");
  expect(post.mock.calls.map(([,options])=>JSON.parse(options!.body as string)))
    .toEqual([input,{...input,action:"return-status"}]);
  expect(access.seated(reply,later)).toBe(true);
  expect(access.seat?.returnProof).toBe(input.nextReturnProof);
});

it("starts a new return only after the previous operation has been fenced by its status check",async()=>{
  const access=issue();
  access.signedOut();
  const first=access.beginReturn(later)!;
  const status=access.beginReturn(later)!;
  expect(status).toEqual({...first,action:"return-status"});
  const post=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({status:"denied",reason:"uncommitted"},{status:409}));
  vi.stubGlobal("fetch",post);
  const result=await perform(status,new AbortController().signal,vi.fn());
  expect(result.status).toBe("denied");
  if(result.status!=="denied") throw new Error("return status");
  expect(access.rejected(result.reason)).toBe("retry");
  const retry=access.beginReturn(later)!;
  expect(retry.action).toBe("return");
  expect(retry.returnProof).toBe(first.returnProof);
  expect(retry.screenProof).toBe(first.screenProof);
  expect(retry.operationId).not.toBe(first.operationId);
  expect(retry.nextReturnProof).not.toBe(first.nextReturnProof);
  expect(post).toHaveBeenCalledTimes(1);
  expect(access.seated(response(true,2),later)).toBe(true);
  expect(access.seat?.returnProof).toBe(retry.nextReturnProof);
});

const first = 1_900_000_000_000;
const deadlines=tournamentDeadlines(first,first);
const match:TournamentMatch = {
  ...matchExample,id:"closed",version:1,generation:1,status:"closed",openedAt:first,startDeadline:first+60000,
  controlGeneration:null,closedAt:first+65000,outcome:"completed",result:resultExample,reason:null,publishedAt:first+64000,phase:null,
};
const scheduled:TournamentMatch = {...match,id:"next",status:"pending",outcome:null,result:null,generation:null,
  publishedAt:null,closedAt:null,openedAt:null,startDeadline:null};
function detail(target:TournamentMatch):TournamentDetail {
  return {...tournamentExample,id:"event",generation:1,listVersion:1,version:1,status:"active",createdAt:first,
    openedAt:first,endedAt:null,expiresAt:deadlines.expiresAt,matchCount:3,currentMatch:null,
    matches:[scheduled,target,{...scheduled,id:"last"}]};
}

it("keeps the opening cutoff inclusive, blocks uncertain outcomes, and never reopens an ended tournament",()=>{
  expect(availableActions(detail(match),deadlines.lastOpenAt!)).toMatchObject({open:true,finish:true});
  expect(availableActions(detail(match),deadlines.lastOpenAt!+1)).toMatchObject({open:false,finish:true});
  expect(availableActions(detail(match),deadlines.endsAt!)).toMatchObject({open:false,finish:false,ended:true});
  for(const state of ["opening","open","closed"] as const) {
    const t=detail({...match,status:state,outcome:null});
    expect(availableActions(t,first+90000)).toMatchObject({open:false,finish:false});
  }
  expect(availableActions({...detail(match),status:"ended"},first+90000)).toMatchObject({open:false,finish:false});
});

it("moves only pending matches and duplicates only settings, with a valid maximum length rematch name",()=>{
  expect(movePending(detail(match),"next",1)).toEqual(["last","closed","next"]);
  const copy=rematch({...match,passcodeRequired:true,name:"🎌".repeat(40)});
  expect(copy).toEqual({...matchExample,name:"🎌".repeat(37)+"（再試合）",passcodeRequired:true});
});

it("handles ties and zero separately from empty and missing submissions",()=>{
  const member={team:"white" as const,name:"選手"};
  expect(ranking([
    {...member,number:1,status:"accepted",score:0},
    {...member,number:2,status:"missing"},
    {...member,number:4,status:"accepted",score:30},
    {...member,number:3,status:"accepted",score:30},
    {...member,number:5,status:"empty"},
  ]).map(({player,rank})=>[player.number,rank]))
    .toEqual([[3,1],[4,1],[1,3],[2,undefined],[5,undefined]]);
});

it.each([true,false])("does not drop the last confirmed seat while looking up an uncertain rotation (login=%s)",required=>{
  const original=issue(required);
  const active=original.prepareInput()!;
  const first=SeatAccess.restore()!.beginReturn(later)!;
  const cached=()=>sessionStorage.getItem("dakenbu_tournament_seat");
  const staged=cached();
  for(let i=0;i<3;i++){
    const copy=SeatAccess.restore()!;
    const checking=copy.beginReturn(later)!;
    expect(cached() === staged).toBe(true);
    expect(checking.action).toBe("return-status");
    expect(checking.returnProof).toBe(first.nextReturnProof);
    expect(checking.inputProof).toBeUndefined();
    expect(copy.beginReturn(later)).toEqual(checking);
  }
  const restored=SeatAccess.restore()!;
  restored.beginReturn(later);
  expect(restored.rejected("invalid")).toBe("previous");
  const next=restored.beginReturn(later)!;
  expect(next.action).toBe("return");
  expect(next.returnProof).toBe(active.returnProof);
  expect(next.inputProof).toBeUndefined();
  expect(restored.seated(response(required,2),later)).toBe(true);
  expect(restored.seat?.returnProof).toBe(next.nextReturnProof);
});

it("rotates only the confirmed candidate and preserves both proofs across login loss during its check",()=>{
  const original=issue();
  original.prepareInput();
  const first=SeatAccess.restore()!.beginReturn(later)!;
  const restored=SeatAccess.restore()!;
  const pending=restored.beginReturn(later)!;
  expect(pending.action).toBe("return-status");
  restored.signedOut();
  const next=restored.beginReturn(account)!;
  expect(next.action).toBe("return-status");
  expect(next.returnProof).toBe(first.nextReturnProof);
  expect(restored.rejected("uncommitted")).toBe("retry");
  const proven=restored.beginReturn(account)!;
  expect(proven.action).toBe("return");
  expect(proven.returnProof).toBe(first.nextReturnProof);
  expect(proven.inputProof).toBeUndefined();
  expect(proven.operationId).not.toBe(next.operationId);
  expect(restored.seated(response(true,3),account)).toBe(true);
  expect(restored.seat?.returnProof).toBe(proven.nextReturnProof);
});

it("uses a new in-memory input proof for the next round, retaining it across repeated preparation",()=>{
  const access=issue();
  const original=access.prepareInput(5)!.inputProof;
  expect(access.prepareInput(5)?.inputProof).toBe(original);
  const next=access.prepareInput(6)!.inputProof;
  expect(next).not.toBe(original);
  expect(access.prepareInput(6)?.inputProof).toBe(next);
  expect(JSON.stringify(sessionStorage)).not.toContain(next);
});
