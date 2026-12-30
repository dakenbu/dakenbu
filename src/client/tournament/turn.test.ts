// @vitest-environment jsdom
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { computeScoreMetrics } from "../../shared/scoring";
import type { TotalPlayer } from "../../shared/tournament";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { LiveCommand, LiveReply, Seat, TournamentView } from "../../shared/tournament/live";
import { scoreRound } from "../../worker/live/scoring";
import { visibleText } from "../lib/visible-text.test-helper";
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

it.for(["playing","saving","direct","retry","backup","early","throttled"] as const)("cancels a held upload without exposing personal scores (receipt while %s)",async(phase,{onTestFinished})=>{
  const originalTitle=document.title;
  onTestFinished(()=>{ document.title=originalTitle; });
  document.title="打鍵部";
  const heldUpload=()=>{
    let resolve!: (reply: LiveReply)=>void;
    const promise=new Promise<LiveReply>(done=>{ resolve=done; });
    onTestFinished(()=>{ resolve(accepted); });
    return {promise,accept:()=>act(async()=>resolve(accepted))};
  };
  const first=heldUpload();
  const delayed=phase==="retry" || phase==="backup";
  const backup=delayed ? heldUpload() : undefined;
  const send=vi.spyOn(transport,"live").mockReturnValue(first.promise);
  if (backup) send.mockReturnValueOnce(first.promise).mockReturnValueOnce(backup.promise);
  const temporary=phase==="early" || phase==="throttled";
  if (temporary) send.mockResolvedValueOnce({status:"denied",reason:phase});
  const firstWordScore=36, finalScore=1234;
  const whiteBest=delayed ? 1300 : 800;
  const players=[
    {number:1,name:"茜",team:"white",status:"accepted",score:whiteBest},
    {number:2,name:"楓",team:"blue",status:"accepted",score:766},
    {number:3,name:"若葉",team:"white",status:"accepted",score:1500-whiteBest},
    {number:4,name:"葵",team:"blue",status:"accepted",score:finalScore},
  ] satisfies TotalPlayer[];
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
  const personalScores=new Set([finalScore]);
  // Referenced content is checked in the body. The IDs themselves can contain digits.
  const ariaIdRefs=new Set([
    "aria-labelledby","aria-describedby","aria-controls","aria-owns",
    "aria-details","aria-activedescendant","aria-errormessage","aria-flowto",
  ]);
  const expectPrivateScoreHidden=()=>{
    personalScores.add(computeScoreMetrics(correct,misses).score);
    // Read split scores both as rendered and with neighboring numbers separated.
    const body=document.body;
    const nodes=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    const parts=[];
    while (nodes.nextNode()) parts.push(nodes.currentNode.textContent);
    const separated=parts.join("\n");
    const values=[document.title,body.textContent,separated,turn.snapshot().notice];
    for (const node of [body,...body.querySelectorAll("*")]) {
      if ("value" in node && typeof node.value==="string") values.push(node.value);
      // Only the numeric backing of a matching countdown is redundant. Read its text as usual.
      const progress=node.getAttribute("role")==="progressbar";
      const timeText=node.getAttribute("aria-valuetext")?.normalize("NFKC").replace(/\s/g,"") ?? "";
      const time=progress && /^(?:残り([0-5]?\d|60)秒|0:([0-5]\d)|1:00)$/.exec(timeText);
      for (const name of node.getAttributeNames()) {
        if (ariaIdRefs.has(name)) continue;
        const value=node.getAttribute(name)!;
        if (progress && ((name==="aria-valuemin" && value==="0") || (name==="aria-valuemax" && value==="60"))) continue;
        if (name==="aria-valuenow" && time && Number(value)===Number(time[1] ?? time[2] ?? 60)) continue;
        if (name.startsWith("aria-") || ["placeholder","title","alt","label","data-tooltip","data-tip"].includes(name)) {
          values.push(value);
        }
      }
    }
    const text=values.join("\n").normalize("NFKC").replace(/(?<=\d)[, ](?=\d{3}(?!\d))/g,"");
    expect(text).not.toContain("千二百三十四");
    expect(text).not.toMatch(/(?:(?:個人|途中)点|(?<!総)得点|点数|スコア)\s*[はが]?\s*:?\s*[\d〇零一二三四五六七八九十百千万]|[\d〇零一二三四五六七八九十百千万]\s*(?:点|pt)/i);
    // Time, speed and accuracy can have the same numeric value as a score.
    const readings=text.replaceAll("三十六",String(firstWordScore))
      .replace(/(?<!\d)(?:0\s*:\s*[0-5]\d|1\s*:\s*00)(?!\d)/g," ")
      .replace(/\d+(?:\.\d+)?\s*(?:秒|打\/秒|%|s\b)/g," ");
    const numbers=readings.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(numbers.filter(value=>personalScores.has(value))).toEqual([]);
    expect(body.matches(".exchange-score")).toBe(false);
    expect(body.querySelector(".exchange-score")).toBeNull();
  };
  const advanceAndCheck=async(ms: number)=>{
    for (let remaining=ms; remaining>0; remaining-=250) {
      await advance(Math.min(remaining,250));
      expectPrivateScoreHidden();
    }
  };
  const order=Array.from({length:20},(_,i)=>i%2);
  show({...view,game:{...game,words,order}});
  expectPrivateScoreHidden();
  await advanceAndCheck(4001);
  // 131 correct and four misses give 1,234 points, distinct from both team totals.
  const firstWord="tokeidai";
  const input="xxxx"+(firstWord+"aozora").repeat(9)+"tokei";
  for (const k of input) {
    key(k);
    if (k==="x") misses++;
    else correct++;
    expectPrivateScoreHidden();
    if (correct===firstWord.length) {
      expect(computeScoreMetrics(correct,misses).score).toBe(firstWordScore);
      expect(host.querySelector(".room-word")?.textContent).toBe("青空");
      expect(host.querySelector(".tracking-wider span")?.textContent).toBe("");
    }
    await advanceAndCheck(250);
  }
  expect(host.textContent).toContain("チーム総得点");
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("tokei");
  expectPrivateScoreHidden();
  await advanceAndCheck(60000-input.length*250);
  expect(send).toHaveBeenCalledOnce();
  const [command,signal]=send.mock.calls[0];
  if (command.action!=="scores") throw new Error("expected scores");
  const pack={id:view.match.packId,title:"日常",words};
  expect(scoreRound(pack,order,command.wordLogs)).toMatchObject({correctKeys:131,score:finalScore});
  expect(signal.aborted).toBe(false);
  expect(host.textContent).toContain("提出を確認しています");
  expectPrivateScoreHidden();
  const firstSubmission=structuredClone(command);
  if (temporary) {
    await advanceAndCheck(99);
    expect(send).toHaveBeenCalledOnce();
    await advanceAndCheck(1);
  } else {
    // Check the held upload before the two-second backup.
    await advanceAndCheck(phase==="saving" ? 500 : 1000);
    if (phase==="saving") {
      show({...view,phase,game});
      expect(host.textContent).toContain("保存待ち");
      expect(turn.snapshot().notice).toContain("提出を確認しています");
      expect(signal.aborted).toBe(false);
      expectPrivateScoreHidden();
      await advanceAndCheck(500);
    }
    expect(send).toHaveBeenCalledOnce();
    if (delayed) {
      await advanceAndCheck(999);
      expect(send).toHaveBeenCalledOnce();
      await advanceAndCheck(1);
      expect(send).toHaveBeenCalledTimes(2);
      await advanceAndCheck(500);
    }
  }
  const submissions=temporary || delayed ? 2 : 1;
  if (submissions===2) {
    expect(send).toHaveBeenCalledTimes(submissions);
    expect(send.mock.calls[1][0]).toStrictEqual(firstSubmission);
  }
  const received={...game,receipt:"accepted" as const};
  const checkReceipt=()=>{
    expect(host.textContent).toContain(phase==="saving" ? "保存待ち" : "提出を受け付けました");
    expectPrivateScoreHidden();
    expect(signal.aborted).toBe(true);
    expect(send).toHaveBeenCalledTimes(submissions);
  };
  if (phase==="playing" || phase==="saving") show({...view,phase,game:received});
  else if (backup) {
    const backupSignal=send.mock.calls[1][1];
    expect(signal.aborted).toBe(false);
    expect(backupSignal.aborted).toBe(false);
    const [winner,late,lateSignal]=phase==="retry" ? [first,backup,backupSignal] : [backup,first,signal];
    await winner.accept();
    expect(lateSignal.aborted).toBe(true);
    checkReceipt();
    await late.accept();
  } else await first.accept();
  checkReceipt();
  await advanceAndCheck(4000);
  expect(send).toHaveBeenCalledTimes(submissions);
  expect(turn.snapshot().notice).toContain("受け付け");
  expectPrivateScoreHidden();
  if (phase!=="saving") {
    show({...view,phase:"saving",game:received});
    expect(host.textContent).toContain("保存待ち");
    expectPrivateScoreHidden();
    await advanceAndCheck(4000);
    expect(send).toHaveBeenCalledTimes(submissions);
  }
  const checkPublication=async(state: TournamentView, message: string)=>{
    show(state);
    expect(host.textContent).toContain(message);
    expectPrivateScoreHidden();
    await advanceAndCheck(4000);
    expect(send).toHaveBeenCalledTimes(submissions);
  };
  const checking=()=>checkPublication({...view,phase:"checking",game:received},"結果の保存を確認しています");
  await checking();
  if (delayed) {
    await checkPublication({...view,phase:"failed",game:received},"運営者の対応をお待ちください。");
    expect(host.textContent).toContain("未保存");
    await checking();
  }
  const published={...view,phase:"published" as const,game:undefined};
  if (temporary) await checkPublication(published,"発表された結果を確認しています。");
  show({...published,result:{outcome:"blue",values:{blue:2000,white:1500},players:structuredClone(players)}});
  const score=host.querySelector(".exchange-score");
  assert(score, "発表後にチーム総得点を表示する");
  const teams=visibleText(score);
  expect(teams).toContain("青"+(2000).toLocaleString()+"点");
  expect(teams).toContain("白"+(1500).toLocaleString()+"点");
  const headings=[...host.querySelectorAll("h3")].filter(h=>visibleText(h)==="個人番付");
  expect(headings).toHaveLength(1);
  const section=headings[0].closest("section");
  assert(section, "個人番付の見出しを含む section がある");
  const table=headings[0].nextElementSibling;
  assert(table, "個人番付の見出しの直後に一覧がある");
  expect(table.matches("ol")).toBe(true);
  const rows=table.querySelectorAll("li");
  const expected=[
    {number:1,name:"茜",team:"白",score:delayed ? 1300 : 800},
    {number:2,name:"楓",team:"青",score:766},
    {number:3,name:"若葉",team:"白",score:delayed ? 200 : 700},
    {number:4,name:"葵",team:"青",score:1234},
  ].sort((a,b)=>b.score-a.score);
  expect(rows).toHaveLength(expected.length);
  expect(players).toHaveLength(4);
  expect(players.find(player=>player.number===seat.seatNumber)).toMatchObject({number:4,name:"葵",score:1234});
  let rankingText="個人番付";
  let rankingDomText="個人番付";
  for (const [index,player] of expected.entries()) {
    const row=rows[index];
    const label=player.name+(player.number===4 ? "（自分）" : "");
    const points=player.score.toLocaleString("ja-JP");
    expect([...row.querySelectorAll("bdi")].map(visibleText)).toEqual([player.name]);
    const prefix=`${index+1}位${player.team}　${label}選手番号 ${player.number}`;
    const rowText=`${prefix}${points} 点`;
    const rowDomText=`${prefix}提出済み　${points} 点`;
    rankingText+=rowText;
    rankingDomText+=rowDomText;
    expect(visibleText(row)).toBe(rowText);
    expect(row.textContent,label).toBe(rowDomText);
    const ariaLabel=(row.getAttribute("aria-label") ?? "").normalize("NFKC").replace(/−/g,"-");
    for (const [,shown] of ariaLabel.matchAll(/([+-]?\d[\d,]*)\s*点(?!数)/g)) {
      expect([String(player.score),points],`${label}の個人番付 li の aria-label「${ariaLabel}」`).toContain(shown);
    }
    const strong=row.querySelector("strong");
    const paragraph=row.querySelector("p");
    assert(strong, label+"の得点を示す strong がある");
    assert(paragraph, label+"の得点を含む p がある");
    expect(visibleText(strong),label).toBe(points);
    expect(visibleText(paragraph),label).toBe(points+" 点");
  }
  expect(visibleText(section)).toBe(rankingText);
  expect(section.textContent).toBe(rankingDomText);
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

it("accepts the restored runner's first authorized prompt without a waiting frame or HTTP reply", async ({onTestFinished})=>{
  const match={...matchExample,config:{mode:"relay",teamSize:2,signupMinutes:5} as const};
  const race={leg:1,firstStartsAt:origin-59000};
  const roster=[{...playing.roster[0],leg:2}];
  const login={userId:null,sessionId:null};
  SeatAccess.issue(scopeExample,false,playing.viewUntil,"old");
  const access=SeatAccess.restore()!;
  onTestFinished(()=>access.forget());
  access.beginReturn(login);
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:2,loginRequired:false,
    expiresAt:playing.viewUntil},login)).toBe(true);
  turn=access.turn;
  act(()=>root.render(createElement(GameStage,{turn})));
  const waiting={...playing,match,race,roster:[{...roster[0],confirmed:false}],game:undefined};
  sync(waiting,access.seat!);
  const runner=access.prepareInput(playing.revision)!;
  sync(waiting,runner);
  await advance(9000);
  expect(turn.snapshot().run).toBeUndefined();
  const active={...playing,match,roster,race:{...race,leg:2}};
  sync(active,runner);
  expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
  key("t");
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
  const send=vi.spyOn(transport,"live").mockResolvedValue(accepted);
  await advance(55050);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",inputProof:runner.inputProof,
    screenProof:runner.screenProof,wordLogs:[{completedAtMs:60000,correctKeys:1}]});
  sync({...active,game:{...game,receipt:"accepted"}},runner);
  sync(active,runner);
  expect(turn.snapshot().run).toBeUndefined();
});

