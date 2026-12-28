// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { computeScoreMetrics } from "../../shared/scoring";
import type { TotalPlayer } from "../../shared/tournament";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { LiveCommand, LiveReply, Seat, TournamentView } from "../../shared/tournament/live";
import { scoreRound } from "../../worker/live/scoring";
import { RoomClock } from "../live/clock";
import * as connection from "./connection";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { SeatAccess } from "./seat-access";
import { Turn } from "./turn";
import * as transport from "./transport";

const seat: Seat = { ...scopeExample, role:"player", seatNumber:4, seatVersion:1,
  inputProof:"original", screenProof:"screen", returnProof:"first" };
const next = {...seat, seatVersion:2, returnProof:"second"};
const words = [
  {id:"one", display:"時計台", reading:"とけいだい"},
  {id:"two", display:"青空", reading:"あおぞら"},
];
const origin = 1_900_000_000_000;
const game = {roundId:"match",startsAt:origin+4000, endsAt:origin+64000};
const playing: TournamentView = {
  ...scopeExample, role:"player", tournament:tournamentExample, match:matchExample, revision:1, noticeVersion:1,
  startBy:origin+60000, viewUntil:origin+3600000, eraseBy:origin+86400000, closesAt:origin+120000,
  hostConfirmed:true, canStart:false, phase:"playing", game:{...game, words, order:[0,1]},
  roster:[{seatNumber:4,name:"葵",team:"blue",confirmed:true, connected:true, self:true, organizer:false}],
};
const accepted:LiveReply = {status:"scores",receipt:"accepted"};
let clock: RoomClock;
let host: HTMLDivElement;
let root: Root;
let turn: Turn;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({matches:true}));
  vi.spyOn(window,"scrollTo").mockImplementation(()=>{});
  clock = new RoomClock();
  for (let n=0;n<3;n++) clock.measure(n,origin+n,n);
  turn=new Turn();
  host=document.body.appendChild(document.createElement("div"));
  root=createRoot(host);
  act(()=>root.render(createElement(GameStage,{turn})));
});
afterEach(()=>{
  act(()=>root.unmount());
  turn.clear();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function sync(view: TournamentView, owner = seat) {
  act(()=>turn.sync(owner, {view, clock, reconnecting:false}, cause => {
    if (cause==="signed-out") turn.suspend();
    else turn.clear();
  }));
}
async function advance(ms: number) {
  await act(async()=>vi.advanceTimersByTimeAsync(ms).then(()=>{}));
}
function key(value:string) {
  const event = new KeyboardEvent("keydown",{key:value,bubbles:true,cancelable:true});
  Object.defineProperty(event,"timeStamp",{value:performance.now()});
  act(()=>{window.dispatchEvent(event);});
}

it("waits for three samples to start, then ignores clock resets for this attempt", async () => {
  clock.reset();
  clock.estimate(origin, 0);
  clock.measure(0, origin, 0);
  clock.measure(1, origin+1, 1);
  sync(playing);
  expect(turn.snapshot().run).toBeUndefined();
  await advance(250);
  clock.measure(250, origin+250, 250);
  sync(playing);
  const run=turn.snapshot().run;
  expect(run).toBeDefined();
  clock.reset();
  sync(playing);
  expect(turn.snapshot().run).toBe(run);
  await advance(3751);
  key("t");
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
});

it("keeps one input and the original deadline through a reconnect, time-up and a missing receipt", async () => {
  const send=vi.spyOn(transport,"live").mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({status:"denied",reason:"early"}).mockResolvedValue(accepted);
  sync(playing);
  const field=host.querySelector("input");
  expect(field).toBeTruthy();
  await advance(4000);
  expect(host.innerHTML).not.toMatch(/時計台|とけいだい|tokeidai|青空/);
  await advance(1);
  key("t");
  act(()=>turn.sync(seat,{clock,reconnecting:true},vi.fn()));
  expect(host.textContent).toContain("接続を確認中");
  key("o");
  sync(playing);
  expect(host.querySelector("input")).toBe(field);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("to");
  await advance(59999);
  // A status frame can arrive before this tab's final interval callback.
  sync({...playing,phase:"saving",game});
  await advance(100);
  expect(send).toHaveBeenCalledOnce();
  sync({...playing,phase:"checking",game});
  await advance(400);
  expect(send).toHaveBeenCalledTimes(3);
  const first=send.mock.calls[0][0];
  expect(first).toMatchObject({action:"scores",inputProof:seat.inputProof,roundId:game.roundId,
    wordLogs:[{wordId:"one",correctKeys:2,missKeys:0,completedAtMs:60000,completed:false}]});
  for (const [command] of send.mock.calls) expect(command).toEqual(first);
  expect(turn.snapshot().notice).toContain("受け付け");
  expect(host.innerHTML).not.toContain("時計台");
});

it("retains the original attempt and suppresses rendering and input while signed out",async()=>{
  const send=vi.spyOn(transport,"live").mockResolvedValue(accepted);
  sync(playing);
  await advance(4001);
  key("t");
  act(()=>turn.suspend());
  expect(host.innerHTML).not.toMatch(/時計台|とけいだい|tokeidai|青空/);
  key("x");
  await advance(2000);
  sync(playing,next);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
  key("o");
  await advance(58000);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",seatVersion:2,returnProof:next.returnProof,
    wordLogs:[{ correctKeys:2,missKeys:0,completedAtMs:60000 }]});
});

