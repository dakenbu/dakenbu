// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { TypingGame } from "../components/TypingGame";
import { dismissals, noticeKey } from "../live/relay-notice";
import { PlayerArea } from "./PlayerArea";
import { SeatAccess } from "./seat-access";
import { GameStage } from "./GameStage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { Seat, TournamentView } from "../../shared/tournament/live";
import { RoomClock } from "../live/clock";
import { displayKey } from "./Results";
import { Turn } from "./turn";
import * as connection from "./connection";
import * as transport from "./transport";

const origin = 1_900_000_000_000;
const seat: Seat = {...scopeExample,role:"player",seatNumber:4,seatVersion:2,
  inputProof:"input",screenProof:"screen",returnProof:"return"};
const runner = {seatNumber:4,name:"葵",team:"blue",leg:2,confirmed:true,connected:true,self:true,organizer:false} as const;
const race = {firstStartsAt:origin-59000,leg:2};
const game = {roundId:"second",startsAt:origin+4000,endsAt:origin+64000,
  words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
const view: TournamentView = {...scopeExample,role:"player",tournament:tournamentExample,
  match:{...matchExample,config:{mode:"relay",teamSize:2,signupMinutes:5}},revision:1,noticeVersion:1,
  startBy:origin,viewUntil:origin+3600000,eraseBy:origin+86400000,closesAt:origin+120000,
  hostConfirmed:true,canStart:false,phase:"playing",roster:[runner],race,game};
let turn: Turn;
let clock: RoomClock;

beforeEach(()=>{
  vi.useFakeTimers();
  clock=new RoomClock();
  for(let n=0;n<3;n++) clock.measure(n,origin+n,n);
  turn=new Turn();
  turn.requestPreparation(seat,view.revision);
  vi.advanceTimersByTime(9000);
});
afterEach(()=>{
  turn.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("still misses a hidden temporary-room start without tournament confirmation",()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.spyOn(document,"hidden","get").mockReturnValue(true);
  const root=createRoot(document.createElement("div"));
  const onMissed=vi.fn();
  try {
    act(()=>root.render(createElement(TypingGame,{words:game.words,packTitle:"練習",onComplete:vi.fn(),
      scheduled:{startMs:9100,count:2,onMissed}})));
    act(()=>vi.advanceTimersByTime(100));
    expect(onMissed).toHaveBeenCalledTimes(1);
  } finally {
    act(()=>root.unmount());
  }
});

it.each(["timer","visibility","key","mounted hidden","reconnect","suspended","revoked","cutoff","after"] as const)(
  "checks the original relay reservation on tab return (%s)",scenario=>{
    const start=9100;
    const link={clock,reconnecting:false,view:{...view,
      race:{...race,firstStartsAt:origin+start-63000},
      game:{...game,startsAt:origin+start,endsAt:origin+start+60000}}};
    turn.sync(seat,link,vi.fn());
    const run=turn.snapshot().run!;
    const judge=vi.spyOn(turn,"judge");
    const confirm=vi.spyOn(turn,"confirmStart");
    const send=vi.spyOn(transport,"live").mockResolvedValue({status:"ok"});
    let hidden=scenario==="mounted hidden";
    vi.spyOn(document,"hidden","get").mockImplementation(()=>hidden);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const host=document.createElement("div");
    const root=createRoot(host);
    const visibility=(value:boolean)=>act(()=>{
      hidden=value;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const key=(value="a",at=performance.now())=>act(()=>{
      const event=new KeyboardEvent("keydown",{key:value});
      Object.defineProperty(event,"timeStamp",{value:at});
      window.dispatchEvent(event);
    });
    try {
      act(()=>root.render(createElement(GameStage,{turn})));
      if(!hidden) visibility(true);
      if(scenario==="suspended") act(()=>turn.suspend());
      if(scenario==="reconnect") act(()=>turn.sync(seat,{clock,reconnecting:true},vi.fn()));
      const delayed=scenario==="visibility" || scenario==="key";
      if(delayed) vi.spyOn(performance,"now").mockReturnValue(start+500);
      else act(()=>vi.advanceTimersByTime(scenario==="cutoff"?60100:scenario==="after"?60101:600));
      if(!delayed){
        key();
        key("Escape");
      }
      expect(host.textContent).not.toContain("青空");
      expect(confirm).not.toHaveBeenCalled();
      expect(turn.snapshot().run).toBe(run);
      if(scenario==="revoked") act(()=>turn.sync({...seat,screenProof:"other"},link,vi.fn()));
      if(scenario==="key") {
        hidden=false;
        key();
      }
      visibility(false);
      if(scenario==="suspended" || scenario==="reconnect"){
        expect(host.textContent).not.toContain("青空");
        act(()=>turn.sync(seat,link,vi.fn()));
      }
      if(scenario==="revoked" || scenario==="cutoff" || scenario==="after"){
        key();
        expect(host.textContent).not.toContain("青空");
        expect(turn.snapshot().run).toBeUndefined();
        expect(judge).not.toHaveBeenCalled();
      }else{
        expect(host.textContent).toContain("青空");
        key("a",start-1);
        if(scenario!=="key") key();
        visibility(true);
        key();
        key("Escape");
        visibility(false);
        expect(turn.snapshot().run!.startMs).toBe(run.startMs);
        expect(judge).toHaveBeenCalledTimes(1);
        expect(judge.mock.calls[0][2]).toBe(start+500-run.startMs);
        expect(confirm.mock.results.filter(r=>r.value)).toHaveLength(1);
      }
      expect(send).not.toHaveBeenCalled();
    } finally {
      act(()=>root.unmount());
    }
  });

it.each<[string, Partial<TournamentView>, Partial<Seat>]>([
  ["no prompt",{game:undefined},{}],
  ["no original-page order",{game:{...game,order:undefined}},{}],
  ["unconfirmed",{roster:[{...runner,confirmed:false}]},{}],
  ["absent",{race:{...race,absent:true}},{}],
  ["director",{role:"director"},{}],
  ["another seat",{roster:[{...runner,self:false}]},{}],
  ["another page",{},{screenProof:"other"}],
  ["another proof",{},{inputProof:"other"}],
  ["old roster",{revision:2},{}],
  ["previous leg",{race:{...race,leg:1}},{}],
  ["stale schedule",{race:{...race,firstStartsAt:origin}},{}],
  ["submitted",{game:{...game,receipt:"accepted"}},{}],
  ["withdrawn",{game:{...game,receipt:"withdrawn"}},{}],
])("does not turn a local preparation into a late attempt (%s)",(_,changes,credentials)=>{
  turn.sync({...seat,...credentials},{view:{...view,...changes},clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
});

it("does not start at time-up even when the conservative local start is a fraction later",()=>{
  vi.advanceTimersByTime(55000);
  turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
});

const player = {...runner,leg:undefined};
const total: TournamentView = {...view,match:matchExample,race:undefined,roster:[player]};
const cupConfig = {mode:"cup",size:4,signupMinutes:5,replySeconds:60} as const;
const cup: TournamentView = {...total,match:{...matchExample,config:cupConfig},
  cup:{...cupConfig,me:player.name,players:[],rounds:[],current:{number:1,slots:["葵","茜","楓","若葉"]}}};

it.each<[string,Partial<TournamentView>,Partial<Seat>]>([
  ["no prompts",{game:{...game,words:undefined}},{}],
  ["no order",{game:{...game,order:[]}},{}],
  ["unconfirmed",{roster:[{...player,confirmed:false}]},{}],
  ["director",{role:"director"},{}],
  ["another player",{roster:[{...player,self:false}]},{}],
  ["another seat",{roster:[{...player,seatNumber:7}]},{seatNumber:7}],
  ["another screen",{},{screenProof:"other"}],
  ["another input",{},{inputProof:"other"}],
  ["another tournament",{tournamentId:"other"},{tournamentId:"other"}],
  ["another match",{matchId:"other"},{matchId:"other"}],
  ["reopened room",{generation:2},{generation:2}],
  ["stale request",{revision:2},{}],
  ["submitted",{game:{...game,receipt:"accepted"}},{}],
  ["withdrawn",{game:{...game,receipt:"withdrawn"}},{}],
  ["bye",{...cup,cup:{...cup.cup!,current:{number:1,slots:["葵",null,"楓","若葉"]}}},{}],
  ["declined",{...cup,cup:{...cup.cup!,current:{number:1,slots:[null,"茜","楓","若葉"]}}},{}],
])("requires current server authorization for a delayed first game (%s)",(_,changes,credentials)=>{
  turn.sync({...seat,...credentials},{view:{...total,...changes},clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
});

it.each([total,view])("keeps the original cutoff for $match.config.mode with a missing acknowledgement",active=>{
  vi.advanceTimersByTime(54999);
  clock.measure(63989,game.endsAt-11,63999);
  turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
  for (const elapsed of [64000,64001]) {
    vi.advanceTimersByTime(elapsed - performance.now());
    const late=new Turn();
    late.requestPreparation(seat,active.revision);
    late.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
    expect(late.snapshot().run).toBeUndefined();
    late.clear();
  }
});

it("does not carry a cup request across the break or replay an older frame",()=>{
  const sync=(active:TournamentView)=>turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
  sync({...cup,phase:"break",revision:2,game:undefined,roster:[{...player,confirmed:false}]});
  sync(cup);
  expect(turn.snapshot().run).toBeUndefined();
  sync({...cup,revision:2,game:{...game,roundId:"final"},cup:{...cup.cup!,current:{number:2,slots:["葵","楓","茜","若葉"]}}});
  expect(turn.snapshot().run).toBeUndefined();
});

function quickReconnect(received:number) {
  clock.reset();
  vi.advanceTimersByTime(received-6-performance.now());
  for (let i=0;i<3;i++) {
    const sent=performance.now();
    vi.advanceTimersByTime(2);
    clock.measure(sent,origin+sent+1,performance.now());
  }
}

const wins: TournamentView = {...total,match:{...matchExample,config:{mode:"wins",teamSize:2,signupMinutes:5}}};
const final: TournamentView = {...cup,revision:2,cup:{...cup.cup!,
  rounds:[{number:1,slots:["葵","茜","楓","若葉"],outcomes:["left","left"]}],
  current:{number:2,slots:["葵","楓","茜","若葉"]}}};
const second: TournamentView = {...total,revision:2,
  match:{...matchExample,config:{mode:"series",teamSize:2,signupMinutes:5}},
  series:{me:player.name,players:[],roster:[{name:player.name,team:"blue",state:"ready"}],
    rounds:[{values:{blue:10,white:0},outcome:"blue",noRecord:[]}],values:{blue:1,white:0},noRecord:[]}};
const multi: TournamentView = {...view,match:{...matchExample,config:{mode:"relay",teamSize:2,teamCount:3,signupMinutes:5}}};

describe.each([total,wins,view,multi,final,second])("prepared $match.config.mode after reconnect (%#)",match=>{
  it.each([
    [100,false,5000],[8050,false,5000],[8050,true,5000],[8500,false,5000],[8500,true,5000],
    [8050,false,-10000],[8500,false,-10000],[8500,true,-10000],[8500,false,-9350],
  ] as const)(
    "keeps a prepared finish (%i ms outbound, late receipt=%s, reconnect offset=%i ms)",async(outbound,late,reconnectAt)=>{
    const receipt={status:"scores",receipt:"accepted"} as const;
    let release!:()=>void;
    const send=vi.spyOn(transport,"live").mockReturnValue(late ?
      new Promise(resolve=>{release=()=>resolve(receipt);}) : Promise.resolve(receipt));
    turn=new Turn();
    const base=performance.now()+Math.max(0,-reconnectAt-4000);
    const active={...match,race:match.race && {...race,firstStartsAt:race.firstStartsAt+base},
      game:{...game,startsAt:game.startsAt+base,endsAt:game.endsAt+base}};
    const sync=()=>turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
    turn.sync(seat,{view:{...active,game:undefined,phase:active.race?"playing":"break",
      race:active.race && {...active.race,leg:1}},clock,reconnecting:false},vi.fn());
    turn.sync(seat,{clock,reconnecting:true},vi.fn());
    vi.advanceTimersByTime(base+4000+reconnectAt-performance.now());
    const auth=performance.now();
    clock.reset({sentMs:auth,serverMs:origin+auth});
    clock.estimate(origin+auth,auth);
    sync();
    expect(turn.snapshot().run).toBeUndefined();
    // Slow replies overlap the 250 ms and 500 ms probe retries.
    for(const offset of outbound>100 ? [0,250,750] : [0,200,400]){
      const sent=auth+offset;
      vi.advanceTimersByTime(sent+outbound+100-performance.now());
      clock.measure(sent,origin+sent+outbound,performance.now());
    }
    expect(clock.upperBound()).toBeLessThan(active.game.endsAt);
    if(reconnectAt<0){
      expect(performance.now()).toBeLessThanOrEqual(base+4000);
      expect(clock.lowerBound()).toBeLessThan(active.game.startsAt);
      if(reconnectAt===-9350) expect(clock.upperBound()).toBeGreaterThanOrEqual(active.game.startsAt);
    }
    if(outbound===8050) expect(clock.local(active.game.endsAt+4000)).toBe(base+64025);
    if(outbound===8500) expect(clock.local(active.game.endsAt+4000)).toBe(base+63800);
    sync();
    const run=turn.snapshot().run!;
    expect(run.startMs).toBe(clock.latestLocal(active.game.startsAt));
    const finish=Math.ceil(run.startMs+60000);
    expect(finish-base).toBeGreaterThanOrEqual(64000);
    expect(finish-base).toBeLessThan(68000);
    // A fresh midpoint would move the cutoff 100 ms later in the held case.
    const sent=performance.now();
    if(late) vi.advanceTimersByTime(200);
    clock.measure(sent,origin+sent,performance.now());
    sync();
    // The final interval callback can follow time-up by part of a tick.
    const completeAt=outbound===8050 ? base+64032 : finish;
    expect(completeAt).toBeGreaterThanOrEqual(finish);
    vi.advanceTimersByTime(completeAt-performance.now());
    expect(turn.snapshot().run).toBe(run);
    expect(send).not.toHaveBeenCalled();
    const wordLogs=[{wordId:"one",correctKeys:1,missKeys:0,completedAtMs:60000,completed:false}];
    turn.complete({durationMs:60000,correctKeys:1,missKeys:0,completedWords:0,maxCombo:1,
      missKeyCounts:{},wordLogs,completedHints:[]});
    expect(send).toHaveBeenCalledOnce();
    // Only whole milliseconds of the frozen finish count toward the cutoff.
    const cutoff=Math.floor(run.startMs+60000)+4000;
    await vi.advanceTimersByTimeAsync(cutoff-1-performance.now());
    if(late) expect(send.mock.calls[0][1].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,inputProof:seat.inputProof,wordLogs});
    if(late){
      expect(send).toHaveBeenCalledTimes(2);
      for(const [command,signal] of send.mock.calls){
        expect(command).toEqual(send.mock.calls[0][0]);
        expect(signal.aborted).toBe(true);
      }
      release();
      await vi.advanceTimersByTimeAsync(200);
      expect(turn.snapshot().notice).toContain("確認できません");
      return;
    }
    expect(send).toHaveBeenCalledOnce();
    expect(turn.snapshot().notice).toContain("受け付け");
  });
});

it("keeps the exact room cutoff with zero-delay samples taken before the start",()=>{
  turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  vi.advanceTimersByTime(67999-performance.now());
  expect(turn.snapshot().run).toBeDefined();
  vi.advanceTimersByTime(1);
  expect(turn.snapshot().run).toBeUndefined();
});

it.each([63999,64000])("allows withdrawal only before time-up (%i ms)",at=>{
  const send=vi.spyOn(transport,"live").mockResolvedValue({status:"ok"});
  turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  vi.advanceTimersByTime(at-performance.now());
  turn.abort();
  expect(send).toHaveBeenCalledTimes(at<64000 ? 1 : 0);
  if(at<64000) expect(send.mock.calls[0][0].action).toBe("withdraw");
});

describe.each([total,wins,final,second,view,multi])("late start $match.config.mode (%#)",active=>{
  beforeEach(()=>{
    turn=new Turn();
    const waiting: TournamentView = {...active,game:undefined,
      phase:active.race?"playing":active.cup || active.series?"break":"lobby",
      race:active.race && {...active.race,leg:1}};
    turn.sync(seat,{view:waiting,clock,reconnecting:false},vi.fn());
    turn.suspend();
  });

  it.each([63996,63998])("restores only the prepared player's remaining time at %i ms",received=>{
    quickReconnect(received);
    expect(clock.upperBound()).toBeLessThan(game.endsAt);
    expect(clock.latestLocal(game.startsAt)+60000).toBeLessThanOrEqual(received);
    const link={view:active,clock,reconnecting:false};
    const other=new Turn();
    other.sync(seat,link,vi.fn());
    expect(other.snapshot().run).toBeUndefined();
    other.clear();
    turn.sync({...seat,screenProof:"replacement"},link,vi.fn());
    expect(turn.snapshot().run).toBeUndefined();
    turn.sync(seat,link,vi.fn());
    const run=turn.snapshot().run;
    expect(run).toBeDefined();
    expect(run!.startMs+60000).toBeGreaterThan(received);
    expect(run!.startMs+60000).toBeCloseTo(clock.earliestLocal(game.endsAt),6);
  });

  it.each([63999,64000,64001,64002])("does not resume when time-up is possible at %i ms",received=>{
    quickReconnect(received);
    expect(clock.upperBound()).toBeGreaterThanOrEqual(game.endsAt);
    turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
    expect(turn.snapshot().run).toBeUndefined();
  });

  it("keeps the guaranteed remainder when sync crosses the projected finish",()=>{
    quickReconnect(63994);
    vi.advanceTimersByTime(1);
    expect(clock.latestLocal(game.startsAt)+60000).toBeCloseTo(63995.0007,4);
    const finish=clock.earliestLocal(game.endsAt);
    expect(finish).toBeCloseTo(63998.9993,4);
    expect(clock.upperBound(63995.1)).toBeLessThan(game.endsAt);
    const link={view:active,clock,reconnecting:false};
    const now=vi.spyOn(performance,"now").mockReturnValueOnce(63995).mockReturnValue(63995.1);
    turn.sync(seat,link,vi.fn());
    const run=turn.snapshot().run;
    expect(run).toBeDefined();
    expect(run!.startMs+60000).toBeCloseTo(finish,6);
    expect(run!.startMs+60000).toBeGreaterThan(performance.now());
    now.mockRestore();
    vi.advanceTimersByTime(1);
    clock.measure(63996,origin+63996,63996);
    expect(clock.earliestLocal(game.endsAt)).toBeGreaterThan(finish);
    turn.suspend();
    turn.sync(seat,link,vi.fn());
    expect(turn.snapshot().run).toBe(run);
    expect(run!.startMs+60000).toBeCloseTo(finish,6);
  });

  it("does not lose guaranteed time even before the projected finish",()=>{
    quickReconnect(63990);
    const start=clock.latestLocal(game.startsAt);
    expect(start+60000).toBeGreaterThan(performance.now());
    turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
    expect(turn.snapshot().run!.startMs+60000).toBeCloseTo(clock.earliestLocal(game.endsAt),6);
  });
});

it.each([
  {...final,cup:{...final.cup!,current:{number:2,slots:["茜","楓",null,null]}}},
  {...final,cup:{...final.cup!,me:"楓"}},
  {...second,series:{...second.series!,me:"楓"}},
])("rejects an ineligible $match.config.mode player despite remaining time (%#)",active=>{
  turn.requestPreparation(seat,active.revision);
  quickReconnect(63996);
  turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
});

it("keeps an existing run and honors a receipt on a last-moment reconnect",()=>{
  const link={view,clock,reconnecting:false};
  turn.sync(seat,link,vi.fn());
  const run=turn.snapshot().run;
  expect(run).toBeDefined();
  turn.suspend();
  quickReconnect(63996);
  turn.sync(seat,link,vi.fn());
  expect(turn.snapshot().run).toBe(run);
  turn.sync(seat,{...link,view:{...view,game:{...game,receipt:"accepted"}}},vi.fn());
  turn.sync(seat,link,vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
  expect(turn.snapshot().notice).toContain("提出を受け付けました");
});

function reconnectNearEnd(beforeEnd:number, reverse=false) {
  clock.reset();
  vi.advanceTimersByTime(game.endsAt-origin-beforeEnd-performance.now());
  for (const [outbound,inbound] of [[190,10],[10,200],[10,200]]) {
    const sent=performance.now();
    vi.advanceTimersByTime(outbound+inbound);
    clock.measure(sent,origin+sent+(reverse ? inbound : outbound),performance.now());
  }
}

it("schedules input at the lower-bound start even when the midpoint is already past it",()=>{
  reconnectNearEnd(700);
  const startsAt=game.endsAt;
  const upcoming={...game,startsAt,endsAt:startsAt+60000};
  expect(clock.now()).toBeGreaterThan(startsAt);
  expect(clock.lowerBound()).toBeLessThan(startsAt);
  turn.sync(seat,{view:{...total,game:upcoming},clock,reconnecting:false},vi.fn());
  const start=turn.snapshot().run!.startMs;
  expect(start).toBeGreaterThan(performance.now());
  expect(clock.lowerBound(start)).toBeGreaterThanOrEqual(startsAt);
  expect(clock.lowerBound(start-1)).toBeLessThan(startsAt);
});

it("keeps the prepared runner's remaining time when only the midpoint has passed time-up",()=>{
  reconnectNearEnd(700);
  expect(origin+performance.now()).toBe(game.endsAt-80);
  expect(clock.now()).toBe(game.endsAt+10);
  expect(clock.lowerBound()).toBeGreaterThan(game.startsAt);
  expect(clock.upperBound()).toBeLessThan(game.endsAt);
  turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
});

it("ends the turn when the lower bound has passed time-up despite a slow midpoint",()=>{
  reconnectNearEnd(540,true);
  expect(clock.now()).toBe(game.endsAt-10);
  expect(clock.lowerBound()).toBeGreaterThan(game.endsAt);
  turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
  expect(turn.snapshot().notice).toContain("間に合いません");
});

it.each([0,50])("rejects a first run %i ms after time-up despite an asymmetric reconnect",late=>{
  clock.reset();
  vi.advanceTimersByTime(54400+late);
  clock.estimate(origin+performance.now()-180,performance.now());
  const sync=()=>turn.sync(seat,{view,clock,reconnecting:false},vi.fn());
  sync();
  for(let i=0;i<3;i++){
    const sent=performance.now();
    vi.advanceTimersByTime(200);
    clock.measure(sent,origin+sent+20,performance.now());
  }
  expect(clock.now()).toBe(game.endsAt+late-80);
  expect(clock.lowerBound()).toBeCloseTo(game.endsAt+late-180,0);
  expect(clock.upperBound()).toBeGreaterThan(game.endsAt);
  sync();
  expect(turn.snapshot().run).toBeUndefined();
});

it("waits at the exact upper bound and rechecks the screen before using the remaining time",()=>{
  vi.advanceTimersByTime(54980);
  const upper=vi.spyOn(clock,"upperBound").mockReturnValue(game.endsAt);
  const sync=(owner:Seat)=>turn.sync(owner,{view,clock,reconnecting:false},vi.fn());
  sync(seat);
  expect(turn.snapshot().run).toBeUndefined();
  upper.mockRestore();
  sync({...seat,screenProof:"replacement"});
  expect(turn.snapshot().run).toBeUndefined();
  sync(seat);
  expect(turn.snapshot().run?.startMs).toBe(clock.latestLocal(game.startsAt));
});

it.each(["remaining","order","proof","seat","leg","ended","expired","disconnect"] as const)(
  "checks the reservation immediately before the first prompt (%s)",scenario=>{
    vi.advanceTimersByTime(54900);
    const active={...view,game:{...game,order:[0,0]}};
    const upper=vi.spyOn(clock,"upperBound").mockReturnValue(game.endsAt-10);
    vi.spyOn(clock,"latestLocal").mockReturnValue(performance.now()+120-60000);
    let expired=false;
    const link={view:active,clock,reconnecting:false,expired:()=>expired};
    turn.sync(seat,link,vi.fn());
    const run=turn.snapshot().run!;
    expect(run.startMs+60000-performance.now()).toBe(120);
    vi.advanceTimersByTime(20);
    upper.mockReturnValue(game.endsAt+10);
    if(scenario==="expired") expired=true;
    if(scenario==="disconnect") turn.sync(seat,{clock,reconnecting:true},vi.fn());
    expect(turn.confirmStart(run,Symbol())).toBe(false);
    expect(turn.snapshot().run).toBeUndefined();
    upper.mockRestore();
    if(scenario==="ended") vi.advanceTimersByTime(80);
    const next={...active};
    if(scenario==="order") next.game={...game,order:[0]};
    if(scenario==="seat") next.roster=[{...runner,self:false}];
    if(scenario==="leg") next.race={...race,leg:1};
    turn.sync(scenario==="proof"?{...seat,inputProof:"other"}:seat,{...link,view:next},vi.fn());
    expect(turn.confirmStart(run,Symbol())).toBe(false);
    if(scenario==="remaining" || scenario==="disconnect"){
      const retry=turn.snapshot().run!;
      expect(turn.confirmStart(retry,Symbol())).toBe(true);
      turn.suspend();
      turn.sync(seat,link,vi.fn());
      expect(turn.snapshot().run).toBe(retry);
      expect(turn.confirmStart(retry,Symbol())).toBe(false);
    }else expect(turn.snapshot().run).toBeUndefined();
  });

it("holds a fractional start at the upper cutoff and never starts at the lower cutoff",()=>{
  const link={view,clock,reconnecting:false};
  turn.sync(seat,link,vi.fn());
  const now=vi.spyOn(performance,"now").mockReturnValue(63999.75);
  vi.spyOn(clock,"upperBound").mockReturnValue(game.endsAt);
  expect(turn.confirmStart(turn.snapshot().run!,Symbol())).toBe(false);
  now.mockReturnValue(64000);
  turn.sync(seat,link,vi.fn());
  expect(turn.snapshot().run).toBeUndefined();
});

it("distinguishes published rounds without treating a relay watch as a result", () => {
  expect(displayKey(view)).toBeUndefined();
  expect(displayKey(cup)).toBeDefined();
  expect(displayKey(cup)).toEqual(displayKey({...cup,role:"director"}));
  expect(displayKey(cup)).not.toEqual(displayKey({...cup,cup:{...cup.cup!,current:{...cup.cup!.current!,number:2}}}));
  const series: TournamentView = {...total,phase:"break",game:undefined,
    match:{...matchExample,config:{mode:"series",teamSize:2,signupMinutes:5}},
    series:{roster:[],players:[],rounds:[{values:{blue:1,white:2},outcome:"white",noRecord:[]}],values:{blue:1,white:2},noRecord:[]}};
  expect(displayKey(series)).toBeDefined();
  expect(displayKey(series)).not.toEqual(displayKey({...series,series:{...series.series!,rounds:[]}}));
});

it.each(["key","tick","late key"])("ends a fractional relay turn at its absolute deadline (%s)",scenario=>{
  vi.advanceTimersByTime(21000);
  clock.reset();
  for(let n=29998;n<=30000;n++) clock.measure(n,origin+n,n);
  const startsAt=origin+34000;
  const active={...view,race:{...race,firstStartsAt:startsAt-63000},
    game:{...game,startsAt,endsAt:startsAt+60000,
      words:[...game.words,{id:"two",display:"白雲",reading:"しらくも"}],order:[0,1]}};
  turn.sync(seat,{view:active,clock,reconnecting:false},vi.fn());
  const start=turn.snapshot().run!.startMs;
  const end=start+60000;
  expect(start).toBe(34000.4);
  expect(end-start).toBeLessThan(60000); // The old elapsed-time check misses this tie.
  const judge=vi.spyOn(turn,"judge");
  const complete=vi.spyOn(turn,"complete");
  const send=vi.spyOn(transport,"live").mockResolvedValue({status:"scores",receipt:"accepted"});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  const key=(key:string)=>act(()=>{
    const event=new KeyboardEvent("keydown",{key});
    Object.defineProperty(event,"timeStamp",{value:performance.now()});
    window.dispatchEvent(event);
  });
  try {
    act(()=>root.render(createElement(GameStage,{turn})));
    act(()=>vi.advanceTimersByTime(4001));
    const now=vi.spyOn(performance,"now").mockReturnValue(end-0.01);
    key("a");
    expect(judge).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const at=scenario==="late key"?end+0.01:end;
    now.mockReturnValue(at);
    if(scenario==="tick") act(()=>vi.advanceTimersByTime(50));
    else key("o");
    expect(judge).toHaveBeenCalledOnce();
    const wordLogs=[{wordId:"one",correctKeys:1,missKeys:0,completedAtMs:60000,completed:false}];
    expect(complete).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({durationMs:60000,correctKeys:1,missKeys:0,wordLogs}),at);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,wordLogs});
  } finally {
    act(()=>root.unmount());
  }
});

it.each(["key","Escape","tick","offline","reauth","repeat sleep","word log","rollback","rounding","cutoff","last ms"] as const)(
  "uses the reserved turn clock through real typing (%s)",scenario=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const root=createRoot(document.createElement("div"));
    const send=vi.spyOn(transport,"live").mockResolvedValue({status:"scores",receipt:"accepted"});
    const judge=vi.spyOn(turn,"judge");
    const race=vi.fn();
    vi.spyOn(clock,"latestLocal").mockReturnValue(4000);
    const link={view:{...view,game:{...game,order:[0,0]}},clock,race,reconnecting:false};
    const key=(key:string)=>act(()=>{
      const event=new KeyboardEvent("keydown",{key});
      Object.defineProperty(event,"timeStamp",{value:performance.now()});
      window.dispatchEvent(event);
    });
    try {
      turn.sync(seat,link,vi.fn());
      act(()=>root.render(createElement(GameStage,{turn})));
      if(scenario==="word log"){
        key("a");
        vi.setSystemTime(Date.now()+2000);
        for(const letter of "ozora") key(letter);
        expect(race).toHaveBeenLastCalledWith({type:"sample",roundId:"second",second:7,correctKeys:1,missKeys:0});
        expect(judge.mock.calls.at(-1)![2]).toBe(7000);
        expect(send).not.toHaveBeenCalled();
        act(()=>vi.advanceTimersByTime(53000));
        expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[
          {correctKeys:6,missKeys:0,completedAtMs:7000,completed:true}]});
        return;
      }
      act(()=>vi.advanceTimersByTime(54000));
      key("a");
      expect(judge.mock.calls[0][2]).toBe(59000);
      if(scenario==="offline") act(()=>turn.sync(seat,{clock,reconnecting:true},vi.fn()));
      if(scenario==="reauth") act(()=>turn.suspend());
      if(scenario==="rounding"){
        vi.spyOn(performance,"now").mockReturnValue(63999.75);
        vi.setSystemTime(Date.now()+1000);
        key("o");
        expect(judge.mock.calls[1][2]).toBe(59999.75);
        expect(send).not.toHaveBeenCalled();
        return;
      }
      if(scenario==="rollback"){
        const wall=Date.now();
        vi.setSystemTime(wall+400);
        key("o");
        vi.setSystemTime(wall);
        key("z");
        vi.setSystemTime(wall+400);
        key("o");
        expect(judge.mock.calls.slice(1).map(call=>call[2])).toEqual([59400,59400,59400]);
        return;
      }
      if(scenario==="repeat sleep"){
        vi.setSystemTime(Date.now()+500);
        key("o");
        expect(judge.mock.calls[1][2]).toBe(59500);
        act(()=>turn.sync(seat,link,vi.fn()));
        vi.setSystemTime(Date.now()+500);
      }else vi.setSystemTime(Date.now()+(scenario==="cutoff"?5000:scenario==="last ms"?4999:2000));
      if(scenario==="tick" || scenario==="reauth") act(()=>vi.advanceTimersByTime(50));
      else key(scenario==="Escape"?"Escape":"o");
      if(scenario==="reauth"){
        expect(send).not.toHaveBeenCalled();
        act(()=>turn.sync(seat,link,vi.fn()));
      }
      const correctKeys=scenario==="repeat sleep"?2:1;
      expect(judge).toHaveBeenCalledTimes(correctKeys);
      if(scenario==="cutoff") expect(send).not.toHaveBeenCalled();
      else {
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[
          {correctKeys,missKeys:0,completedAtMs:60000,completed:false}]});
      }
    } finally {
      act(()=>root.unmount());
    }
  });