it.for(["total","wins","cup","series","relay","multi-relay"] as const)(
  "uses only the remaining time after reload when the first accepted preparation frame is the game (%s)",
  async (mode,{onTestFinished})=>{
    const relay=mode==="relay" || mode==="multi-relay";
    const rest=mode==="cup" || mode==="series";
    const config: TournamentView["match"]["config"]=mode==="cup" ?
      {mode,size:4,signupMinutes:5,replySeconds:60} :
      {mode:mode==="multi-relay"?"relay":mode,teamSize:2,signupMinutes:5,...(mode==="multi-relay" && {teamCount:3})};
    const active: TournamentView={...playing,revision:rest?2:1,match:{...matchExample,config},
      ...(relay && {race:{leg:2,firstStartsAt:origin-59000},roster:[{...playing.roster[0],leg:2}]}),
      ...(config.mode==="cup" && {cup:{...config,me:"葵",players:[],
        rounds:[{number:1,slots:["葵","茜","楓","若葉"],outcomes:["left","left"]}],
        current:{number:2,slots:["葵","楓","茜","若葉"]}}}),
      ...(mode==="series" && {series:{me:"葵",players:[],roster:[{name:"葵",team:"blue",state:"ready"}],
        rounds:[{values:{blue:10,white:0},outcome:"blue",noRecord:[]}],values:{blue:1,white:0},noRecord:[]}})};
    const waiting: TournamentView={...active,phase:rest?"break":relay?"playing":"lobby",game:undefined,
      roster:[{...active.roster[0],confirmed:false}],...(active.race && {race:{...active.race,leg:1}})};
    const login={userId:null,sessionId:null};
    SeatAccess.issue(scopeExample,false,playing.viewUntil,"old");
    const access=SeatAccess.restore()!;
    onTestFinished(()=>access.forget());
    access.beginReturn(login);
    expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:2,loginRequired:false,
      expiresAt:playing.viewUntil},login)).toBe(true);
    turn=access.turn;
    act(()=>root.render(createElement(GameStage,{turn})));
    sync(waiting,access.seat!);
    const player=access.prepareInput(active.revision)!;
    sync(waiting,player);
    act(()=>turn.sync(player,{clock,reconnecting:true},vi.fn()));
    await advance(9000);
    expect(turn.snapshot().run).toBeUndefined();
    sync(active,player);
    expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
    key("t");
    const send=vi.spyOn(transport,"live").mockResolvedValue(accepted);
    await advance(55050);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,
      inputProof:player.inputProof,screenProof:player.screenProof,wordLogs:[{completedAtMs:60000,correctKeys:1}]});
  });