it.each([false,true])("submits after reauthentication only within the room cutoff (late=%s)", async late=>{
  const send=vi.spyOn(transport,"live").mockResolvedValue(accepted);
  sync(playing);
  await advance(4001);
  key("t");
  act(()=>turn.suspend());
  await advance(late?64000:62000);
  expect(send).not.toHaveBeenCalled();
  sync({...playing,phase:"saving",game},next);
  await advance(1);
  expect(send).toHaveBeenCalledTimes(late?0:1);
});

it.each([seat,next])("reuses the pending score operation only for the same seat version (resume at $seatVersion)",async resumed=>{
  const sent: LiveCommand[]=[];
  const send=vi.spyOn(transport,"live").mockImplementation(async command=>{
    sent.push(structuredClone(command));
    return sent.length===1 ? {status:"denied",reason:"login-required"} : accepted;
  });
  sync(playing);
  await advance(4001);
  key("t");
  await advance(60000);
  expect(turn.snapshot().suspended).toBe(true);
  expect(send).toHaveBeenCalledOnce();
  const first=sent[0];
  expect(send.mock.calls[0][0]).toEqual(first);
  expect(first).toMatchObject({action:"scores",seatVersion:seat.seatVersion,returnProof:seat.returnProof,
    wordLogs:[{wordId:"one",correctKeys:1,missKeys:0,completedAtMs:60000,completed:false}]});
  sync({...playing,phase:"saving",game},resumed);
  await advance(1);
  expect(send).toHaveBeenCalledTimes(2);
  const retry=sent[1];
  expect(send.mock.calls[1][0]).toEqual(retry);
  if (first.action!=="scores" || retry.action!=="scores") throw new Error("expected scores");
  expect(first.operationId).toBeTruthy();
  expect(retry.operationId).toBeTruthy();
  if (resumed.seatVersion===seat.seatVersion) expect(retry.operationId).toBe(first.operationId);
  else expect(retry.operationId).not.toBe(first.operationId);
  expect(retry.wordLogs).toEqual(first.wordLogs);
  expect(retry.seatVersion).toBe(resumed.seatVersion);
  expect(retry.returnProof).toBe(resumed.returnProof);
  expect(turn.snapshot().notice).toContain("受け付け");
});