it.each(["exact","button","sleep","reconnect","reauth","revoked","expired","withdraw","retry"] as const)(
  "keeps the original relay input across the withdrawal cutoff (%s)",scenario=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const host=document.createElement("div");
    const root=createRoot(host);
    const link={view,clock,reconnecting:false};
    const send=vi.spyOn(transport,"live").mockImplementation(()=>new Promise(()=>{}));
    const complete=vi.spyOn(turn,"complete");
    const key=(key:string)=>act(()=>{
      const event=new KeyboardEvent("keydown",{key});
      Object.defineProperty(event,"timeStamp",{value:performance.now()});
      window.dispatchEvent(event);
    });
    try {
      turn.sync(seat,link,vi.fn());
      const run=turn.snapshot().run!;
      expect(run.startMs+60000).toBeCloseTo(64000.3998,4);
      const read=vi.spyOn(run,"now");
      act(()=>root.render(createElement(GameStage,{turn})));
      key("a");
      key("x");
      if(scenario==="reconnect") act(()=>turn.sync(seat,{clock,reconnecting:true},vi.fn()));
      const early=scenario==="withdraw" || scenario==="retry";
      const now=vi.spyOn(performance,"now").mockReturnValue(64000);
      // Only the key handler sees the pre-cutoff sample. A fresh read
      // during withdrawal would already be too late in the first case.
      if(early) read.mockReturnValueOnce(63999.99);
      if(scenario==="retry") now.mockReturnValue(63999.995);
      if(scenario==="sleep"){
        now.mockReturnValue(9000);
        vi.setSystemTime(Date.now()+55000);
      }
      if(scenario==="button"){
        now.mockReturnValue(64000.1);
        const button=[...host.querySelectorAll("button")].find(b=>b.textContent.includes("終了"))!;
        act(()=>button.click());
      }else key("Escape");
      key("Escape");
      if(early){
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0].action).toBe("withdraw");
        act(()=>turn.suspend());
        act(()=>turn.sync({...seat,seatVersion:3},link,vi.fn()));
        act(()=>vi.advanceTimersByTime(100));
        expect(send).toHaveBeenCalledTimes(scenario==="retry"?2:1);
        for(const [command] of send.mock.calls) expect(command.action).toBe("withdraw");
        expect(complete).not.toHaveBeenCalled();
        return;
      }
      expect(turn.snapshot().run).toBe(run);
      expect(send).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      const suspended=["reauth","revoked","expired"].includes(scenario);
      if(suspended) act(()=>turn.suspend());
      if(scenario==="sleep") now.mockRestore();
      else now.mockReturnValue(run.startMs+60000);
      act(()=>vi.advanceTimersByTime(50));
      expect(complete).toHaveBeenCalledOnce();
      if(suspended){
        expect(send).not.toHaveBeenCalled();
        if(scenario==="expired") now.mockReturnValue(68000);
        act(()=>turn.sync(scenario==="revoked"?{...seat,inputProof:undefined}:seat,link,vi.fn()));
        if(scenario!=="reauth"){
          expect(send).not.toHaveBeenCalled();
          return;
        }
      }
      key("Escape");
      act(()=>turn.sync(seat,link,vi.fn()));
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:"second",
        wordLogs:[{wordId:"one",correctKeys:1,missKeys:1,completedAtMs:60000,completed:false}]});
    } finally {
      act(()=>root.unmount());
    }
  });