it.for(["playing","saving"] as const)("cancels a held upload without exposing personal scores (receipt while %s)",async(phase,{onTestFinished})=>{
  const send=vi.spyOn(transport,"live").mockImplementation(()=>new Promise(()=>{}));
  const finalScore=1234;
  const players: TotalPlayer[]=[
    {number:1,name:"茜",team:"white",status:"accepted",score:800},
    {number:2,name:"楓",team:"blue",status:"accepted",score:766},
    {number:3,name:"若葉",team:"white",status:"accepted",score:700},
    {number:4,name:"葵",team:"blue",status:"accepted",score:finalScore},
  ];
  const view={...playing,tournament:{...tournamentExample,loginRequired:false},
    roster:players.map(({number,name,team})=>({seatNumber:number,name,team,
      confirmed:true,connected:true,self:number===seat.seatNumber,organizer:false}))};
  const access=SeatAccess.issue(scopeExample,false,playing.viewUntil,seat.screenProof);
  onTestFinished(()=>access.forget());
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,loginRequired:false,
    expiresAt:playing.viewUntil},{userId:null,sessionId:null})).toBe(true);
  access.prepareInput();
  turn=access.turn;
  const room=vi.spyOn(connection,"useRoom");
  const show=(view: TournamentView)=>{
    room.mockReturnValue({view,clock,reconnecting:false});
    act(()=>root.render(createElement(Fragment,null,
      createElement(GameStage,{turn}),createElement(PlayerArea,{access,onEnd:vi.fn()}))));
  };
  let correct=0, misses=0;
  const expectPrivateScoreHidden=()=>{
    const {score}=computeScoreMetrics(correct,misses);
    // Read split scores both as rendered and with neighboring numbers separated.
    const nodes=document.createTreeWalker(host,NodeFilter.SHOW_TEXT);
    const parts=[];
    while (nodes.nextNode()) parts.push(nodes.currentNode.textContent);
    const values=[host.textContent,parts.join("\n"),turn.snapshot().notice];
    for (const node of host.querySelectorAll("*")) {
      if ("value" in node && typeof node.value==="string") values.push(node.value);
      for (const name of node.getAttributeNames()) {
        if (name.startsWith("aria-") || ["placeholder","title","alt","label","data-tooltip","data-tip"].includes(name)) {
          values.push(node.getAttribute(name)!);
        }
      }
    }
    const text=values.join("\n").normalize("NFKC").replace(/(?<=\d)[, ](?=\d{3}(?!\d))/g,"");
    expect(text).not.toMatch(/(?:個人|途中)(?:点|得点|スコア)\s*:?\s*\d|\d\s*(?:点|pt)/i);
    // Time, speed and accuracy can have the same numeric value as a score.
    const readings=text.replace(/\d+(?::\d{2})+(?!\d)|\d+(?:\.\d+)?\s*(?:秒|打\/秒|%|s\b)/g," ");
    const numbers=readings.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(numbers).not.toContain(finalScore);
    expect(numbers).not.toContain(score);
    expect(host.querySelector(".exchange-score")).toBeNull();
  };
  const order=Array.from({length:20},(_,i)=>i%2);
  show({...view,game:{...game,words,order}});
  expectPrivateScoreHidden();
  await advance(4001);
  expectPrivateScoreHidden();
  // 131 correct and four misses give 1,234 points, distinct from both team totals.
  const firstWord="tokeidai";
  const input="xxxx"+(firstWord+"aozora").repeat(9)+"tokei";
  for (const k of input) {
    key(k);
    if (k==="x") misses++;
    else correct++;
    expectPrivateScoreHidden();
    if (correct===firstWord.length) {
      expect(computeScoreMetrics(correct,misses).score).toBe(36);
      expect(host.querySelector(".room-word")?.textContent).toBe("青空");
      expect(host.querySelector(".tracking-wider span")?.textContent).toBe("");
    }
    await advance(250);
    expectPrivateScoreHidden();
  }
  expect(host.textContent).toContain("チーム総得点");
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("tokei");
  expectPrivateScoreHidden();
  await advance(60000-input.length*250);
  expect(send).toHaveBeenCalledOnce();
  const [command,signal]=send.mock.calls[0];
  if (command.action!=="scores") throw new Error("expected scores");
  const pack={id:view.match.packId,title:"日常",words};
  expect(scoreRound(pack,order,command.wordLogs)).toMatchObject({correctKeys:131,score:finalScore});
  expect(signal.aborted).toBe(false);
  expect(host.textContent).toContain("提出を確認しています");
  expectPrivateScoreHidden();
  if (phase==="saving") {
    show({...view,phase,game});
    expect(host.textContent).toContain("保存待ち");
    expect(turn.snapshot().notice).toContain("提出を確認しています");
    expect(signal.aborted).toBe(false);
    expectPrivateScoreHidden();
  }
  const received={...game,receipt:"accepted" as const};
  show({...view,phase,game:received});
  expect(host.textContent).toContain(phase==="playing" ? "提出を受け付けました" : "保存待ち");
  expectPrivateScoreHidden();
  expect(signal.aborted).toBe(true);
  await advance(4000);
  expect(send).toHaveBeenCalledOnce();
  expect(turn.snapshot().notice).toContain("受け付け");
  expectPrivateScoreHidden();
  if (phase==="playing") {
    show({...view,phase:"saving",game:received});
    expect(host.textContent).toContain("保存待ち");
    expectPrivateScoreHidden();
  }
  show({...view,phase:"checking",game:received});
  expect(host.textContent).toContain("結果の保存を確認しています");
  expectPrivateScoreHidden();
  show({...view,phase:"published",game:undefined,result:{outcome:"blue",values:{blue:2000,white:1500},players}});
  const teams=host.querySelector(".exchange-score")?.textContent;
  expect(teams).toContain("青"+(2000).toLocaleString()+"点");
  expect(teams).toContain("白"+(1500).toLocaleString()+"点");
  expect(host.textContent).toMatch(/葵（自分）.*1,234 点/);
});