describe.each([total,wins,view,multi,final,second])("room finish for $match.config.mode (%#)",active=>{
  it.each(["countdown","playing"])("limits a slow reservation after a better probe during %s",when=>{
    clock.reset();
    for(const sent of [6000,7000,8000]) clock.measure(sent,origin+sent,sent+1000);
    const startsAt=origin+13000;
    const frame={...active,race:active.race && {...active.race,firstStartsAt:startsAt-63000},
      game:{...game,startsAt,endsAt:startsAt+60000,order:[0,0]}};
    turn.requestPreparation(seat,frame.revision);
    turn.sync(seat,{view:frame,clock,reconnecting:false},vi.fn());
    const run=turn.snapshot().run!;
    expect(run.startMs).toBeGreaterThanOrEqual(14000);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const root=createRoot(document.createElement("div"));
    const send=vi.spyOn(transport,"live").mockResolvedValue({status:"scores",receipt:"accepted"});
    const key=(key:string,at=performance.now())=>act(()=>{
      const event=new KeyboardEvent("keydown",{key});
      Object.defineProperty(event,"timeStamp",{value:at});
      window.dispatchEvent(event);
    });
    const advance=(at:number)=>act(()=>vi.advanceTimersByTime(at-performance.now()));
    const probe=()=>{
      const now=performance.now();
      clock.measure(now-1,origin+now,now);
    };
    try {
      act(()=>root.render(createElement(GameStage,{turn})));
      advance(13990);
      if(when==="countdown") probe();
      advance(14010);
      key("a");
      advance(72990);
      if(when==="playing") probe();
      expect(turn.snapshot().run).toBe(run);
      advance(72999);
      expect(clock.lowerBound()).toBeLessThan(frame.game.endsAt);
      key("o");
      expect(send).not.toHaveBeenCalled();
      advance(73010);
      expect(clock.lowerBound()).toBeGreaterThanOrEqual(frame.game.endsAt);
      key("z",72999);
      advance(74050);
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[
        {wordId:"one",correctKeys:2,missKeys:0,completed:false}]});
    } finally {
      act(()=>root.unmount());
    }
  });
});