it("rejects a replacement screen and a late initial signal", async()=>{
  sync(playing);
  await advance(4001);
  sync(playing,{...next,screenProof:"other"});
  expect(host.innerHTML).not.toContain("時計台");
  const second = new Turn();
  second.sync(seat,{view:playing,clock,reconnecting:false},vi.fn());
  expect(second.snapshot().run).toBeUndefined();
  expect(second.snapshot().notice).toContain("間に合いません");
  second.clear();
});

it("starts a fresh cup round after a receipt or bye without replaying an earlier round",()=>{
  const match={...matchExample,config:{mode:"cup",size:8,signupMinutes:15,replySeconds:60} as const};
  const cup={...match.config,rounds:[],players:[],current:{number:1,slots:["葵","茜"]}};
  const first={...playing,match,cup};
  sync(first);
  expect(turn.snapshot().run?.cup).toBe(1);
  sync({...first,game:{...game,receipt:"accepted"}});
  expect(turn.snapshot().run).toBeUndefined();
  sync({...first,phase:"break",revision:2,game:undefined});
  sync({...first,revision:2,game:undefined});
  expect(turn.snapshot().run).toBeUndefined();
  sync({...first,revision:3,game:{...playing.game!,roundId:"final"},cup:{...cup,current:{...cup.current,number:3}}},
    {...seat,inputProof:"third"});
  const attempt=turn.snapshot().run;
  expect(attempt?.cup).toBe(3);
  sync(first);
  expect(turn.snapshot().run).toBe(attempt);
});

it("keeps the original time for a prepared relay runner when the handoff frame arrives late",async()=>{
  const match={...matchExample,config:{mode:"relay",teamSize:2,signupMinutes:5} as const};
  const roster=[{...playing.roster[0],leg:2}];
  const race={leg:1,firstStartsAt:origin-59_000};
  sync({...playing,match,roster,race,game:undefined});
  expect(turn.snapshot().run).toBeUndefined();
  await advance(9000);
  sync({...playing,match,roster,race:{...race,leg:2}});
  expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
  key("t");
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
  const send=vi.spyOn(transport,"live").mockResolvedValue(accepted);
  await advance(55050);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,
    wordLogs:[{completedAtMs:60000,correctKeys:1}]});
});