it("closes the original input on the next leg even with an uncertain clock",()=>{
  clock.reset();
  for(const sent of [0,2000,4000]) clock.measure(sent,origin+sent,sent+4000);
  const active: TournamentView={...view,match:{...matchExample,config:{mode:"relay",teamSize:3,signupMinutes:5}}};
  const link={view:active,clock,reconnecting:false};
  turn.sync(seat,link,vi.fn());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  const send=vi.spyOn(transport,"live").mockResolvedValue({status:"scores",receipt:"accepted"});
  const key=(key:string)=>act(()=>{
    const event=new KeyboardEvent("keydown",{key});
    Object.defineProperty(event,"timeStamp",{value:performance.now()});
    window.dispatchEvent(event);
  });
  try {
    act(()=>root.render(createElement(GameStage,{turn})));
    act(()=>vi.advanceTimersByTime(63999-performance.now()));
    key("a");
    expect(send).not.toHaveBeenCalled();
    act(()=>vi.advanceTimersByTime(3001));
    expect(clock.lowerBound()).toBeLessThan(game.endsAt);
    expect(send).not.toHaveBeenCalled();
    act(()=>turn.sync(seat,{...link,view:{...active,race:{...race,leg:3},
      game:{...game,words:undefined,order:undefined}}},vi.fn()));
    key("o");
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,
      wordLogs:[{correctKeys:1,missKeys:0}]});
  } finally {
    act(()=>root.unmount());
  }
});

it("keeps the first runner's bar through reconnect and replaces it with the input countdown", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const startsAt = origin + 18_900;
  const link = { clock, reconnecting:false, view:{ ...view,
    match:{ ...matchExample, config:{ mode:"relay", teamCount:3, teamSize:2, signupMinutes:5 } as const },
    roster:[{ ...runner, team:"red" as const, leg:1 }], race:{ firstStartsAt:startsAt, leg:1 },
    game:{ ...game, startsAt, endsAt:startsAt+60_000 } } };
  turn.sync(seat, link, vi.fn());
  const host = document.createElement("div");
  const root = createRoot(host);
  const notice = () => document.querySelector("[data-relay-notice]");
  try {
    act(() => root.render(createElement(GameStage, {turn})));
    expect(notice()?.textContent).toContain("あなたがトップバッターです");
    expect(notice()?.textContent).toContain("葵");
    expect(notice()?.querySelector("[data-exchange-team=red]")).toBeTruthy();
    expect(host.textContent).toContain("3人で始めます");
    act(() => notice()!.querySelector("button")!.click());
    expect(notice()?.getAttribute("data-relay-notice")).toBe("bar");
    act(() => turn.setCheckingLogin(true));
    expect(notice()).toBeNull();
    expect(host.querySelector("input")).toBeTruthy();
    act(() => turn.setCheckingLogin(false));
    expect(notice()?.getAttribute("data-relay-notice")).toBe("bar");
    act(() => turn.sync(seat, {clock, reconnecting:true}, vi.fn()));
    expect(notice()).toBeNull();
    act(() => turn.sync(seat, link, vi.fn()));
    expect(notice()?.getAttribute("data-relay-notice")).toBe("bar");
    act(() => vi.advanceTimersByTime(6960));
    expect(notice()).toBeNull();
    expect(host.querySelector(".start-countdown")?.textContent).toContain("3");
    expect(host.textContent).not.toContain("青空");
    act(() => vi.advanceTimersByTime(3000));
    expect(host.textContent).toContain("青空");
    const abort = vi.spyOn(turn, "abort");
    const judge = vi.spyOn(turn, "judge");
    for (const key of ["Escape", "Enter", "a"]) {
      act(() => window.dispatchEvent(new KeyboardEvent("keydown", {key, repeat:true})));
    }
    expect(abort).not.toHaveBeenCalled();
    expect(judge).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("collects the opener's dismissed relay slot while a duplicate is waiting for login", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const key = noticeKey({ id: view.matchId, startsAt: game.startsAt, team: runner.team, leg: runner.leg });
  const until = Date.now() + 10000;
  vi.stubGlobal("BroadcastChannel", class {
    onmessage?: (event: MessageEvent) => void;
    postMessage(data: unknown) {
      if (data === null) window.setTimeout(() => this.onmessage?.(new MessageEvent("message", { data: { key, dismissed: true } })), 1);
    }
    close() {}
  });
  const access = SeatAccess.issue(scopeExample, true, until, crypto.randomUUID());
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(createElement(PlayerArea, { access, onEnd: vi.fn() })));
    expect(host.textContent).toContain("選手席への復帰待ち");
    const receivedAt = performance.now() + 1;
    act(() => vi.advanceTimersByTime(280));
    expect(dismissals.get(access.turn)?.slots.get(key)).toBe(receivedAt + 10000);
  } finally {
    act(() => root.unmount());
    access.forget();
  }
});

it("removes the preview on the first frame after clock correction without moving the reservation", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clock.reset();
  for (const t of [3000, 6000, 9000]) clock.measure(t - 1000, origin + t - 900, t);
  const startsAt = origin + 17000;
  const link = { clock, reconnecting: false, view: { ...view,
    roster: [{ ...runner, leg: 1 }], race: { firstStartsAt: startsAt, leg: 1 },
    game: { ...game, startsAt, endsAt: startsAt + 60000 } } };
  turn.sync(seat, link, vi.fn());
  const locked = turn.snapshot().run!.startMs;
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(createElement(GameStage, { turn })));
    act(() => vi.advanceTimersByTime(5100));
    expect(document.querySelector("[data-relay-seconds]")?.textContent).toBe("4");
    const n = performance.now();
    clock.measure(n - 20, origin + n - 10, n);
    act(() => turn.sync(seat, link, vi.fn()));
    act(() => vi.advanceTimersToNextFrame());
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
    expect(turn.snapshot().run!.startMs).toBe(locked);
  } finally {
    act(() => root.unmount());
  }
});

it.each([30, 1100])("moves the reserved opening 3 with %i ms of one-way delay", async delay => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clock.reset();
  for (const t of [3000, 6000, 9000]) clock.measure(t - 2 * delay, origin + t - delay, t);
  const startsAt = origin + 18000;
  const link = { clock, reconnecting: false, view: { ...view,
    roster: [{ ...runner, leg: 1 }], race: { firstStartsAt: startsAt, leg: 1 },
    game: { ...game, startsAt, endsAt: startsAt + 60000 } } };
  turn.sync(seat, link, vi.fn());
  const locked = clock.latestLocal(startsAt);
  expect(turn.snapshot().run?.startMs).toBe(locked);
  const host = document.createElement("div");
  const root = createRoot(host);
  const animate = vi.fn(function (this: HTMLElement) { return { cancel: vi.fn() }; });
  const previous = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 96, 96));
  try {
    act(() => root.render(createElement(GameStage, { turn })));
    expect(document.querySelector("[data-relay-notice]")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.ceil(locked - performance.now()) - 2950); });
    const digit = host.querySelector(".start-countdown");
    expect(digit?.textContent).toContain("3");
    expect(animate.mock.contexts[0]).toBe(digit);
    expect(animate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 520 }));
    const reserved = turn.snapshot().run;
    act(() => vi.advanceTimersByTime(100));
    act(() => turn.sync(seat, { clock, reconnecting: true }, vi.fn()));
    expect(host.querySelector(".start-countdown")).toBe(digit);
    expect(animate.mock.results[0].value.cancel).not.toHaveBeenCalled();
    act(() => turn.sync(seat, link, vi.fn()));
    act(() => turn.setCheckingLogin(true));
    expect(host.querySelector(".start-countdown")).toBe(digit);
    expect(animate.mock.results[0].value.cancel).not.toHaveBeenCalled();
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
    act(() => vi.advanceTimersByTime(500));
    act(() => turn.setCheckingLogin(false));
    expect(turn.snapshot().run).toBe(reserved);
    expect(host.querySelector(".start-countdown")).toBe(digit);
    act(() => vi.advanceTimersByTime(400));
    expect(digit?.textContent).toContain("2");
    expect(animate.mock.results[0].value.cancel).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("青空");
    act(() => turn.setCheckingLogin(true));
    act(() => turn.sync({ ...seat, inputProof: undefined }, { clock, reconnecting: false, view }, vi.fn()));
    expect(host.querySelector(".start-countdown")).toBeNull();
    expect(turn.snapshot().run).toBeUndefined();
  } finally {
    act(() => root.unmount());
    if (previous) HTMLElement.prototype.animate = previous;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it.each([3200, 6950])("keeps only the waiting anchor's notice after watch closes at %i ms", remaining => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (remaining === 3200) {
    clock.reset();
    for (const t of [3000, 6000, 9000]) clock.measure(t - 400, origin + t - 200, t);
  }
  const access = SeatAccess.issue(scopeExample, false, view.viewUntil, seat.screenProof);
  const root = createRoot(document.createElement("div"));
  const channel = vi.spyOn(connection, "useRoom");
  const waiting = { ...view, game: undefined, race: { leg: 1, firstStartsAt: origin + performance.now() + remaining - 63000 } };
  const show = (link: connection.Link) => {
    channel.mockReturnValue(link);
    act(() => root.render(createElement(PlayerArea, { access, onEnd: vi.fn() })));
  };
  const link = { clock, view: waiting, reconnecting: false };
  const notice = () => document.querySelector("[data-relay-notice]");
  try {
    expect(access.seated({ ...scopeExample, status:"seated", seatNumber:4, seatVersion:2,
      loginRequired:false, expiresAt:view.viewUntil }, {userId:null, sessionId:null})).toBe(true);
    access.prepareInput();
    if (remaining === 6950) vi.setSystemTime(Date.now() + 8000);
    show(link);
    expect(notice()?.textContent).toContain("次はあなたの番です");
    for (const invalid of [{ reconnecting:true }, { expired:() => true },
      { view:{ ...waiting, roster:[{ ...runner, self:false }] } },
      { view:{ ...waiting, roster:[{ ...runner, confirmed:false }] } },
      { view:{ ...waiting, race:{ ...waiting.race, absent:true } } }]) {
      show({ ...link, ...invalid });
      expect(notice()).toBeNull();
    }
    show(link);
    expect(notice()).toBeTruthy();
    act(() => vi.advanceTimersByTime(remaining - 3000));
    expect(notice()).toBeNull();
  } finally {
    act(() => root.unmount());
    access.forget();
  }
});

it.each([[7500, 5000, 1], [2350, 2000, 1], [7500, -5000, 1], [2350, 2000, 2]])(
  "shows the reserved digits once with %i ms left and a wall jump of %i ms on leg %i", async (left, jump, leg) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const startsAt = origin + (leg === 1 ? 18000 : 12000);
    turn.sync(seat, { clock, reconnecting:false, view:{ ...view,
      roster:[{ ...runner, leg }], race:{ firstStartsAt:startsAt - (leg - 1) * 63000, leg },
      game:{ ...game, startsAt, endsAt:startsAt+60000 } } }, vi.fn());
    const host = document.createElement("div");
    const root = createRoot(host);
    const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    const digits = [""];
    const animate = vi.fn(() => ({ cancel:vi.fn() }));
    const previous = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 96, 96));
    try {
      act(() => root.render(createElement(GameStage, { turn })));
      for (let ms = startsAt - origin - performance.now(); ms > 0; ms -= 50) {
        if (ms === left) vi.setSystemTime(Date.now() + jump);
        advance(50);
        const digit = host.querySelector(".start-countdown")?.textContent ?? "";
        if (digit !== digits.at(-1)) {
          digits.push(digit);
          await Promise.resolve();
        }
        expect(host.textContent).not.toContain("青空");
      }
      expect(digits).toEqual(["", "開始まで3秒", "開始まで2秒", "開始まで1秒"]);
      // Only the opener mounted its preview in this stage.
      const moves = animate.mock.contexts.filter(node => node instanceof HTMLElement && node.matches(".start-countdown"));
      expect(moves).toHaveLength(leg === 1 ? 1 : 0);
      advance(5);
      expect(host.textContent).toContain("青空");
    } finally {
      act(() => root.unmount());
      if (previous) HTMLElement.prototype.animate = previous;
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

it.each(["sample", "immediate", "revoked", "cancelled", "pending"])(
  "keeps the moving three during a pre-start clock recheck (%s)", async scenario => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    const startsAt = origin + 18000;
    let awaitingSample = false;
    const link = { clock, reconnecting:false, view:{ ...view,
      roster:[{ ...runner, leg:1 }], race:{ firstStartsAt:startsAt, leg:1 },
      game:{ ...game, startsAt, endsAt:startsAt+60000 } },
      gameTiming:(end:number, now:number) => ({ awaitingSample, clockOffset:Date.now()-now,
        lower:clock.lowerBound(now), upper:clock.upperBound(now),
        earliestEnd:clock.earliestLocal(end), midpointEnd:clock.local(end) }) };
    const start = vi.spyOn(clock, "latestLocal").mockReturnValue(18000);
    const judge = vi.spyOn(turn, "judge");
    const advance = (ms:number) => act(() => vi.advanceTimersByTime(ms));
    const key = () => act(() => {
      const event = new KeyboardEvent("keydown", {key:"a"});
      Object.defineProperty(event, "timeStamp", {value:performance.now()});
      window.dispatchEvent(event);
    });
    const previous = HTMLElement.prototype.animate;
    const cancel = vi.fn();
    const animate = vi.fn(() => ({cancel}));
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 96, 96));
    const digit = () => host.querySelector(".start-countdown");
    try {
      turn.sync(seat, link, vi.fn());
      act(() => root.render(createElement(GameStage, {turn})));
      advance(6000);
      await Promise.resolve();
      const three = digit();
      expect(three?.textContent).toContain("3");
      expect(animate.mock.contexts[0]).toBe(three);
      advance(150);
      vi.setSystemTime(Date.now()+5000);
      awaitingSample = scenario !== "immediate";
      start.mockReturnValue(18010);
      advance(60);
      key();
      expect(digit()).toBe(three);
      if (awaitingSample) {
        expect(turn.snapshot().run).toBeUndefined();
        advance(60);
        key();
        expect(judge).not.toHaveBeenCalled();
        expect(host.textContent).not.toContain("青空");
        if (scenario === "pending") {
          advance(800);
          expect(digit()).toBeNull();
          expect(turn.snapshot().run).toBeUndefined();
          return;
        }
        if (scenario === "revoked" || scenario === "cancelled") {
          act(() => scenario === "revoked" ? turn.sync({...seat, inputProof:undefined}, link, vi.fn()) : turn.clear());
          expect(digit()).toBeNull();
          expect(cancel).toHaveBeenCalled();
          return;
        }
        awaitingSample = false;
        act(() => turn.sync(seat, link, vi.fn()));
      }
      expect(turn.snapshot().run?.startMs).toBe(18010);
      advance(300);
      expect(digit()).toBe(three);
      expect(cancel).not.toHaveBeenCalled();
      for (const seconds of [2, 1]) {
        advance(18010 - performance.now() - seconds*1000 + 50);
        expect(digit()?.textContent).toContain(String(seconds));
      }
      advance(18009 - performance.now());
      key();
      expect(judge).not.toHaveBeenCalled();
      advance(1);
      key();
      expect(judge).toHaveBeenCalledOnce();
    } finally {
      act(() => root.unmount());
      if (previous) HTMLElement.prototype.animate = previous;
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });
