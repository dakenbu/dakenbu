// @vitest-environment jsdom
import { act, createElement, Fragment, useLayoutEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { displayKey } from "./Results";
import { CupReply } from "./Cup";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthUser } from "../../shared/types";
import { LIVE_HEARTBEAT } from "../../shared/room-live";
import { matchExample, resultExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { Control, LiveDown, LiveUp, Seat, TournamentView } from "../../shared/tournament/live";
import { createRoot } from "react-dom/client";
import { App } from "../App";
import { api } from "../lib/api";
import { exchangeTeams, mapTeams } from "../../shared/exchange";
import { RoomClock } from "../live/clock";
import { RunningRelay } from "./Relay";
import { Director } from "./Director";
import { TournamentOrganizerPage } from "./TournamentOrganizerPage";
import { TournamentJoinPage } from "./TournamentJoinPage";
import { PlayerArea } from "./PlayerArea";
import { SeatAccess } from "./seat-access";
import { useOperation } from "./use-operation";
import { connect, useRoom, type Link } from "./connection";
import { FixedWatch } from "./FixedRelay";
import { GameStage } from "./GameStage";
import { Turn } from "./turn";
import * as transport from "./transport";

const player: Seat = { ...scopeExample, role:"player", seatNumber:4, seatVersion:1,
  screenProof:"screen", returnProof:"first" };
const director: Control = { ...scopeExample, role:"director", controlGeneration:1, controlProof:"control" };
const epoch=1_900_000_000_000;
const lobby: TournamentView = {
  ...scopeExample, role:"player", tournament:tournamentExample, match:matchExample, revision:1, noticeVersion:1,
  startBy:epoch+60000, viewUntil:epoch+3600000, eraseBy:epoch+86400000, closesAt:epoch+120000,
  hostConfirmed:false, canStart:false, phase:"lobby", roster:[],
};

class Channel {
  static OPEN=1;
  readyState=1;
  sent: LiveUp[]=[];
  onopen?:()=>void;
  onclose?:()=>void;
  onmessage?:(event:{data:string})=>void;
  constructor() { sockets.push(this); }
  send(data:string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState=3; this.onclose?.(); }
  deliver(message:LiveDown) { this.onmessage?.({data:JSON.stringify(message)}); }
  authenticate(role: "player" | "director" = "player"){
    this.onopen?.();
    this.deliver({type:"state",sequence:1,now:epoch+performance.now(),view:{...lobby,role}});
  }
  get pings(){ return this.sent.filter(m=>m.type==="ping"); }
  async pong(sent=this.pings.at(-1)!.sent) {
    await vi.advanceTimersByTimeAsync(5);
    this.deliver({type:"pong",sent,now:epoch+performance.now()});
  }
}
const sockets:Channel[]=[];
const stop:Array<()=>void>=[];
beforeEach(()=>{
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket",Channel);
  vi.spyOn(transport,"live").mockResolvedValue({status:"ticket",ticket:"single"});
});
afterEach(()=>{
  for(const close of stop.splice(0)) close();
  sockets.length=0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function open(credentials: Seat|Control=player){
  const links:Link[]=[];
  const disconnect=connect(credentials,link=>links.push(link),vi.fn());
  stop.push(disconnect);
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets.at(-1)!;
  socket.authenticate(credentials.role);
  return {socket,links,disconnect,get ready(){return links.at(-1)?.clock.ready===true;}};
}

it.each(["lobby","break","playing"] as const)("restores the seat clock with 5.1 s round trips in %s",async phase=>{
  const channel=await open();
  channel.socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  const relay=relayFrame("player");
  const view=phase==="playing" ? {...relay,race:{...relay.race!,firstStartsAt:epoch}} : {...lobby,phase};
  socket.deliver({type:"state",sequence:1,now:epoch+performance.now(),view});
  const measure=vi.spyOn(channel.links.at(-1)!.clock,"measure");
  await vi.advanceTimersByTimeAsync(5000);
  const probes=socket.pings;
  expect(probes.at(-1)!.sent).toBe(5400);
  for(const [i,{sent}] of probes.entries()){
    await vi.advanceTimersByTimeAsync(sent+5100-performance.now());
    const reply={type:"pong" as const,sent,now:epoch+sent+2550};
    channel.socket.deliver(reply);
    expect(measure).toHaveBeenCalledTimes(i);
    socket.deliver(reply);
    socket.deliver(reply);
    expect(measure).toHaveBeenCalledTimes(i+1);
    expect(channel.ready).toBe(i>=2);
  }
  expect(channel.links.at(-1)?.view?.phase).toBe(phase);
  for(let i=0;i<3;i++){
    const sent=socket.pings.at(-1)!.sent;
    await vi.advanceTimersByTimeAsync(sent+5100-performance.now());
    socket.deliver({type:"pong",sent,now:epoch+sent+2550});
    expect(measure).toHaveBeenCalledTimes(probes.length+i+1);
    expect(socket.pings).toHaveLength(probes.length+i+2);
  }
  expect(socket.readyState).toBe(Channel.OPEN);
});

it.each(["lobby","break"] as const)("opens the %s controls only after three delayed replies",async phase=>{
  const {socket,links}=await open(director);
  socket.deliver({type:"state",sequence:2,now:epoch,view:{...lobby,role:"director",phase}});
  await vi.advanceTimersByTimeAsync(5000);
  for(const {sent} of socket.pings.slice(0,3)){
    expect(links).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(sent+5100-performance.now());
    socket.deliver({type:"pong",sent,now:epoch+sent+2550});
  }
  expect(links.at(-1)?.view?.phase).toBe(phase);
  expect(links.at(-1)?.clock.ready).toBe(true);
});

function breakFrame(mode:"cup"|"series", confirmed=true, transition=epoch-1000):TournamentView {
  const view:TournamentView={...lobby,role:"director",phase:"break",hostConfirmed:true,
    startBy:epoch+12400,breakTransition:transition,canStart:confirmed};
  if(mode==="cup"){
    const config={mode,size:4,replySeconds:30,signupMinutes:60} as const;
    return {...view,match:{...matchExample,config},cup:{...config,rounds:[],players:[],
      current:{number:2,slots:["青","白",null,null],answers:["ready","ready",null,null],
        replyBy:transition,replyClosed:confirmed ? true : undefined}}};
  }
  const values={blue:100,white:90};
  return {...view,match:{...matchExample,config:{mode,teamSize:2,signupMinutes:60}},
    series:{resumeAt:transition,values,noRecord:[],rounds:[{values,noRecord:[],outcome:"blue"}],
      roster:[],players:[],me:"青"}};
}

function seriesBreak(state:"pending"|"ready", confirmation:"waiting"|"elapsed"|"legacy"="waiting", selfReady=false):TournamentView {
  const view=breakFrame("series",confirmation==="legacy" || (confirmation==="elapsed" && selfReady && state==="ready"));
  return {...view,series:{...view.series!,me:undefined,restElapsed:confirmation==="elapsed" || undefined,
    roster:[{name:"青",team:"blue",state:selfReady?"ready":"pending"},{name:"白",team:"white",state}]}};
}

function cupBreak(answer:"pending"|"preparing"|"ready"|"declined", closed=false):TournamentView {
  const view=breakFrame("cup",closed);
  return {...view,canStart:false,cup:{...view.cup!,
    rounds:[{number:1,slots:["青","緑","白","赤"],outcomes:["left","left"]}],
    current:{...view.cup!.current!,answers:["preparing",answer,null,null]}}};
}

const waiting="休憩の終了を確認しています。", elapsed="休憩が終わりました。";
it.each([
  ["series preparation",seriesBreak("pending"),seriesBreak("ready"),waiting,waiting],
  ["series confirmation",seriesBreak("pending"),seriesBreak("pending","elapsed"),waiting,elapsed],
  ["legacy confirmation",seriesBreak("ready","waiting",true),seriesBreak("ready","legacy",true),waiting,elapsed],
  ["cup answer",cupBreak("pending"),cupBreak("preparing"),"返答の締切は","返答の締切は"],
  ["cup preparation",cupBreak("preparing"),cupBreak("ready"),"返答の締切は","返答の締切は"],
  ["cup decline",cupBreak("preparing"),cupBreak("declined"),"返答の締切は","返答の締切は"],
  ["cup cutoff",cupBreak("ready"),cupBreak("ready",true),"返答の締切は","返答を締め切りました。"],
] as const)("combined break keeps distinct %s in either delivery order",async (_,before,after,oldText,newText)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"), root=createRoot(host);
  const access=SeatAccess.issue(scopeExample,false,lobby.viewUntil,crypto.randomUUID());
  stop.push(()=>{ act(()=>root.unmount()); access.forget(); });
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,
    loginRequired:false,expiresAt:lobby.viewUntil},{userId:"",sessionId:""})).toBe(true);
  const render=(shown?:TournamentView)=>root.render(createElement(PlayerArea,{access,onEnd:vi.fn(),
    combined:{shownResult:shown && displayKey(shown)}}));
  await act(async()=>render());
  const socket=sockets.at(-1)!;
  await act(async()=>{
    socket.authenticate();
    for(let i=0;i<3;i++) await socket.pong();
  });
  let sequence=1;
  const show=(shown:TournamentView|undefined,frame:TournamentView)=>{
    const row={name:"青",number:1,round:1,status:"accepted",score:87} as const;
    const prepared=frame.series?.roster[0].state==="ready";
    const view:TournamentView={...frame,role:"player",
      roster:["緑","赤","白","青"].map((name,i)=>({name,seatNumber:i+1,team:i%2?"blue":"white",
        confirmed:i===3 && prepared,connected:true,self:i===3,organizer:i===3})),
      series:frame.series && {...frame.series,me:"青",players:[{...row,team:"blue"}]},
      cup:frame.cup && {...frame.cup,me:"青",players:[row]}};
    act(()=>{
      render(shown);
      socket.deliver({type:"state",sequence:++sequence,now:epoch+performance.now(),view});
    });
    expect(host.textContent).toContain("個人得点表");
    if(prepared) expect(host.textContent).toContain("第2戦の準備OK");
    else expect(host.querySelector("button")?.textContent).toBe(frame.cup?.current?.replyClosed?"もう一度準備する":"次も参加する");
    return host.textContent!;
  };
  for(const [current,other,message] of [[before,after,oldText],[after,before,newText]] as const){
    const full=show(undefined,current);
    expect(full).toContain(message);
    expect(full).not.toBe(show(undefined,other));
    expect(show(other,current)).toBe(full);
    expect(show(current,current)).not.toContain(message);
    if(current.series && current.canStart){
      const equivalent=seriesBreak("ready","elapsed",true);
      expect(show(equivalent,current)).not.toContain(message);
    }
  }
});

async function restoreBreak(view:TournamentView){
  const {socket:old,links}=await open(director);
  old.close();
  await vi.advanceTimersByTimeAsync(400);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  socket.deliver({type:"state",sequence:1,now:epoch+400,view});
  await vi.advanceTimersByTimeAsync(5000);
  const probes=socket.pings.slice(0,3);
  expect(probes.map(p=>p.sent)).toEqual([400,650,1150]);
  for(const {sent} of probes){
    await vi.advanceTimersByTimeAsync(sent+5100-performance.now());
    expect(links.at(-1)?.view).toBeUndefined();
    socket.deliver({type:"pong",sent,now:epoch+sent+2550});
  }
  return {socket,links};
}

it.each([player,director])("restores $role after confirmed rest with one seat still pending",async access=>{
  const {socket:old,links}=await open(access);
  old.close();
  await vi.advanceTimersByTimeAsync(400);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  const frame=breakFrame("series",false);
  const startBy=epoch+400+8000;
  const view:TournamentView={...frame,role:access.role,startBy,closesAt:startBy+1,
    series:{...frame.series!,restElapsed:true,roster:[{name:"青",team:"blue",state:"pending"}]}};
  socket.deliver({type:"state",sequence:1,now:epoch+400,view});
  await vi.advanceTimersByTimeAsync(750);
  expect(socket.pings.map(p=>p.sent)).toEqual([400,650,1150]);
  for(const {sent} of socket.pings.slice(0,3)){
    await vi.advanceTimersByTimeAsync(sent+4500-performance.now());
    expect(links.at(-1)?.clock.ready).toBe(false);
    socket.deliver({type:"pong",sent,now:epoch+sent});
  }
  expect(links.at(-1)?.clock.ready).toBe(true);
  expect(links.at(-1)?.view).toEqual(view);
  expect(socket.sent.some(m=>m.type==="sync")).toBe(false);
  await vi.advanceTimersByTimeAsync(8001-5250);
  expect(links.at(-1)?.view).toBeUndefined();
  expect(socket.sent.some(m=>m.type==="sync")).toBe(true);
});

it.each(["cup","series"] as const)("restores confirmed %s controls before the next broadcast",async mode=>{
  const {socket,links}=await restoreBreak(breakFrame(mode));
  expect(links.at(-1)?.view?.canStart).toBe(true);
  expect(links.at(-1)?.clock.ready).toBe(true);
  await vi.advanceTimersByTimeAsync(10100-5850);
  expect(socket.readyState).toBe(Channel.OPEN);
  expect(socket.sent.some(m=>m.type==="sync")).toBe(false);
  expect(links.at(-1)?.expired?.()).toBe(false);
});

it.each(["cup","series"] as const)("waits for a delayed %s transition state despite three pongs",async mode=>{
  const {socket,links}=await restoreBreak(breakFrame(mode,false));
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(10100-5850);
  expect(links.at(-1)?.view).toBeUndefined();
  socket.deliver({type:"state",sequence:2,now:epoch+400+7550,view:breakFrame(mode)});
  expect(links.at(-1)?.view?.canStart).toBe(true);
});

it("still checks the upcoming cup cutoff when everyone is ready early",async()=>{
  const view={...breakFrame("cup",false),canStart:true,breakTransition:epoch+8000};
  const {socket,links}=await restoreBreak(view);
  expect(links.at(-1)?.view?.canStart).toBe(true);
  await vi.advanceTimersByTimeAsync(8499-performance.now());
  expect(socket.sent.some(m=>m.type==="sync")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
  expect(links.at(-1)?.view).toBeUndefined();
});

it("requires replacement state after a gap even when the cup cutoff was confirmed",async()=>{
  const {socket,links}=await open(director);
  const view=breakFrame("cup");
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  socket.deliver({type:"state",sequence:4,now:epoch,view});
  for(let i=0;i<3;i++) await socket.pong();
  expect(links.at(-1)?.clock.ready).toBe(true);
  expect(links.at(-1)?.view).toBeUndefined();
  socket.deliver({type:"state",sequence:3,now:epoch+15,view});
  expect(links.at(-1)?.view).toBeUndefined();
  socket.deliver({type:"state",sequence:4,now:epoch+15,view});
  expect(links.at(-1)?.view?.canStart).toBe(true);
});

it("reconnects after ten seconds of silence during a break sync",async()=>{
  const {socket,links}=await open(director);
  socket.deliver({type:"state",sequence:2,now:epoch,view:breakFrame("series",false)});
  await vi.advanceTimersByTimeAsync(10000);
  expect(socket.readyState).toBe(3);
  expect(links.some(link=>link.view)).toBe(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(transport.live).toHaveBeenCalledTimes(2);
});

it("bounds a missing break state even while probes succeed",async()=>{
  const {socket,links}=await restoreBreak(breakFrame("series",false));
  await vi.advanceTimersByTimeAsync(10000-5850);
  await socket.pong();
  await vi.advanceTimersByTimeAsync(4995);
  expect(socket.readyState).toBe(3);
  expect(links.some(link=>link.view)).toBe(false);
});

it("counts distinct replies in reverse order and ignores unsent and repeated samples",async()=>{
  const channel=await open();
  const {socket}=channel;
  await vi.advanceTimersByTimeAsync(800);
  const [a,b,c]=socket.pings;
  await socket.pong(c.sent);
  await socket.pong(b.sent);
  await socket.pong(b.sent);
  await socket.pong(a.sent+1);
  expect(channel.ready).toBe(false);
  await socket.pong(a.sent);
  expect(channel.ready).toBe(true);
});

it("expires outstanding probes after two heartbeats even if other replies keep the socket alive",async()=>{
  const channel=await open();
  const {socket}=channel;
  await vi.advanceTimersByTimeAsync(5000);
  await socket.pong();
  await socket.pong();
  await vi.advanceTimersByTimeAsync(10000-performance.now());
  socket.deliver({type:"pong",sent:socket.pings[0].sent,now:epoch+5000});
  expect(channel.ready).toBe(false);
  await socket.pong();
  expect(channel.ready).toBe(true);
});

it.each([1,2,3])("retries missing initial pong %i before the next heartbeat and ignores its duplicate",async lost=>{
  const channel=await open();
  const {socket}=channel;
  for(let sample=1;sample<=3;sample++){
    expect(channel.ready).toBe(false);
    if(sample===lost){
      const old=socket.pings.at(-1)!.sent;
      await vi.advanceTimersByTimeAsync(300);
      expect(socket.pings).toHaveLength(sample+1);
      await socket.pong(old+1);
      expect(channel.ready).toBe(false);
      expect(socket.pings).toHaveLength(sample+1);
    }
    const sent=socket.pings.at(-1)!.sent;
    await socket.pong(sent);
    await socket.pong(sent);
  }
  expect(channel.ready).toBe(true);
  expect(channel.links.at(-1)?.view?.phase).toBe("lobby");
  expect(socket.pings).toHaveLength(4);
  await vi.advanceTimersByTimeAsync(4000);
  expect(socket.pings).toHaveLength(4);
});

it("retains the newest roster without polling on updates or counting duplicate replies",async()=>{
  const owner=await open(director);
  const {socket}=owner;
  await socket.pong();
  for(let sequence=2;sequence<=10;sequence++){
    socket.deliver({type:"state",sequence,now:epoch+performance.now(),
      view:{...lobby,role:"director",revision:sequence}});
    await socket.pong(socket.pings[0].sent);
  }
  expect(socket.pings).toHaveLength(2);
  expect(owner.links).toHaveLength(0);
  await socket.pong();
  expect(owner.links).toHaveLength(0);
  await socket.pong();
  expect(owner.links).toHaveLength(1);
  expect(owner.links[0].view?.revision).toBe(10);
  expect(socket.pings).toHaveLength(3);
});

it("sends only three initial samples and then one heartbeat per interval",async()=>{
  const channel=await open();
  for(let i=0;i<3;i++) await channel.socket.pong();
  expect(channel.ready).toBe(true);
  await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-performance.now()-1);
  expect(channel.socket.pings).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  await channel.socket.pong();
  await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT);
  expect(channel.socket.pings).toHaveLength(5);
  channel.disconnect();
  expect(vi.getTimerCount()).toBe(0);
});

it("requires independent measurements for the operator, player and a reconnected player",async()=>{
  const owner=await open(director);
  const active=await open();
  expect(owner.links.at(-1)?.view).toBeUndefined();
  for(let n=0;n<3;n++) await owner.socket.pong();
  expect(owner.ready).toBe(true);
  expect(owner.links.at(-1)?.view?.role).toBe("director");
  expect(active.ready).toBe(false);
  for(let n=0;n<3;n++) await active.socket.pong();
  expect(active.ready).toBe(true);
  expect(owner.links.at(-1)?.clock).not.toBe(active.links.at(-1)?.clock);
  active.socket.close();
  expect(active.ready).toBe(false);
  expect(owner.ready).toBe(true);
  await vi.advanceTimersByTimeAsync(400);
  const restored=sockets.at(-1)!;
  restored.authenticate();
  await active.socket.pong();
  expect(active.ready).toBe(false);
  await vi.advanceTimersByTimeAsync(300);
  expect(restored.pings).toHaveLength(2);
  for(let n=0;n<3;n++) await restored.pong();
  expect(active.ready).toBe(true);
  expect(owner.socket.pings).toHaveLength(3);
});

it("does not let duplicates or unsolicited replies postpone the watchdog",async()=>{
  const {socket}=await open();
  const sent=socket.pings[0].sent;
  await socket.pong(sent);
  await vi.advanceTimersByTimeAsync(2*LIVE_HEARTBEAT-performance.now());
  expect(socket.readyState).toBe(Channel.OPEN);
  await socket.pong(sent);
  await socket.pong(sent+1);
  await vi.advanceTimersByTimeAsync(3*LIVE_HEARTBEAT-performance.now());
  expect(socket.readyState).toBe(3);
});

it("bounds initial probes during a persistent outage and cancels them on disconnect",async()=>{
  const channel=await open();
  const {socket,disconnect}=channel;
  await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-1);
  expect(channel.ready).toBe(false);
  expect(socket.pings.length).toBeGreaterThan(1);
  expect(socket.pings.length).toBeLessThanOrEqual(6);
  disconnect();
  expect(vi.getTimerCount()).toBe(0);
});

function publication(role: Seat["role"] | Control["role"]): TournamentView {
  return {...lobby,role,phase:"published",closesAt:epoch+1000,result:resultExample,
    match:{...matchExample,config:{mode:"wins",teamSize:2,signupMinutes:5}}};
}

async function joinRestored(required=true, initial?:string|null, viaApp=false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.push(()=>{ act(()=>root.unmount()); sessionStorage.clear(); });
  const account={userId:"a",sessionId:"first"};
  const expiresAt=Date.now()+60000;
  const access=SeatAccess.issue(scopeExample,required,expiresAt,crypto.randomUUID());
  const reply={...scopeExample,status:"seated" as const,seatNumber:4,seatVersion:1,loginRequired:required,expiresAt};
  expect(access.seated(reply,account)).toBe(true);
  const login=vi.spyOn(transport,"tournamentSession").mockResolvedValue(account);
  vi.spyOn(transport,"perform").mockResolvedValue({...reply,seatVersion:2});
  const show=(parentId?:string|null,signOutRevision=0)=>act(async()=>
    root.render(createElement(TournamentJoinPage,{parentId,signOutRevision})));
  if(viaApp){
    const path=location.href;
    stop.push(()=>history.replaceState(null,"",path));
    history.replaceState(null,"","/tournaments/join");
    await act(async()=>root.render(createElement(App)));
    await act(async()=>vi.dynamicImportSettled());
  } else await show(initial);
  const publish=async()=>{
    const socket=sockets.at(-1)!;
    await act(async()=>{
      socket.onopen?.();
      socket.deliver({type:"state",sequence:1,now:epoch+performance.now(),view:publication("player")});
      for(let i=0;i<3;i++) await socket.pong();
    });
  };
  return {host,show,publish,login,reply};
}

async function confirmRoster(){
  const socket=sockets[0];
  await act(async()=>{
    socket.onopen?.();
    socket.deliver({type:"state",sequence:1,now:epoch,view:{...lobby,role:"player",roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]}});
    for(let i=0;i<3;i++) await socket.pong();
  });
}

it.each(["葵","個人番付"])("keeps %s on a stale initial sign-out but hides it on a fresh one",async visible=>{
  const signedOut={user:null,googleEnabled:false};
  let stale!:()=>void, fresh!:()=>void;
  const getMe=vi.spyOn(api,"getMe")
    .mockImplementationOnce(()=>new Promise(done=>{ stale=()=>done(signedOut); }))
    .mockImplementationOnce(()=>new Promise(done=>{ fresh=()=>done(signedOut); }));
  const {host,publish}=await joinRestored(true,undefined,true);
  if(visible==="葵") await confirmRoster();
  else await publish();
  expect(host.textContent).toContain(visible);
  const socket=sockets[0];
  await act(async()=>stale());
  expect(host.textContent).toContain(visible);
  expect(socket.readyState).toBe(1);
  expect(getMe.mock.calls[0][0]!.aborted).toBe(true);
  expect(getMe).toHaveBeenCalledTimes(2);
  await act(async()=>fresh());
  expect(host.textContent).not.toContain(visible);
  expect(host.textContent).toContain("元の選手席に戻る");
  expect(socket.readyState).toBe(3);
  expect(getMe).toHaveBeenCalledTimes(2);
});

it("keeps the confirmed roster when both parent checks fail",async()=>{
  const getMe=vi.spyOn(api,"getMe").mockRejectedValue(new Error("offline"));
  const {host,login}=await joinRestored(true,undefined,true);
  const socket=sockets[0];
  await confirmRoster();
  expect(host.textContent).toContain("葵");
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  expect(login.mock.calls.length).toBeGreaterThan(1);
  expect(getMe).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("葵");
  expect(socket.readyState).toBe(1);
});

it.each([null,"b"])("rejects late player results after parent confirms %s",async id=>{
  const {host,show,login}=await joinRestored();
  expect(sockets).toHaveLength(1);
  login.mockReturnValue(new Promise(()=>{}));
  const socket=sockets[0];
  await act(async()=>{
    socket.authenticate();
    for(let i=0;i<3;i++) await socket.pong();
  });
  const deliver=socket.onmessage;
  await show(id,1);
  act(()=>deliver?.({data:JSON.stringify({type:"state",sequence:2,now:epoch+20,view:publication("player")})}));
  expect(host.textContent).not.toContain("個人番付");
  expect(socket.readyState).toBe(3);
  expect(!!SeatAccess.restore()).toBe(id===null);
});

it.each([true,false])("handles an earlier logout and a later parent refresh on a restored seat (required=%s)",async required=>{
  const {host,show,publish,login}=await joinRestored(required,null);
  await publish();
  expect(host.textContent).toContain("個人番付");
  await show(null);
  await show("a");
  await show(undefined);
  expect(host.textContent).toContain("個人番付");
  await show(null,1);
  expect(host.textContent!.includes("個人番付")).toBe(!required);
  if(!required) expect(login).not.toHaveBeenCalled();
});

it("keeps a renewed login across an old null but consumes the next null and rejects a late poll",async()=>{
  const {host,show,publish,login}=await joinRestored(true,null);
  await show(null,1);
  expect(host.textContent).toContain("元の選手席に戻る");
  login.mockResolvedValue({userId:"a",sessionId:"renewed"});
  await act(async()=>host.querySelector("button")!.click());
  await show(null,1);
  await publish();
  expect(host.textContent).toContain("個人番付");
  let resolve!:()=>void;
  login.mockReturnValueOnce(new Promise(done=>{ resolve=()=>done({userId:"a",sessionId:"renewed"}); }));
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  const pending=login.mock.calls.at(-1)![0]!;
  await show(null,2);
  await act(async()=>resolve());
  expect(pending.aborted).toBe(true);
  expect(host.textContent).toContain("元の選手席に戻る");
  expect(host.textContent).not.toContain("個人番付");
});

it("forgets the seat when a fresh player check identifies another account before the parent",async()=>{
  const {host,show,publish,login}=await joinRestored(true,"a");
  await publish();
  login.mockResolvedValue({userId:"b",sessionId:"second"});
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  await show("a");
  expect(host.textContent).toContain("元の席には戻れません");
  expect(SeatAccess.restore()).toBeUndefined();
});

function restoreHistory(){
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
}

it.each([false,true])("replaces the stopped seat even when React batches history events (required=%s)",async required=>{
  const {host,publish,login,reply}=await joinRestored(required);
  await publish();
  const old=sockets[0].onmessage;
  const perform=vi.mocked(transport.perform);
  const live=vi.mocked(transport.live);
  const first=live.mock.calls[0][0];
  if(first.action!=="ticket" || first.role!=="player") throw new Error("Expected a player ticket");
  let complete!:()=>void;
  perform.mockReturnValueOnce(new Promise(done=>{ complete=()=>done({...reply,seatVersion:3}); }));
  await act(async()=>restoreHistory());
  expect(sockets[0].readyState).toBe(3);
  expect(perform).toHaveBeenCalledTimes(2);
  const returning=perform.mock.calls[1][0];
  if(!("screenProof" in returning)) throw new Error("Expected a return request");
  expect(returning.screenProof).not.toBe(first.screenProof);
  expect(host.textContent).toContain("選手席への復帰待ち");
  expect(live).toHaveBeenCalledTimes(1);
  await act(async()=>complete());
  expect(live).toHaveBeenCalledTimes(2);
  expect(live.mock.calls[1][0]).toMatchObject({action:"ticket",role:"player",seatVersion:3,screenProof:returning.screenProof});
  act(()=>old?.({data:JSON.stringify({type:"state",sequence:2,now:epoch+20,view:publication("player")})}));
  expect(host.textContent).not.toContain("個人番付");
  await publish();
  expect(host.textContent).toContain("個人番付");
  if(!required) expect(login).not.toHaveBeenCalled();
});

it("ignores a return refusal that arrives before React commits the next restoration",async()=>{
  const {host,reply,publish}=await joinRestored(false);
  const perform=vi.mocked(transport.perform);
  let refuse!:()=>void;
  // The interrupted rotation did not reach the room. Retry with the previous proof.
  perform.mockReturnValueOnce(new Promise(done=>{ refuse=()=>done({status:"denied",reason:"expired"}); }))
    .mockResolvedValueOnce({status:"denied",reason:"invalid"})
    .mockResolvedValueOnce({...reply,seatVersion:3});
  await act(async()=>restoreHistory());
  const pending=perform.mock.calls[1][1];
  await act(async()=>{
    restoreHistory();
    refuse();
    await Promise.resolve();
  });
  expect(pending?.aborted).toBe(true);
  expect(perform).toHaveBeenCalledTimes(4);
  expect(sockets).toHaveLength(2);
  await publish();
  expect(host.textContent).toContain("個人番付");
});

function playingSeat(organizer:boolean,sequence=1) {
  const view:TournamentView={...lobby,phase:"playing",game:{roundId:"match",startsAt:epoch,endsAt:epoch+60000,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]},roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer}]};
  return ()=>act(async()=>{
    const socket=sockets.at(-1)!;
    if(sequence===1) socket.onopen?.();
    socket.deliver({type:"state",sequence,now:epoch+performance.now(),view});
    if(sequence===1) for(let i=0;i<3;i++) await socket.pong();
  });
}

async function combinedSeat(){
  vi.setSystemTime(epoch);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const login={userId:"a",sessionId:"first"};
  vi.spyOn(transport,"tournamentSession").mockResolvedValue(login);
  vi.spyOn(transport,"management").mockRejectedValue(new Error());
  const access=SeatAccess.issue(scopeExample,true,lobby.viewUntil,crypto.randomUUID(),true);
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,
    loginRequired:true,expiresAt:lobby.viewUntil},login)).toBe(true);
  vi.spyOn(SeatAccess,"restore").mockReturnValueOnce(access);
  const perform=vi.spyOn(transport,"perform").mockImplementation(async command=>command.action==="return" ?
    {...scopeExample,status:"seated",seatNumber:4,seatVersion:2,loginRequired:true,expiresAt:lobby.viewUntil} : {status:"ok"});
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  stop.push(()=>{ act(()=>root.unmount()); access.forget(); sessionStorage.clear(); host.remove(); });
  await act(async()=>root.render(createElement(TournamentOrganizerPage,{user:undefined,tournamentId:scopeExample.tournamentId})));
  return {access,host,perform,root};
}

it.each(["replaced","login-required","operation-status","ticket","signed-out","deadline","logout","offline"] as const)(
  "separates director handoff from login loss during combined input (%s)",async path=>{
    const request=transport.perform;
    const {access,host,perform}=await combinedSeat();
    access.prepareInput(lobby.revision);
    await playingSeat(true)();
    const visible=()=>host.querySelector(".live-page:not([hidden]) .typing-stage");
    const original=visible();
    expect(original?.textContent).toContain("青空");
    const key=(key:string)=>act(()=>{ window.dispatchEvent(new KeyboardEvent("keydown",{key})); });
    key("a");
    const match={...matchExample,id:scopeExample.matchId,status:"open" as const,generation:scopeExample.generation,
      controlGeneration:1,phase:"playing" as const,version:1,closedAt:null,startDeadline:null,
      outcome:null,reason:null,publishedAt:null,result:null,openedAt:epoch};
    const read=vi.mocked(transport.management).mockResolvedValue({now:epoch,tournament:{...tournamentExample,
      id:scopeExample.tournamentId,name:"兼任大会",generation:1,listVersion:1,version:1,status:"active",
      createdAt:epoch,openedAt:epoch,endedAt:null,expiresAt:lobby.viewUntil,matchCount:1,currentMatch:match.id,matches:[match]}});
    const click=(name:string)=>act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent===name)!.click());
    await click("最新の状態を読み直す");
    perform.mockResolvedValueOnce({...scopeExample,status:"opened",controlGeneration:2});
    await click("進行を引き取る");
    const control=sockets[1];
    await act(async()=>{
      control.onopen?.();
      control.deliver({type:"state",sequence:1,now:epoch+performance.now(),view:{...lobby,role:"director",phase:"playing"}});
    });
    expect(host.textContent).toContain("この画面で進行中");
    expect(host.textContent).toContain("兼任大会");
    read.mockReturnValue(new Promise(()=>{}));
    let confirmLogin!:()=>void;
    const check=vi.mocked(transport.tournamentSession).mockClear().mockReturnValue(new Promise((resolve,reject)=>{
      confirmLogin=()=>path==="offline" ? reject(new TypeError("offline")) :
        resolve(path==="logout" ? {userId:null,sessionId:null} : {userId:"a",sessionId:"first"});
    }));
    if(path==="ticket"){
      vi.mocked(transport.live).mockResolvedValueOnce({status:"denied",reason:"login-required"});
      await act(async()=>{ control.close(); await vi.advanceTimersByTimeAsync(400); });
    }else if(path==="signed-out"){
      await act(async()=>control.deliver({type:"signed-out"}));
    }else{
      vi.stubGlobal("confirm",()=>true);
      const actions:string[]=[];
      vi.stubGlobal("fetch",async (_url:string,init:RequestInit)=>{
        actions.push(JSON.parse(String(init.body)).action);
        if(path==="operation-status" && actions.length===1) throw new TypeError("lost reply");
        return Response.json({status:"denied",reason:path==="replaced" ? path : "login-required"});
      });
      perform.mockImplementationOnce(request);
      await click("中止して閉室");
      if(path==="operation-status") await act(async()=>{ await vi.advanceTimersByTimeAsync(1000); });
      expect(actions).toEqual(path==="operation-status" ? ["close","operation-status"] : ["close"]);
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"close",role:"director"});
    }
    expect(host.textContent).not.toContain("この画面で進行中");
    expect(host.textContent).not.toContain("兼任大会");
    expect(check).toHaveBeenCalledOnce();
    const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
    if(path==="replaced") expect(visible()).toBe(original);
    else {
      expect(visible()).toBeNull();
      expect(access.turn.snapshot().suspended).toBe(true);
      key("x");
      if(path!=="deadline") await act(async()=>confirmLogin());
    }
    const blocked=path==="deadline" || path==="logout" || path==="offline";
    if(blocked){
      expect(visible()).toBeNull();
      if(path==="logout") expect(access.seat).toBeUndefined();
      if(path==="offline") expect(sockets[0].readyState).toBe(Channel.OPEN);
    }else{
      expect(host.textContent).not.toContain("この画面で進行中");
      expect(visible()).toBe(original);
      key("o");
    }
    vi.setSystemTime(epoch+60001);
    key("z");
    await act(async()=>{ await vi.advanceTimersByTimeAsync(200); });
    if(blocked) expect(send).not.toHaveBeenCalled();
    else {
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[{wordId:"one",correctKeys:2,missKeys:0}]});
    }
  });

it.each(["batched","pending"])("resumes combined input after same-account renewal with management %s",async path=>{
  const {access,host}=await combinedSeat();
  const {screenProof,inputProof}=access.prepareInput(lobby.revision)!;
  await playingSeat(true)();
  const visible=()=>host.querySelector(".live-page:not([hidden]) .typing-stage");
  const original=visible();
  expect(original?.textContent).toContain("青空");
  const stage=access.turn.snapshot().activeStage;
  expect(stage).toBeDefined();
  const key=(key:string)=>act(()=>{ window.dispatchEvent(new KeyboardEvent("keydown",{key})); });
  key("a");
  const read=vi.mocked(transport.management).mockClear();
  if(path==="pending") read.mockReturnValue(new Promise(()=>{}));
  else read.mockResolvedValue({now:epoch,tournament:{...tournamentExample,id:scopeExample.tournamentId,
    generation:1,listVersion:1,version:1,status:"active",createdAt:epoch,openedAt:epoch,endedAt:null,
    expiresAt:lobby.viewUntil,matchCount:0,currentMatch:null,matches:[]}});
  vi.mocked(transport.tournamentSession).mockResolvedValue({userId:"a",sessionId:"renewed"});
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain("元の選手席に戻る");
  expect(visible()).toBeNull();
  expect(read).toHaveBeenCalled();
  const heading=[...host.querySelectorAll("h2")].find(h=>h.textContent==="元の選手席に戻る");
  await act(async()=>heading!.closest("section")!.querySelector("button")!.click());
  expect(access.seat?.seatVersion).toBe(2);
  expect(visible()).toBeNull();
  key("x");
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1200); });
  await playingSeat(true)();
  expect(access.turn.snapshot().activeStage).toBe(stage);
  expect(visible()).toBe(original);
  key("o");
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  vi.setSystemTime(epoch+60001);
  key("z");
  await act(async()=>{ await vi.advanceTimersByTimeAsync(200); });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",seatVersion:2,screenProof,inputProof,
    wordLogs:[{wordId:"one",correctKeys:2,missKeys:0}]});
});

it.each(["same","other"])("guards active combined input during parent-first login (%s account)",async path=>{
  const {host,root,access,perform}=await combinedSeat();
  const show=(id:string|null)=>act(async()=>root.render(createElement(TournamentOrganizerPage,{
    user:id===null?null:{id} as AuthUser,tournamentId:scopeExample.tournamentId})));
  await show("a");
  const view:TournamentView={...lobby,roster:exchangeTeams(2).flatMap((team,i)=>[1,2].map(n=>{
    const seatNumber=i*2+n,self=seatNumber===4;
    return {seatNumber,name:String(seatNumber),team,confirmed:!self,connected:true,self,organizer:self};
  }))};
  await act(async()=>{
    sockets[0].onopen?.();
    sockets[0].deliver({type:"state",sequence:1,now:epoch,view});
    for(let i=0;i<3;i++) await sockets[0].pong();
  });
  await act(async()=>[...host.querySelectorAll("button")].find(b=>/名簿を確認して準備OK|この画面で準備する/.test(b.textContent!))!.click());
  const command=perform.mock.calls.at(-1)![0];
  if(command.action!=="confirm" || command.role!=="player") throw new Error("missing preparation");
  await playingSeat(true,2)();
  const stage=access.turn.snapshot().activeStage;
  expect(stage).toBeDefined();
  const visible=()=>host.querySelector(".live-page:not([hidden]) .typing-stage");
  const original=visible();
  expect(original?.textContent).toContain("青空");
  const key=(key:string)=>act(()=>{ window.dispatchEvent(new KeyboardEvent("keydown",{key})); });
  key("a");
  const same=path==="same";
  if(same){
    await show(null);
    expect(visible()).toBeNull();
  }
  const login=same?{userId:"a",sessionId:"first"}:{userId:"b",sessionId:"second"};
  let confirm!:()=>void;
  vi.mocked(transport.tournamentSession).mockResolvedValue(login).mockReturnValueOnce(new Promise(resolve=>{
    confirm=()=>resolve(login);
  }));
  await show(login.userId);
  expect(host.textContent).toContain("ログイン中のアカウントを確認");
  expect(visible()).toBeNull();
  expect(access.turn.snapshot().suspended).toBe(true);
  key("x");
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1200); confirm(); });
  if(!same){
    expect(host.textContent).not.toContain("青空");
    expect(access.turn.snapshot().run).toBeUndefined();
    expect(perform.mock.calls.some(([request])=>request.action==="return")).toBe(false);
    return;
  }
  expect(access.seat?.seatVersion).toBe(2);
  expect(visible()).toBeNull();
  await playingSeat(true)();
  expect(access.turn.snapshot().activeStage).toBe(stage);
  expect(visible()).toBe(original);
  key("o");
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  vi.setSystemTime(epoch+60001);
  key("z");
  await act(async()=>{ await vi.advanceTimersByTimeAsync(200); });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",seatVersion:2,screenProof:command.screenProof,
    inputProof:command.inputProof,wordLogs:[{wordId:"one",correctKeys:2,missKeys:0}]});
});

it.each(["total","wins","relay","multi","cup","series"] as const)(
  "accepts a fresh preparation on the same revision after combined history return (%s)",async mode=>{
    const {host,perform,access}=await combinedSeat();
    const count=mode==="multi"?3:2;
    const relay=mode==="relay" || mode==="multi";
    const frame=mode==="cup"?cupBreak("ready",true):mode==="series"?seriesBreak("ready"):
      relay?relayFrame("player"):lobby;
    const view:TournamentView={...frame,role:"player",
      match:mode==="cup" || mode==="series"?frame.match:{...matchExample,config:{
        mode:mode==="multi"?"relay":mode,teamSize:2,signupMinutes:5,...(count===3 && {teamCount:count})}},
      cup:frame.cup && {...frame.cup,me:"青"},
      series:frame.series && {...frame.series,me:"青"},
      roster:exchangeTeams(count).flatMap((team,i)=>[1,2].map(leg=>{
        const seatNumber=i*2+leg,self=seatNumber===4;
        return {seatNumber,name:self?"青":["緑","赤","白","青","黄","黒"][seatNumber-1],
          team:mode==="cup"?undefined:team,leg:relay?leg:undefined,confirmed:!self,connected:true,self,organizer:self};
      }))};
    const prepare=async()=>{
      const socket=sockets.at(-1)!;
      await act(async()=>{
        socket.onopen?.();
        socket.deliver({type:"state",sequence:1,now:epoch+performance.now(),view});
        for(let i=0;i<3;i++) await socket.pong();
      });
      const button=[...host.querySelectorAll("button")].find(b=>/名簿を確認して準備OK|この画面で準備する|もう一度準備する|次も参加する/.test(b.textContent!))!;
      expect(button.disabled).toBe(false);
      await act(async()=>button.click());
      const command=perform.mock.calls.at(-1)![0];
      if(command.action!=="confirm" || command.role!=="player") throw new Error("missing preparation");
      return command;
    };
    const first=await prepare();
    await act(async()=>restoreHistory());
    const next=await prepare();
    const startsAt=relay?view.race!.firstStartsAt+63000:epoch;
    const playing:TournamentView={...view,phase:"playing",
      race:view.race && {...view.race,leg:2},
      cup:view.cup && {...view.cup,current:{...view.cup.current!,answers:undefined}},
      roster:view.roster.map(row=>({...row,confirmed:true})),
      game:{roundId:"match",startsAt,endsAt:startsAt+60000,words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]}};
    await act(async()=>{
      sockets.at(-1)!.deliver({type:"state",sequence:2,now:epoch+performance.now(),view:playing});
    });
    if(relay) await act(async()=>{ await vi.advanceTimersByTimeAsync(4100); });
    expect(host.textContent).toContain("青空");
    expect(next.screenProof).not.toBe(first.screenProof);
    expect(next.inputProof).not.toBe(first.inputProof);
    expect(access.turn.snapshot().run).toBeUndefined();
    const send=vi.mocked(transport.live).mockResolvedValue({status:"scores",receipt:"accepted"});
    await act(async()=>{
      window.dispatchEvent(new KeyboardEvent("keydown",{key:"a"}));
      vi.setSystemTime(Date.now()+60000);
      window.dispatchEvent(new KeyboardEvent("keydown",{key:"o"}));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({action:"scores",screenProof:next.screenProof,
      inputProof:next.inputProof,wordLogs:[{wordId:"one",correctKeys:1}]});
  });

it.each(["missed start","unprepared"] as const)("never reuses combined preparation after history (%s)",async path=>{
  const {access,perform,host}=await combinedSeat();
  const original=access.prepareInput(lobby.revision)!;
  await confirmRoster();
  await act(async()=>restoreHistory());
  const command=perform.mock.calls[0][0];
  expect(command).toMatchObject({action:"return",returnProof:original.returnProof});
  expect(command).not.toHaveProperty("inputProof");
  if(path==="unprepared"){
    await act(async()=>{
      const socket=sockets.at(-1)!;
      socket.authenticate();
      for(let i=0;i<3;i++) await socket.pong();
    });
  }
  await playingSeat(true,path==="unprepared"?2:1)();
  expect(host.textContent).toContain("葵");
  expect(host.textContent).not.toContain("青空");
  expect(host.textContent).toContain("打鍵を再開できません");
});

it("rechecks the staged proof when history interrupts a combined seat waiting for release",async()=>{
  const {access,host,perform}=await combinedSeat();
  const proof=access.applicationProof;
  let refuse!:()=>void;
  perform.mockReturnValueOnce(new Promise(done=>{ refuse=()=>done({status:"denied",reason:"expired"}); }))
    .mockResolvedValueOnce({status:"denied",reason:"invalid"});
  await act(async()=>restoreHistory());
  expect(host.textContent).toContain("選手席への復帰待ち");
  expect(sockets).toHaveLength(1);
  const [first,signal]=perform.mock.calls[0];
  if(first.action!=="return") throw new Error("missing return");
  await act(async()=>{
    restoreHistory();
    refuse();
    await Promise.resolve();
  });
  expect(signal.aborted).toBe(true);
  expect(perform.mock.calls[1][0]).toMatchObject({action:"return-status",returnProof:first.nextReturnProof});
  expect(perform.mock.calls[2][0]).toMatchObject({action:"return",returnProof:proof});
  expect(sockets).toHaveLength(2);
  expect(sockets[0].readyState).toBe(3);
  expect(vi.mocked(transport.live).mock.calls.at(-1)![0]).not.toMatchObject({screenProof:first.screenProof});
});

it("waits for login verification after a combined return and queries the same operation on retry",async()=>{
  const {host,perform}=await combinedSeat();
  const reply={...scopeExample,status:"seated" as const,seatNumber:4,seatVersion:2,loginRequired:true,expiresAt:lobby.viewUntil};
  perform.mockResolvedValue(reply);
  vi.mocked(transport.tournamentSession).mockResolvedValueOnce({userId:"a",sessionId:"first"}).mockRejectedValueOnce(new Error());
  await act(async()=>restoreHistory());
  expect(sockets).toHaveLength(1);
  expect(host.textContent).toContain("ログイン状態を確認できません");
  expect(SeatAccess.restore(Date.now(),scopeExample.tournamentId)).toBeDefined();
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  expect(perform.mock.calls[1][0]).toEqual({...perform.mock.calls[0][0],action:"return-status"});
  expect(sockets).toHaveLength(2);
});

it.each(["blocked","expired"])("cannot reuse a combined seat without reloadable storage (%s)",async path=>{
  if(path==="blocked") vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{ throw new Error(); });
  const {access,perform}=await combinedSeat();
  expect(access.canReload).toBe(path!=="blocked");
  expect(access.prepareInput(lobby.revision)).toBeDefined();
  if(path==="expired") vi.setSystemTime(lobby.viewUntil);
  await act(async()=>restoreHistory());
  expect(access.seat).toBeUndefined();
  expect(perform).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(1);
  expect(sockets[0].readyState).toBe(3);
});

it("keeps combined input on a login poll but never transfers it across history restoration",async()=>{
  const {access,host}=await combinedSeat();
  expect(access.prepareInput(lobby.revision)).toBeTruthy();
  const play=playingSeat(true);
  await play();
  const run=access.turn.snapshot().run;
  expect(run).toBeDefined();
  const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(true);
  await act(async()=>{ document.dispatchEvent(new Event("visibilitychange")); });
  hidden.mockRestore();
  await act(async()=>{ document.dispatchEvent(new Event("visibilitychange")); });
  expect(access.turn.snapshot().run).toBe(run);
  expect(sockets).toHaveLength(1);
  await act(async()=>restoreHistory());
  expect(sockets).toHaveLength(2);
  await play();
  expect(access.turn.snapshot().run).toBeUndefined();
  expect(host.textContent).toContain("葵");
  expect(host.textContent).not.toContain("青空");
});

it("retains the active input on socket reconnect but never restarts it on a restored screen",async()=>{
  const restore=vi.spyOn(SeatAccess,"restore");
  const {host,reply}=await joinRestored(false);
  const original=restore.mock.results[0].value as SeatAccess;
  expect(original.prepareInput(lobby.revision)).toBeTruthy();
  const play=playingSeat(false);
  await play();
  const run=original.turn.snapshot().run;
  expect(run).toBeDefined();
  await act(async()=>{
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(400);
  });
  await play();
  expect(sockets).toHaveLength(2);
  expect(transport.perform).toHaveBeenCalledTimes(1);
  expect(original.turn.snapshot().run).toBe(run);
  vi.mocked(transport.perform).mockResolvedValueOnce({...reply,seatVersion:3});
  await act(async()=>restoreHistory());
  await play();
  expect(sockets).toHaveLength(3);
  const restored=restore.mock.results[1].value as SeatAccess;
  expect(restored.turn).not.toBe(original.turn);
  expect(restored.turn.snapshot().run).toBeUndefined();
  expect(host.textContent).toContain("葵");
  expect(host.textContent).not.toContain("青空");
  expect(host.textContent).not.toContain("準備する");
  expect(transport.perform).toHaveBeenCalledTimes(2);
});

it("does not reconnect an expired guest",async()=>{
  const {host,publish}=await joinRestored(false);
  await publish();
  vi.setSystemTime(Date.now()+61000);
  await act(async()=>restoreHistory());
  expect(host.textContent).not.toContain("個人番付");
  expect(host.textContent).toContain("招待リンク");
  expect(transport.perform).toHaveBeenCalledTimes(1);
  expect(sockets).toHaveLength(1);
  expect(sockets[0].readyState).toBe(3);
});

it("uses only the guest saved for the new invitation after a history transition",async()=>{
  const {host,reply,publish}=await joinRestored(false);
  await publish();
  const scope={...scopeExample,matchId:crypto.randomUUID()};
  const next=SeatAccess.issue(scope,false,reply.expiresAt,crypto.randomUUID());
  expect(next.seated({...reply,...scope},{userId:null,sessionId:null})).toBe(true);
  vi.mocked(transport.perform).mockResolvedValueOnce({...reply,...scope,seatVersion:2});
  await act(async()=>restoreHistory());
  expect(host.textContent).not.toContain("個人番付");
  expect(vi.mocked(transport.perform).mock.calls.at(-1)![0]).toMatchObject(scope);
  expect(vi.mocked(transport.live).mock.calls.at(-1)![0]).toMatchObject({...scope,seatVersion:2});
  expect(sockets).toHaveLength(2);
});

it.each([true,false])("checks restored history independently of an old logout (required=%s)",async required=>{
  const {host,show,publish,login}=await joinRestored(required,null);
  await publish();
  await act(async()=>{ window.dispatchEvent(new Event("pagehide")); });
  expect(host.textContent).not.toContain("個人番付");
  await act(async()=>{ window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})); });
  expect(sockets).toHaveLength(2);
  await publish();
  expect(host.textContent).toContain("個人番付");
  await show("b");
  expect(host.textContent!.includes("個人番付")).toBe(!required);
  if(!required) expect(login).not.toHaveBeenCalled();
});

it.each([player,director])("counts sleep from $role authentication through stale sync and accepts a renewed deadline",async access=>{
  const {socket,links}=await open(access);
  socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  const wall=Date.now();
  vi.setSystemTime(wall+1900);
  await vi.advanceTimersByTimeAsync(100);
  const view=publication(access.role);
  next.deliver({type:"state",sequence:1,now:epoch,view});
  expect(links.at(-1)?.view).toBeUndefined();
  vi.setSystemTime(wall);
  next.deliver({type:"state",sequence:2,now:epoch+100,view});
  expect(links.some(link=>link.view?.result)).toBe(false);
  expect(next.sent.filter(m=>m.type==="sync")).toHaveLength(1);
  next.deliver({type:"state",sequence:3,now:epoch+2000,view:{...view,closesAt:epoch+3000}});
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
});

it.each([false,true])("recovers a provisional publication after tighter probes confirm the same deadline (sync=%s)",async sync=>{
  const links:Link[]=[];
  stop.push(connect(player,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(600);
  const view=publication("player");
  if(sync) {
    socket.deliver({type:"state",sequence:1,now:epoch+600,view:lobby});
    links.at(-1)?.refresh?.();
  }
  socket.deliver({type:"state",sequence:sync?2:1,now:epoch+600,view});
  expect(links.at(-1)?.view).toBeUndefined();
  for(let i=0;i<3;i++) await socket.pong();
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
});

it("counts partial sleep once and keeps the remaining time through a rollback",async()=>{
  const {socket,links}=await open();
  for(let i=0;i<3;i++) await socket.pong();
  const wall=Date.now();
  vi.setSystemTime(wall+700);
  const view=publication("player");
  socket.deliver({type:"state",sequence:2,now:epoch+715,view});
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
  vi.setSystemTime(wall);
  await vi.advanceTimersByTimeAsync(284);
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
  await vi.advanceTimersByTimeAsync(1);
  expect(links.at(-1)?.view).toBeUndefined();
});

it.each(["pong","duplicate","sync"] as const)("expires the current result during initial measurements on %s",async event=>{
  const {socket,links}=await open();
  const view=publication("player");
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
  if(event==="sync") links.at(-1)?.refresh?.();
  vi.setSystemTime(Date.now()+1000);
  if(event==="pong") await socket.pong();
  else socket.deliver({type:"state",sequence:event==="duplicate"?2:3,now:epoch,view});
  expect(links.at(-1)?.view).toBeUndefined();
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
});

it("keeps the original frame invalid across reset and uses only the new authentication for a fresh grant",async()=>{
  const {socket,links}=await open();
  const view=publication("player");
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  const retained=links.at(-1)!;
  expect(retained.expired?.()).toBe(false);
  vi.setSystemTime(Date.now()+2000);
  expect(retained.expired?.()).toBe(true);
  socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  next.deliver({type:"state",sequence:1,now:epoch+400,view});
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
  expect(retained.expired?.()).toBe(true);
});

it.each(["frame","timer","queued sync","at cutoff","after cutoff"] as const)("removes results before React drains queued updates (%s)",async event=>{
  const frames=new Map<number,FrameRequestCallback>();
  let id=0;
  vi.spyOn(window,"requestAnimationFrame").mockImplementation(callback=>{
    frames.set(++id,callback);
    return id;
  });
  vi.spyOn(window,"cancelAnimationFrame").mockImplementation(key=>{ frames.delete(key); });
  const frame=()=>{
    const callbacks=[...frames.values()];
    frames.clear();
    for(const callback of callbacks) callback(performance.now());
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.push(()=>act(()=>root.unmount()));
  let renders=0;
  function Screen(){
    renders++;
    return useRoom(director,vi.fn())?.view?.result ? "発表済み" : "";
  }
  await act(async()=>root.render(createElement(Screen)));
  const socket=sockets.at(-1)!;
  const view=publication("director");
  await act(async()=>{
    socket.onopen?.();
    socket.deliver({type:"state",sequence:1,now:epoch,view});
  });
  const count=renders;
  const wall=Date.now();
  if(event==="timer") act(()=>vi.advanceTimersByTime(999));
  else {
    vi.setSystemTime(wall+999);
    act(frame);
  }
  expect(host.textContent).toBe("発表済み");
  expect(renders).toBe(count);
  act(()=>{
    if(event==="timer") vi.advanceTimersByTime(1);
    else {
      if(event==="queued sync") socket.deliver({type:"state",sequence:3,now:epoch+999,view});
      const elapsed=event==="frame"?8000:event==="after cutoff"?1001:1000;
      vi.setSystemTime(wall+elapsed);
      frame();
    }
    expect(frames.size).toBe(0);
    // Read before act drains batched React updates.
    expect(host.textContent).toBe("");
  });
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
});

it.each([1,2])("blocks publication %i when the deadline passes between render and layout",async sequence=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.push(()=>act(()=>root.unmount()));
  let advance=false;
  function Screen(){
    useLayoutEffect(()=>{
      if(advance) {
        advance=false;
        vi.setSystemTime(Date.now()+1000);
      }
    });
    return useRoom(director,vi.fn())?.view?.result ? "発表済み" : "";
  }
  await act(async()=>root.render(createElement(Screen)));
  const socket=sockets.at(-1)!;
  const view=publication("director");
  socket.onopen?.();
  if(sequence===2){
    act(()=>socket.deliver({type:"state",sequence:1,now:epoch,view}));
    expect(host.textContent).toBe("発表済み");
  }
  advance=true;
  act(()=>socket.deliver({type:"state",sequence,now:epoch,view}));
  expect(host.textContent).toBe("");
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
});

it.each(["render","focus","frame"] as const)("checks a retained publication on %s after sleep",async event=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.push(()=>act(()=>root.unmount()));
  function Screen() {
    return useRoom(director,vi.fn())?.view?.result ? "発表済み" : "";
  }
  await act(async()=>root.render(createElement(Screen)));
  const socket=sockets.at(-1)!;
  const view=publication("director");
  await act(async()=>{
    socket.authenticate("director");
    for(let i=0;i<3;i++) await socket.pong();
    socket.deliver({type:"state",sequence:2,now:epoch+15,view});
  });
  expect(host.textContent).toBe("発表済み");
  const wall=Date.now();
  vi.setSystemTime(wall+1000);
  act(()=>{
    if(event==="render") root.render(createElement(Screen));
    else if(event==="focus") window.dispatchEvent(new Event("focus"));
    else vi.advanceTimersToNextFrame();
  });
  expect(host.textContent).toBe("");
  vi.setSystemTime(wall);
  act(()=>socket.deliver({type:"state",sequence:3,now:epoch+20,view}));
  expect(host.textContent).toBe("");
});

it.each([player,director])("hides a published $role result at the deadline, ignores a stale sync and permits a verified extension",async credentials=>{
  const {socket,links}=await open(credentials);
  for(let i=0;i<3;i++) await socket.pong();
  const end=epoch+1000;
  const view: TournamentView={...lobby,role:credentials.role,phase:"published",closesAt:end,result:resultExample};
  socket.deliver({type:"state",sequence:2,now:epoch+performance.now(),view});
  expect(links.at(-1)?.view?.result).toEqual(resultExample);
  await vi.advanceTimersByTimeAsync(1000-performance.now());
  expect(links.at(-1)?.view).toBeUndefined();
  expect(links.at(-1)?.reconnecting).toBe(true);
  const count=links.length;
  const syncs=()=>socket.sent.filter(m=>m.type==="sync").length;
  expect(syncs()).toBe(1);
  for(const sequence of [2,3,4]) {
    socket.deliver({type:"state",sequence,now:end-1,view});
    expect(links.length).toBe(count);
    expect(syncs()).toBe(1);
  }
  const current={...view,closesAt:end+10000};
  socket.deliver({type:"state",sequence:5,now:end,view:current});
  expect(links.at(-1)?.view).toEqual(current);
  await vi.advanceTimersByTimeAsync(500);
  expect(links.at(-1)?.reconnecting).toBe(false);
});

it("does not reveal a result received after the deadline while already synchronizing",async()=>{
  const {socket,links}=await open();
  for(let i=0;i<3;i++) await socket.pong();
  links.at(-1)?.refresh?.();
  await vi.advanceTimersByTimeAsync(1000);
  const view: TournamentView={...lobby,phase:"published",closesAt:epoch+900,result:resultExample};
  socket.deliver({type:"state",sequence:2,now:epoch+880,view});
  expect(links.some(link=>link.view?.result)).toBe(false);
  await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-1000);
  expect(socket.readyState).toBe(3);
});

it.each([false,true])("cancels the handshake timeout after an expired first publication (extended=%s)",async extended=>{
  const {socket,links,disconnect}=await open();
  socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const restored=sockets.at(-1)!;
  restored.onopen?.();
  await vi.advanceTimersByTimeAsync(125);
  restored.deliver({type:"state",sequence:1,now:epoch,view:{
    ...lobby,phase:"published",closesAt:epoch+100,result:resultExample,
  }});
  expect(restored.sent.some(m=>m.type==="sync")).toBe(true);
  expect(links.at(-1)?.view).toBeUndefined();
  if (extended) {
    // A returning director has renewed the room deadline. A stale timer
    // from the handshake must not disconnect a recovered, responsive seat.
    restored.deliver({type:"state",sequence:2,now:epoch+performance.now(),view:{
      ...lobby,phase:"published",result:resultExample,
    }});
    for(let i=0;i<3;i++) await restored.pong();
    for(let i=0;i<2;i++) {
      await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT);
      await restored.pong();
    }
    expect(restored.readyState).toBe(Channel.OPEN);
    expect(links.at(-1)?.view?.result).toEqual(resultExample);
  }
  disconnect();
  expect(vi.getTimerCount()).toBe(0);
});

it("offers only preparation to an eligible cup seat returning after the deadline", () => {
  const render = (answer: "preparing" | "declined" | "ready", replyClosed?: true) => {
    const view: TournamentView = {
      ...lobby, phase: "break",
      cup: {
        size: 4, replySeconds: 30, signupMinutes: 60, me: "青", rounds: [], players: [],
        current: { number: 2, slots: ["青", "白", null, null], answers: [answer, "ready", null, null],
          replyBy: epoch, replyClosed },
      },
    };
    return renderToStaticMarkup(createElement(CupReply, { view, busy: false, prepare: vi.fn(), decline: vi.fn() }));
  };
  expect(render("preparing")).toContain("次も参加する");
  expect(render("preparing")).toContain("辞退する");
  expect(render("preparing", true)).toContain("もう一度準備する");
  expect(render("preparing", true)).toContain("運営者が「第2回を始める」を押す前に");
  expect(render("preparing", true)).not.toContain("辞退する");
  expect(render("declined", true)).not.toContain("<button");
  expect(render("ready", true)).not.toContain("<button");
});

function relayFrame(role: "player"|"director", leg=2):TournamentView {
  return {...lobby,role,phase:"playing",match:{...matchExample,config:{mode:"relay",teamSize:2,signupMinutes:5}},
    roster:[{seatNumber:4,name:"葵",team:"blue",leg,confirmed:true,connected:true,self:role==="player",organizer:true}],
    race:{leg:1,firstStartsAt:epoch-59000,watch:{
      board:{phase:"live",leg:1,second:58,values:{blue:120,white:50}},results:[],
      rows:[{number:1,leg:1,name:"楓",team:"blue",status:"accepted",score:120}]}}};
}

function relayMarkup(link:Link,rowsOnly=false) {
  return renderToStaticMarkup(createElement(RunningRelay,{link,rowsOnly}));
}

it.each([
  ["player",false], ["director",false], ["player",true], ["director",true],
] as const)("counts sleep before the first %s state (reconnect=%s)",async(role,reconnect)=>{
  const access=role==="player"?player:director;
  const links:Link[]=[];
  stop.push(connect(access,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const view=relayFrame(access.role);
  if(reconnect) {
    sockets.at(-1)!.authenticate(access.role);
    sockets.at(-1)!.close();
    await vi.advanceTimersByTimeAsync(400);
  }
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  const now=epoch+performance.now();
  const wall=Date.now();
  vi.setSystemTime(wall+1950);
  await vi.advanceTimersByTimeAsync(50);
  socket.deliver({type:"state",sequence:1,now,view});
  const first=links.at(-1)!;
  expect(first.view?.race).toBeDefined();
  expect(first.view?.race?.watch).toBeUndefined();
  expect(first.clock.now()).toBeLessThan(now+1000);
  vi.setSystemTime(wall);
  for(let i=0;i<3;i++) {
    await vi.advanceTimersByTimeAsync(5);
    socket.deliver({type:"pong",sent:socket.pings.at(-1)!.sent,now:now+55+i*5});
  }
  socket.deliver({type:"state",sequence:2,now:now+70,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  expect(relayMarkup({...first,view})).toBe("");
  expect(relayMarkup({...first,view},true)).toBe("");
  const race={...view.race!,leg:2};
  socket.deliver({type:"state",sequence:3,now:now+2000,view:{...view,race:{...race,absent:true}}});
  expect(relayMarkup(links.at(-1)!)).toContain("個人得点表");
  socket.deliver({type:"state",sequence:4,now:now+64000,view:{...view,race}});
  expect(relayMarkup(links.at(-1)!)).toContain("速報");
});

it.each([player,director])("hides a retained $role frame during reset without expiring it early",async access=>{
  const {socket,links}=await open(access);
  const view=relayFrame(access.role);
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  const retained=links.at(-1)!;
  expect(relayMarkup(retained)).toContain("速報");
  socket.close();
  expect(relayMarkup(retained)).toBe("");
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  next.deliver({type:"state",sequence:1,now:epoch+400,view});
  expect(relayMarkup(links.at(-1)!)).toContain("個人得点表");
  vi.setSystemTime(Date.now()+700);
  expect(relayMarkup(retained,true)).toBe("");
  next.close();
  await vi.advanceTimersByTimeAsync(400);
  const last=sockets.at(-1)!;
  last.onopen?.();
  last.deliver({type:"state",sequence:1,now:epoch+800,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
});

it("recovers a still valid watch after a slow reconnect handshake",async()=>{
  const {socket,links}=await open();
  const view=relayFrame("player");
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  expect(relayMarkup(links.at(-1)!)).toContain("速報");
  socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  await vi.advanceTimersByTimeAsync(350);
  next.deliver({type:"state",sequence:1,now:epoch+750,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  for(let i=0;i<3;i++) await next.pong();
  expect(relayMarkup(links.at(-1)!)).toContain("速報");
  await vi.advanceTimersByTimeAsync(235);
  expect(relayMarkup(links.at(-1)!)).toBe("");
});

it("keeps an expiry observed during reset even if wall time rolls back",async()=>{
  const {socket,links}=await open();
  const view=relayFrame("player");
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  const retained=links.at(-1)!;
  expect(relayMarkup(retained)).toContain("速報");
  socket.close();
  const wall=Date.now();
  vi.setSystemTime(wall+2000);
  expect(relayMarkup(retained)).toBe("");
  vi.setSystemTime(wall);
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  next.deliver({type:"state",sequence:1,now:epoch+400,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
});

it("counts sleep during a delayed probe before the first watch",async()=>{
  const {socket,links}=await open();
  const sent=socket.pings[0].sent;
  await vi.advanceTimersByTimeAsync(260);
  vi.setSystemTime(Date.now()+2000);
  socket.deliver({type:"pong",sent,now:epoch+5});
  socket.deliver({type:"state",sequence:2,now:epoch+10,view:relayFrame("player")});
  expect(links.at(-1)?.view?.race).toBeDefined();
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
});

it.each([
  ["director",2,false,"frame"],
  ["player",3,false,"frame"],
  ["player",2,true,"frame"],
  ["director",3,true,"visibilitychange"],
  ["player",3,true,"pageshow"],
  ["director",2,false,"render"],
] as const)("checks stale %s watch (%i teams, rowsOnly=%s) on %s", (role,teamCount,rowsOnly,event)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  const view=relayFrame(role);
  view.match.config={mode:"relay",teamSize:2,teamCount,signupMinutes:5};
  const race=view.race!;
  const teams=exchangeTeams(teamCount);
  race.watch!.board.values=mapTeams(teams,()=>120);
  if(teamCount===3) race.watch!.board.multi={seconds:mapTeams(teams,()=>58),excluded:{}};
  // Hold the received link fixed so neither the socket nor its expiry timer can help.
  const link={view,clock,reconnecting:false};
  const host=document.createElement("div");
  const root=createRoot(host);
  const render=(current=view)=>act(()=>root.render(createElement(RunningRelay,{link:{...link,view:current},rowsOnly})));
  try {
    vi.advanceTimersByTime(999);
    render();
    expect(host.textContent).toContain("個人得点表");
    expect(host.textContent!.includes("速報")).toBe(!rowsOnly);
    if(teamCount===3 && !rowsOnly) expect(host.textContent).toContain("赤");
    act(()=>vi.advanceTimersByTime(1));
    if(event==="frame") act(()=>vi.advanceTimersToNextFrame());
    else if(event==="render") render();
    else act(()=>{ (event==="pageshow"?window:document).dispatchEvent(new Event(event)); });
    expect(host.textContent).toBe("");
    render({...view,roster:view.roster.map(r=>({...r,self:false,organizer:false}))});
    expect(host.textContent).toContain("個人得点表");
    render({...view,race:{...race,leg:2,absent:true}});
    expect(host.textContent).toContain("個人得点表");
    act(()=>vi.advanceTimersByTime(63010));
    render({...view,race:{...race,leg:2}});
    expect(host.textContent).toContain("個人得点表");
  } finally {
    act(()=>root.unmount());
  }
});

it.each([
  ["player","frame"], ["director","focus"], ["player","render"], ["director","frame"],
] as const)("expires the %s watch on %s after sleep with a paused performance clock",async(role,event)=>{
  const access=role==="player"?player:director;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const {socket,links}=await open(access);
  for(let i=0;i<3;i++) await socket.pong();
  const view=relayFrame(access.role);
  socket.deliver({type:"state",sequence:2,now:epoch+15,view});
  const link=links.at(-1)!;
  const host=document.createElement("div");
  const root=createRoot(host);
  const render=()=>act(()=>root.render(createElement(RunningRelay,{link})));
  try {
    render();
    expect(host.textContent).toContain("速報");
    expect(host.textContent).toContain("個人得点表");
    const wall=Date.now();
    const measured=link.clock.now();
    vi.setSystemTime(wall+(event==="frame"?1100:70000));
    if(event==="frame") act(()=>vi.advanceTimersToNextFrame());
    else if(event==="focus") act(()=>{ window.dispatchEvent(new Event("focus")); });
    else render();
    expect(host.textContent).toBe("");
    expect(links.at(-1)).toBe(link);
    expect(link.clock.now()-measured).toBeLessThan(20);
    vi.setSystemTime(wall);
    render();
    expect(host.textContent).toBe("");
    socket.deliver({type:"state",sequence:3,now:epoch+20,view});
    expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
    const race={...view.race!,leg:2};
    socket.deliver({type:"state",sequence:4,now:epoch+63999,view:{...view,race}});
    expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
    socket.deliver({type:"state",sequence:5,now:epoch+64000,view:{...view,race}});
    expect(links.at(-1)?.view?.race?.watch).toBeDefined();
  } finally {
    act(()=>root.unmount());
  }
});

it.each([player,director])("drops even the last visible watch at handoff without waiting for sync ($role)",async access=>{
  const {socket,links}=await open(access);
  await socket.pong();
  await socket.pong();
  await socket.pong();
  const view=relayFrame(access.role);
  socket.deliver({type:"state",sequence:2,now:epoch+15,view});
  await vi.advanceTimersByTimeAsync(983);
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
  await vi.advanceTimersByTimeAsync(2);
  expect(links.at(-1)?.view?.race).toBeDefined();
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  socket.deliver({type:"state",sequence:3,now:epoch+990,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(0);
  socket.deliver({type:"state",sequence:4,now:epoch+1000,view:{...view,race:{...view.race!,leg:2,absent:true}}});
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
});

it("unmounts the director's board and table on the local timer and rejects a stale sync",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  function Screen() {
    const link=useRoom(director,vi.fn());
    return link && createElement(RunningRelay,{link});
  }
  try {
    await act(async()=>root.render(createElement(Screen)));
    const socket=sockets.at(-1)!;
    const view=relayFrame("director");
    await act(async()=>{
      socket.onopen?.();
      socket.deliver({type:"state",sequence:1,now:epoch,view});
      for(let i=0;i<3;i++) await socket.pong();
    });
    expect(host.textContent).toContain("速報");
    expect(host.textContent).toContain("個人得点表");
    act(()=>vi.advanceTimersByTime(985));
    expect(host.textContent).toBe("");
    act(()=>socket.deliver({type:"state",sequence:3,now:epoch+990,view}));
    expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
    act(()=>socket.deliver({type:"state",sequence:3,now:epoch+990,view}));
    expect(host.textContent).toBe("");
    act(()=>vi.advanceTimersByTime(600));
    expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
    act(()=>socket.deliver({type:"state",sequence:4,now:epoch+1600,view:{...view,race:{...view.race!,leg:2,absent:true}}}));
    expect(host.textContent).toContain("速報");
  } finally {
    act(()=>root.unmount());
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("filters the delayed first frame before sampling, without hiding other runners or a dedicated director",async()=>{
  const links:Link[]=[];
  stop.push(connect(director,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(1100);
  const view=relayFrame("director");
  socket.deliver({type:"state",sequence:1,now:epoch+950,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  socket.deliver({type:"state",sequence:2,now:epoch+1100,view:{...view,roster:[]}});
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
  const next=relayFrame("director",1);
  socket.deliver({type:"state",sequence:3,now:epoch+1100,view:{...next,race:{...next.race!,leg:2}}});
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
  socket.deliver({type:"state",sequence:4,now:epoch+1100,view:{...view,race:{...view.race!,firstStartsAt:epoch}}});
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
});

it("keeps a withdrawn or failed runner off the board until the room confirms time-up",async()=>{
  const {socket,links}=await open();
  const view=relayFrame("player");
  const race={...view.race!,leg:2};
  const game={roundId:"second",startsAt:epoch+4000,endsAt:epoch+64000,receipt:"withdrawn" as const};
  socket.deliver({type:"state",sequence:2,now:game.endsAt-1,view:{...view,race,game}});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  socket.deliver({type:"state",sequence:3,now:game.endsAt-1,view:{...view,race}});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  socket.deliver({type:"state",sequence:4,now:game.endsAt,view:{...view,race}});
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
});

it("uses tighter samples if a slow handshake only provisionally overlapped the handoff",async()=>{
  const links:Link[]=[];
  stop.push(connect(player,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets.at(-1)!;
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(600);
  const view=relayFrame("player");
  socket.deliver({type:"state",sequence:1,now:epoch+600,view});
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
  for(let i=0;i<3;i++) await socket.pong();
  expect(links.at(-1)?.view?.race?.watch).toBeDefined();
  await vi.advanceTimersByTimeAsync(385);
  expect(links.at(-1)?.view?.race?.watch).toBeUndefined();
});

it.each(["sleep","adjust","receipt","pending","rounding","rollback","twice","revoked","words"] as const)(
  "uses a fresh sample before scheduling a countdown after a clock change (%s)",async scenario=>{
    const seat={...player,inputProof:"input"};
    const turn=new Turn();
    turn.requestPreparation(seat,lobby.revision);
    stop.push(()=>turn.clear());
    const {socket,links}=await open(seat);
    for(let i=0;i<3;i++) await socket.pong();
    if(scenario==="pending") await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-performance.now());
    const old=socket.pings.at(-1)!.sent;
    const count=socket.pings.length;
    const sentAt=performance.now();
    const startsAt=epoch+sentAt+4000;
    const game={roundId:"match",startsAt,endsAt:startsAt+60000,
      words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
    const view:TournamentView={...lobby,phase:"playing",game,roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
    vi.setSystemTime(Date.now()+(scenario==="rounding"?1:5000));
    socket.deliver({type:"state",sequence:2,now:epoch+sentAt,view});
    const frame=links.at(-1)!;
    const sync=()=>turn.sync(seat,links.at(-1)!,vi.fn());
    sync();
    if(scenario==="rounding"){
      expect(turn.snapshot().run!.startMs).toBeCloseTo(sentAt+4000,0);
      expect(socket.pings).toHaveLength(count);
      return;
    }
    expect(turn.snapshot()).toEqual({});
    sync();
    if(scenario==="pending"){
      socket.deliver({type:"pong",sent:old,now:epoch+sentAt});
      sync();
      expect(turn.snapshot()).toEqual({});
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(socket.pings).toHaveLength(count+1);
    if(scenario==="receipt") socket.deliver({type:"state",sequence:3,now:epoch+sentAt+5000,
      view:{...view,game:{...game,receipt:"accepted"}}});
    if(scenario==="revoked" || scenario==="words"){
      socket.deliver({type:"state",sequence:3,now:epoch+sentAt+5000,view:{...view,
        roster:[{...view.roster[0],confirmed:scenario!=="revoked"}],
        game:{...game,words:[{id:"two",display:"空",reading:"そら"}]}}});
      sync();
      expect(turn.snapshot()).toEqual({});
      expect(socket.pings).toHaveLength(count+1);
    }
    if(scenario==="rollback" || scenario==="twice"){
      const first=socket.pings.at(-1)!.sent;
      await vi.advanceTimersByTimeAsync(5);
      vi.setSystemTime(Date.now()+(scenario==="rollback"?-5000:2000));
      socket.deliver({type:"pong",sent:first,now:epoch+sentAt+5000});
      sync();
      expect(turn.snapshot()).toEqual({});
      expect(socket.pings).toHaveLength(count+2);
    }
    const sent=socket.pings.at(-1)!.sent;
    await vi.advanceTimersByTimeAsync(5);
    const pause=scenario==="adjust"?0:scenario==="twice"?7000:5000;
    socket.deliver({type:"pong",sent,now:epoch+performance.now()+pause});
    expect(links.at(-1)).not.toBe(frame);
    if(frame.expired?.()) turn.sync(seat,frame,vi.fn());
    expect(turn.snapshot().run).toBeUndefined();
    sync();
    if(scenario==="receipt"){
      expect(turn.snapshot().notice).toContain("提出を受け付けました");
      return;
    }
    if(scenario==="revoked"){
      expect(turn.snapshot()).toEqual({});
      return;
    }
    const run=turn.snapshot().run!;
    expect(run.words[0].id).toBe(scenario==="words"?"two":"one");
    expect(run.startMs).toBeCloseTo(sentAt+4000-pause,0);
    sync();
    expect(turn.snapshot().run).toBe(run);
  });

it.each([false,true])("holds a start across sleep during initial probes (reconnected=%s)",async reconnected=>{
  const {turn,reply,socket}=await pausedGame(126710,true,reconnected);
  await reply(62760);
  await reply(62860);
  await reply(62960,100,5000);
  expect(turn.snapshot()).toEqual({});
  expect(socket.pings).toHaveLength(4);
  await reply(68015,5);
  expect(turn.snapshot().run!.startMs).toBeCloseTo(61710,0);
});

async function pausedGame(end:number, prepared=true, reconnected=false) {
  await vi.advanceTimersByTimeAsync(reconnected?62275:62690);
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  if(prepared) turn.requestPreparation(seat,lobby.revision);
  stop.push(()=>turn.clear());
  stop.push(connect(seat,link=>turn.sync(seat,link,vi.fn()),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  if(reconnected){
    sockets[0].authenticate("player");
    for(let i=0;i<3;i++) await sockets[0].pong();
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(400);
  }
  const socket=sockets.at(-1)!;
  vi.setSystemTime(epoch+62690+86400000);
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(20);
  const game={roundId:"match",startsAt:epoch+end-60000,endsAt:epoch+end,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const view:TournamentView={...lobby,phase:"playing",game,roster:[
    {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:1,now:epoch+62700,view});
  const reply=async (stamp:number, delay=100, sleep=0)=>{
    const {sent}=socket.pings.at(-1)!;
    await vi.advanceTimersByTimeAsync(delay);
    vi.setSystemTime(Date.now()+sleep);
    socket.deliver({type:"pong",sent,now:epoch+stamp});
  };
  return {turn,socket,view,reply};
}

it.each([0,1,2])("counts sleep before processing pong %i despite a tighter old bound",async index=>{
  const {turn,reply,socket}=await pausedGame(63210);
  for(let i=0;i<3;i++) await reply(62760+i*100+(i>index?300:0),100,i===index?300:0);
  expect(turn.snapshot().run).toBeUndefined();
  if(index===2){
    expect(socket.pings).toHaveLength(4);
    await reply(63312,5);
  }
  expect(turn.snapshot().notice).toContain("間に合いません");
});

it.each([64000,64019])("checks a stopped monotonic clock against the room cutoff %i",async end=>{
  const {turn,reply,socket}=await pausedGame(end);
  vi.setSystemTime(Date.now()+1000);
  for(const stamp of [63760,63860,63960]) await reply(stamp);
  expect(turn.snapshot().run).toBeUndefined();
  if(end===64000){
    await reply(64012,5);
    expect(turn.snapshot().notice).toContain("間に合いません");
  }else{
    expect(socket.pings).toHaveLength(4);
    await reply(64012,5);
    const run=turn.snapshot().run!;
    expect(run.startMs+60000-performance.now()).toBeCloseTo(2,0);
  }
});

it.each([false,true])("rechecks the same frame after an apparent pause (prepared=%s)",async prepared=>{
  const {turn,reply,socket,view}=await pausedGame(63210,prepared);
  await reply(62760);
  await reply(62860);
  await reply(62960,100,300);
  expect(turn.snapshot().run).toBeUndefined();
  socket.deliver({type:"state",sequence:1,now:epoch+63010,view:{...view,phase:"saving"}});
  socket.deliver({type:"pong",sent:62710,now:epoch+63010});
  expect(turn.snapshot().run).toBeUndefined();
  await reply(63011,5);
  expect(!!turn.snapshot().run).toBe(prepared);
  socket.deliver({type:"state",sequence:1,now:epoch+63015,view:{...view,phase:"saving"}});
  expect(!!turn.snapshot().run).toBe(prepared);
});

it.each([false,true])("keeps the original run or receipt across a late probe (submitted=%s)",async submitted=>{
  const {turn,reply,socket,view}=await pausedGame(64025);
  vi.setSystemTime(Date.now()+1000);
  // 90 ms outbound, 10 ms inbound. The handshake already bounds the
  // room time to within 10 ms even after accounting for the pause.
  for(const stamp of [63800,63900,64000]) await reply(stamp);
  const run=turn.snapshot().run!;
  expect(run.startMs+60000-performance.now()).toBeGreaterThan(0);
  expect(socket.pings).toHaveLength(3);
  vi.setSystemTime(Date.now()+20);
  socket.deliver({type:"state",sequence:2,now:epoch+64010,view});
  expect(socket.pings).toHaveLength(4);
  expect(turn.snapshot().run).toBe(run);
  if(submitted) socket.deliver({type:"state",sequence:3,now:epoch+64031,
    view:{...view,game:{...view.game!,receipt:"accepted"}}});
  await reply(64032,5);
  if(submitted){
    expect(turn.snapshot().notice).toContain("提出を受け付けました");
    expect(turn.snapshot().run).toBeUndefined();
  }else expect(turn.snapshot().run).toBe(run);
});

it.each([[false,false,false],[true,false,false],[false,true,false],[true,true,false],[false,false,true],[true,false,true]])(
  "checks a countdown after sleep at the scheduled start (ended=%s, measured=%s, tab switch=%s)",async(ended,measured,switchTab)=>{
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  const {socket,links}=await open(seat);
  for(let i=0;i<3;i++) await socket.pong();
  const startsAt=epoch+100+(measured?LIVE_HEARTBEAT:0);
  const view:TournamentView={...lobby,phase:"playing",game:{roundId:"countdown",startsAt,endsAt:startsAt+60000,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]},roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:2,now:epoch+performance.now(),view});
  const sync=()=>turn.sync(seat,links.at(-1)!,vi.fn());
  sync();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.unshift(()=>act(()=>root.unmount()));
  await act(async()=>root.render(createElement(GameStage,{turn})));
  const pause=ended?60000:59000;
  if(measured) await act(async()=>{await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-performance.now()-1);});
  vi.setSystemTime(Date.now()+pause);
  const reply=()=>socket.deliver({type:"pong",sent:socket.pings.at(-1)!.sent,now:epoch+performance.now()+pause});
  if(measured) await act(async()=>{
    await vi.advanceTimersByTimeAsync(1);
    reply();
  });
  await act(async()=>{await vi.advanceTimersByTimeAsync(Math.ceil(turn.snapshot().run!.startMs-performance.now()));});
  if(!measured){
    expect(host.textContent).not.toContain("青空");
    expect(socket.pings).toHaveLength(4);
    const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(switchTab);
    await act(async()=>{reply(); sync();});
    if(switchTab){
      expect(host.textContent).not.toContain("青空");
      hidden.mockReturnValue(false);
      act(()=>{document.dispatchEvent(new Event("visibilitychange"));});
    }
  }
  expect(socket.pings).toHaveLength(4);
  if(ended) expect(turn.snapshot().run).toBeUndefined();
  else {
    expect(host.textContent).toContain("青空");
    expect(turn.snapshot().run!.startMs+60000-performance.now()).toBeCloseTo(startsAt+60000-epoch-performance.now()-pause,0);
  }
});

it.each(["render","renderEnd","renderWait","renderGap","renderRemount","renderReplace","renderReceipt","remaining","ended","uncertain","started","unprepared","proof","screen","unconfirmed","gap","words","round","receipt"] as const)(
  "checks a delayed first turn sync without a watch (%s)",async scenario=>{
    const seat={...player,inputProof:"input"};
    const turn=new Turn();
    stop.push(()=>turn.clear());
    if(scenario!=="unprepared") turn.requestPreparation(seat,lobby.revision);
    if(scenario==="proof") seat.inputProof="other";
    if(scenario==="screen") seat.screenProof="other";
    const links:Link[]=[];
    stop.push(connect(seat,link=>links.push(link),vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    const socket=sockets[0];
    socket.onopen?.();
    await vi.advanceTimersByTimeAsync(100);
    socket.deliver({type:"state",sequence:1,now:epoch+50,view:lobby});
    // Leave a 50 ms upper margin after the handshake and three slow probes.
    for(let i=0;i<3;i++){
      const {sent}=socket.pings.at(-1)!;
      await vi.advanceTimersByTimeAsync(100);
      socket.deliver({type:"pong",sent,now:epoch+sent+50});
    }
    const game={roundId:"match",startsAt:epoch-59540,endsAt:epoch+460,
      words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
    const view:TournamentView={...lobby,phase:"playing",game,roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:scenario!=="unconfirmed",connected:true,self:true,organizer:false}]};
    socket.deliver({type:"state",sequence:2,now:epoch+400,view});
    const frame=links.at(-1)!;
    expect(game.endsAt-frame.clock.upperBound()).toBeCloseTo(10,0);
    expect(socket.pings).toHaveLength(3);
    if(scenario.startsWith("render")){
      turn.sync(seat,frame,vi.fn());
      expect(turn.snapshot().run!.startMs+60000-performance.now()).toBeGreaterThan(50);
      await vi.advanceTimersByTimeAsync(20);
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
      const host=document.createElement("div");
      const root=createRoot(host);
      stop.unshift(()=>act(()=>root.unmount()));
      if(scenario==="renderGap") socket.deliver({type:"state",sequence:4,now:epoch+420,view});
      await act(async()=>root.render(createElement(GameStage,{turn})));
      expect(host.textContent).not.toContain("青空");
      if(scenario==="renderGap"){
        expect(socket.pings).toHaveLength(3);
        return;
      }
      expect(socket.pings).toHaveLength(4);
      await act(async()=>{
        if(scenario==="renderReplace" || scenario==="renderReceipt"){
          socket.deliver({type:"state",sequence:3,now:epoch+420,view:{...view,
            game:scenario==="renderReceipt"?{...game,receipt:"accepted"}:{...game,words:[{id:"two",display:"空",reading:"そら"}]}}});
        }
        if(scenario==="renderEnd") await vi.advanceTimersByTimeAsync(40);
        if(scenario==="renderWait"){
          await vi.advanceTimersByTimeAsync(25);
          socket.deliver({type:"pong",sent:socket.pings.at(-1)!.sent,now:epoch+440});
        }else await socket.pong();
        turn.sync(seat,links.at(-1)!,vi.fn());
      });
      expect(socket.pings).toHaveLength(4);
      if(scenario==="renderRemount"){
        expect(host.textContent).toContain("青空");
        act(()=>root.render(null));
        act(()=>root.render(createElement(GameStage,{turn})));
        act(()=>turn.sync(seat,links.at(-1)!,vi.fn()));
        expect(host.querySelector(".typing-stage")).toBeNull();
      }else if(scenario==="render"){
        expect(host.textContent).toContain("青空");
        const started=turn.snapshot().run!;
        expect(started.startMs+60000-performance.now()).toBeCloseTo(30,0);
        const send=vi.mocked(transport.live).mockResolvedValue({status:"scores",receipt:"accepted"});
        await act(async()=>{
          window.dispatchEvent(new KeyboardEvent("keydown",{key:"a",bubbles:true}));
          turn.suspend();
          await vi.advanceTimersByTimeAsync(50);
        });
        await act(async()=>turn.sync(seat,links.at(-1)!,vi.fn()));
        expect(send.mock.calls.at(-1)?.[0]).toMatchObject({action:"scores",
          wordLogs:[{wordId:"one",correctKeys:1,completedAtMs:60000}]});
        expect(turn.snapshot().notice).toContain("提出を受け付けました");
      }else expect(host.textContent).not.toContain("空");
      if(scenario==="renderReceipt") expect(turn.snapshot().notice).toContain("提出を受け付けました");
      return;
    }
    if(scenario==="started"){
      turn.sync(seat,frame,vi.fn());
      expect(turn.confirmStart(turn.snapshot().run!,Symbol())).toBe(true);
    }
    const original=turn.snapshot().run;
    expect(!!original).toBe(scenario==="started");
    await vi.advanceTimersByTimeAsync(20);
    expect(frame.clock.upperBound()).toBeGreaterThan(game.endsAt);
    turn.sync(seat,frame,vi.fn());
    expect(turn.snapshot().run).toBe(original);
    if(["started","proof","screen","unconfirmed"].includes(scenario)){
      expect(socket.pings).toHaveLength(3);
      return;
    }
    expect(socket.pings).toHaveLength(4);
    if(scenario==="gap") socket.deliver({type:"state",sequence:4,now:epoch+420,view});
    if(scenario==="receipt") socket.deliver({type:"state",sequence:3,now:epoch+420,
      view:{...view,game:{...game,receipt:"accepted"}}});
    if(scenario==="words" || scenario==="round"){
      const replacement={...game,startsAt:epoch+1000,endsAt:epoch+61000,
        ...(scenario==="words"?{words:[{id:"two",display:"空",reading:"そら"}]}:{roundId:"next"})};
      socket.deliver({type:"state",sequence:3,now:epoch+420,view:{...view,game:replacement}});
    }
    const count=links.length;
    if(frame.expired?.()) turn.sync(seat,frame,vi.fn());
    if(scenario==="ended") await vi.advanceTimersByTimeAsync(40);
    if(scenario==="uncertain"){
      const {sent}=socket.pings.at(-1)!;
      await vi.advanceTimersByTimeAsync(25);
      socket.deliver({type:"pong",sent,now:epoch+440});
    }else await socket.pong();
    const retry=["remaining","ended","unprepared"].includes(scenario);
    expect(links).toHaveLength(count+Number(retry));
    if(retry) turn.sync(seat,links.at(-1)!,vi.fn());
    expect(socket.pings).toHaveLength(4);
    if(scenario==="remaining"){
      expect(links.at(-1)!.view).toBe(frame.view);
      expect(turn.snapshot().run!.startMs+60000-performance.now()).toBeCloseTo(30,0);
    }else expect(turn.snapshot().run).toBeUndefined();
    if(scenario==="ended") expect(turn.snapshot().notice).toContain("間に合いません");
  });

it.each([false,true])("rechecks the latest game after a tighter pong (already submitted=%s)",async submitted=>{
  const links:Link[]=[];
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  turn.requestPreparation(seat,lobby.revision);
  stop.push(()=>turn.clear());
  stop.push(connect(seat,link=>{
    links.push(link);
    turn.sync(seat,link,vi.fn());
  },vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets[0];
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(100);
  const game={roundId:"match",startsAt:epoch-59580,endsAt:epoch+420,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const view:TournamentView={...lobby,phase:"playing",game,roster:[
    {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:1,now:epoch+50,view});

  for(let i=0;i<3;i++){
    const sent=performance.now();
    await vi.advanceTimersByTimeAsync(100);
    socket.deliver({type:"pong",sent,now:epoch+sent+50});
  }
  expect(links.at(-1)!.clock.upperBound()).toBeGreaterThanOrEqual(game.endsAt);
  expect(turn.snapshot().run).toBeUndefined();
  expect(socket.pings).toHaveLength(4);
  if(submitted) socket.deliver({type:"state",sequence:2,now:epoch+400,
    view:{...view,game:{...game,receipt:"accepted"}}});
  const count=links.length;
  await socket.pong();
  expect(socket.pings).toHaveLength(4);
  if(submitted){
    expect(turn.snapshot().run).toBeUndefined();
    expect(turn.snapshot().notice).toContain("提出を受け付けました");
    return;
  }
  expect(links).toHaveLength(count+1);
  expect(links.at(-1)?.view).toEqual(view);
  expect(links.at(-1)!.clock.upperBound()).toBeLessThan(game.endsAt);
  const clock=links.at(-1)!.clock;
  const finish=clock.earliestLocal(game.endsAt);
  expect(finish).toBeGreaterThan(clock.latestLocal(game.startsAt)+60000);
  expect(turn.snapshot().run!.startMs+60000).toBeCloseTo(finish,6);
});

it.each(["director","player","combined"] as const)("requires a fresh press after a full roster changes (%s)",async role=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const perform=vi.spyOn(transport,"perform").mockResolvedValue({status:"ok"});
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const access=SeatAccess.issue(scopeExample,false,lobby.viewUntil,crypto.randomUUID());
  stop.push(()=>{ act(()=>root.unmount()); access.forget(); host.remove(); });
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,
    loginRequired:false,expiresAt:lobby.viewUntil},{userId:"",sessionId:""})).toBe(true);
  function Screen({revision}:{revision:number}) {
    const application=useOperation();
    return role==="director" ? createElement(Director,{control:director,playing:false,application,
      onEnd:vi.fn(),onPhase:vi.fn(),showRoster:vi.fn(),onSeated:vi.fn()}) :
      createElement(PlayerArea,{access,onEnd:vi.fn(),combined:role==="combined"?{shownRevision:revision}:undefined});
  }
  await act(async()=>root.render(createElement(Screen,{revision:1})));
  const socket=sockets.at(-1)!;
  await act(async()=>{
    socket.authenticate(role==="director"?"director":"player");
    for(let i=0;i<3;i++) await socket.pong();
  });
  const show=(sequence:number,revision:number)=>act(async()=>{
    root.render(createElement(Screen,{revision}));
    socket.deliver({type:"state",sequence,now:epoch+performance.now(),view:{
      ...lobby,role:role==="director"?"director":"player",revision,
      match:{...matchExample,config:{mode:"wins",teamSize:2,signupMinutes:5}},
      roster:["葵","楓","桜","蓮"].map((name,i)=>({name,seatNumber:i===0?4+revision:i+1,
        team:i<2?"blue":"white",connected:true,confirmed:false,self:i===3 && role!=="director",
        organizer:i===3 && role==="combined"}))}});
  });
  const button=()=>Array.from(host.querySelectorAll("button")).find(b=>
    b.textContent===(role==="director"?"運営者として名簿を確認":"名簿を確認して準備OK"))!;
  await show(2,1);
  const old=button();
  expect(old.disabled).toBe(false);
  old.focus();
  old.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));
  await show(3,1);
  expect(button()).toBe(old);
  expect(document.activeElement).toBe(old);
  await show(4,2);
  button().dispatchEvent(new MouseEvent("mouseup",{bubbles:true}));
  // jsdom does not synthesize native activation. Even a click delivered to the old target must be inert.
  await act(async()=>old.click());
  expect(perform).not.toHaveBeenCalled();
  expect(old.isConnected).toBe(false);
  const focused=button();
  focused.focus();
  expect(document.activeElement).toBe(focused);
  focused.dispatchEvent(new KeyboardEvent("keydown",{key:" ",bubbles:true}));
  await show(5,3);
  expect(focused.isConnected).toBe(false);
  expect(document.activeElement).not.toBe(button());
  document.activeElement?.dispatchEvent(new KeyboardEvent("keyup",{key:" ",bubbles:true}));
  expect(perform).not.toHaveBeenCalled();
  await act(async()=>button().click());
  expect(perform).toHaveBeenCalledTimes(1);
  expect(perform.mock.calls[0][0]).toMatchObject({action:"confirm",revision:3,role:role==="director"?"director":"player"});
});

it.each([[true,1,2],[false,1,2],[true,2,2],[false,2,2],[false,2,3]] as const)("keeps each readable relay announcement once across director reconnects (absent=%s, leg=%i, teams=%i)",async (absent,leg,teamCount)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  const access=SeatAccess.issue(scopeExample,false,lobby.viewUntil,crypto.randomUUID());
  stop.push(()=>{ act(()=>root.unmount()); access.forget(); });
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,
    loginRequired:false,expiresAt:lobby.viewUntil},{userId:"",sessionId:""})).toBe(true);
  function Screen(){
    const [relayShown,showRelay]=useState(false);
    return createElement(Fragment,null,
      createElement(Director,{control:director,playing:true,application:useOperation(),showRelay,
        onPhase:vi.fn(),onEnd:vi.fn(),showRoster:vi.fn(),onSeated:vi.fn()}),
      createElement(PlayerArea,{access,onEnd:vi.fn(),combined:{relayShown}}));
  }
  await act(async()=>root.render(createElement(Screen)));
  const [control,seat]=sockets;
  const state=(socket:Channel,role:"director"|"player",sequence:number,absent?:boolean,secondLegTime?:number,blue?:number)=>{
    const view=relayFrame(role,1);
    const race=view.race!;
    race.absent=absent;
    view.match.config={mode:"relay",teamSize:2,teamCount,signupMinutes:5};
    if(role==="director" || absent || !secondLegTime) race.watch={...race.watch!,rows:[]};
    if(secondLegTime!==undefined){
      race.leg=2;
      race.watch!.board={phase:"live",leg:2,second:secondLegTime,values:{blue:20,white:10}};
    }
    if(teamCount===3){
      const teams=exchangeTeams(teamCount);
      const board=race.watch!.board;
      board.values=mapTeams(teams,()=>120);
      board.multi={seconds:mapTeams(teams,()=>secondLegTime??58),excluded:{}};
    }
    if(blue!==undefined) race.watch!.board.values.blue=blue;
    socket.deliver({type:"state",sequence,now:epoch+performance.now(),view});
  };
  const check=(where?:"director"|"player"|"both",rows=false)=>{
    expect(host.lastElementChild!.textContent).toContain("選手席");
    expect(host.firstElementChild!.textContent!.includes("速報")).toBe(where==="both" || where==="director");
    expect(host.lastElementChild!.textContent!.includes("速報")).toBe(where==="both" || where==="player");
    expect(host.textContent!.split("個人得点表").length-1).toBe(rows?1:0);
    if(where && teamCount===3) expect(host.textContent).toContain("赤");
  };
  await act(async()=>{
    control.onopen?.();
    seat.onopen?.();
    state(control,"director",1);
    state(seat,"player",1);
    for(let i=0;i<3;i++){ await control.pong(); await seat.pong(); }
  });
  check();
  act(()=>control.close());
  check();
  act(()=>state(seat,"player",2,absent));
  expect(host.textContent!.includes("第1区は欠場です")).toBe(absent);
  check(absent?"player":undefined);
  await act(async()=>{ await vi.advanceTimersByTimeAsync(400); });
  const restored=sockets.at(-1)!;
  await act(async()=>{
    restored.onopen?.();
    state(restored,"director",1,absent);
    for(let i=0;i<3;i++) await restored.pong();
  });
  check(absent?"director":undefined);
  if(leg===1){
    act(()=>restored.close());
    check(absent?"player":undefined);
    return;
  }
  await act(async()=>{ await vi.advanceTimersByTimeAsync(5000); });
  act(()=>{
    state(seat,"player",3,absent);
    state(restored,"director",2,absent,1);
  });
  check("both");
  act(()=>state(seat,"player",4,absent,1));
  check("director",!absent);
  act(()=>restored.close());
  check("player",!absent);
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1000); });
  act(()=>state(seat,"player",5,absent,2));
  check("player",!absent);
  const reconnected=sockets.at(-1)!;
  await act(async()=>{
    reconnected.onopen?.();
    state(reconnected,"director",1,absent,2);
    for(let i=0;i<3;i++) await reconnected.pong();
  });
  check("director",!absent);
  act(()=>state(seat,"player",6,absent,3));
  check("both",!absent);
  act(()=>state(reconnected,"director",2,absent,3));
  check("director",!absent);
  const syncing=relayFrame("director",1);
  syncing.match.config={mode:"relay",teamSize:2,teamCount,signupMinutes:5};
  syncing.race={...syncing.race!,leg:2,absent,watch:undefined};
  act(()=>reconnected.deliver({type:"state",sequence:3,now:epoch+performance.now(),view:syncing}));
  check("player",!absent);
  act(()=>state(reconnected,"director",4,absent,3,125));
  check("both",!absent);
  act(()=>state(seat,"player",7,absent,3,125));
  check("director",!absent);
  act(()=>seat.close());
  check("director");
});

async function relayDirector(playing:boolean) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const confirm=vi.fn(()=>false);
  vi.stubGlobal("confirm",confirm);
  const perform=vi.spyOn(transport,"perform").mockResolvedValue({status:"ok"});
  const onEnd=vi.fn();
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  stop.push(()=>{ act(()=>root.unmount()); host.remove(); });
  function Screen({control}:{control:Control}) {
    return createElement(Director,{control,playing,onEnd,application:useOperation(),
      onPhase:vi.fn(),showRoster:vi.fn(),onSeated:vi.fn()});
  }
  const render=async(control:Control)=>act(async()=>root.render(createElement(Screen,{control})));
  await render(director);
  const view=relayFrame("director");
  async function start(){
    const socket=sockets.at(-1)!;
    await act(async()=>{
      socket.onopen?.();
      socket.deliver({type:"state",sequence:1,now:epoch+performance.now(),view});
      for(let i=0;i<3;i++) await socket.pong();
    });
    return socket;
  }
  const socket=await start();
  const button=(label:string)=>Array.from(host.querySelectorAll("button")).find(b=>b.textContent===label)!;
  const ask=()=>act(()=>button("中止して閉室").click());
  return {host,confirm,perform,onEnd,button,ask,socket,view,render,start};
}

it("hides the dual-role director's watch on a frame before the handoff timer runs",async()=>{
  const {host,ask}=await relayDirector(true);
  ask();
  const now=vi.spyOn(performance,"now").mockReturnValue(999);
  act(()=>vi.advanceTimersToNextFrame());
  expect(host.textContent).toContain("速報");
  expect(host.textContent).toContain("個人得点表");
  now.mockReturnValue(1000);
  act(()=>vi.advanceTimersToNextFrame());
  expect(host.textContent).toContain("成績は残りません");
  expect(host.textContent).not.toContain("速報");
  expect(host.textContent).not.toContain("個人得点表");
});

it.each([true,false])("keeps the handoff timer running during relay close confirmation (same tab %s)",async playing=>{
  const {host,confirm,perform,ask,socket,view}=await relayDirector(playing);
  expect(host.textContent).toContain("速報");
  expect(host.textContent).toContain("個人得点表");
  ask();
  expect(confirm).not.toHaveBeenCalled();
  act(()=>vi.advanceTimersByTime(985));
  expect(host.textContent).toContain("成績は残りません");
  expect(host.textContent).not.toContain("速報");
  expect(host.textContent).not.toContain("個人得点表");
  act(()=>socket.deliver({type:"state",sequence:2,now:epoch+1000,view:{...view,race:{...view.race!,leg:2,absent:true}}}));
  expect(host.textContent).toContain("速報");
  expect(perform).not.toHaveBeenCalled();
});

it("lets the director cancel or explicitly close the relay once",async()=>{
  const {ask,button,perform,onEnd}=await relayDirector(false);
  ask();
  expect(document.activeElement).toBe(button("キャンセル"));
  act(()=>button("キャンセル").click());
  expect(document.activeElement).toBe(button("中止して閉室"));
  ask();
  const escape=vi.fn();
  window.addEventListener("keydown",escape);
  try {
    act(()=>{ button("中止を確定して閉室").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})); });
    expect(escape).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown",escape);
  }
  ask();
  const submit=button("中止を確定して閉室");
  act(()=>{ submit.dispatchEvent(new MouseEvent("click",{detail:2,bubbles:true})); });
  expect(perform).not.toHaveBeenCalled();
  await act(async()=>{submit.click(); submit.click();});
  expect(perform).toHaveBeenCalledTimes(1);
  expect(perform.mock.calls[0][0]).toMatchObject({...director,action:"close",phase:"playing",operationId:expect.any(String)});
  expect(onEnd).toHaveBeenCalledWith("closed");
});

it("discards relay confirmation across replacement and publication, even on return",async()=>{
  const {ask,button,perform,render,start,view}=await relayDirector(true);
  ask();
  const stale=button("中止を確定して閉室");
  await render({...director,controlGeneration:2});
  expect(button("中止を確定して閉室")).toBeUndefined();
  const socket=await start();
  act(()=>stale.click());
  ask();
  act(()=>socket.deliver({type:"state",sequence:2,now:epoch+30,view:{...view,phase:"published"}}));
  expect(button("結果を残して閉室")).toBeDefined();
  act(()=>socket.deliver({type:"state",sequence:3,now:epoch+31,view}));
  expect(button("中止して閉室")).toBeDefined();
  expect(perform).not.toHaveBeenCalled();
});

it("keeps a dedicated director watching and asks again after a failed close",async()=>{
  const {host,socket,view,ask,button,perform,onEnd}=await relayDirector(false);
  const dedicated={...view,roster:view.roster.map(row=>({...row,organizer:false}))};
  act(()=>socket.deliver({type:"state",sequence:2,now:epoch+15,view:dedicated}));
  ask();
  act(()=>vi.advanceTimersByTime(1000));
  expect(host.textContent).toContain("速報");
  expect(host.textContent).toContain("個人得点表");
  perform.mockRejectedValueOnce(new Error("offline"));
  await act(async()=>button("中止を確定して閉室").click());
  expect(host.textContent).toContain("通信が途切れました");
  expect(onEnd).not.toHaveBeenCalled();
  ask();
  expect(perform).toHaveBeenCalledTimes(1);
  perform.mockResolvedValueOnce({status:"closed"});
  await act(async()=>button("中止を確定して閉室").click());
  expect(perform).toHaveBeenCalledTimes(2);
  expect(onEnd).toHaveBeenCalledWith("closed");
});

it("drops the pending decision when the relay socket reconnects with the same control",async()=>{
  const {socket,ask,button,start,perform}=await relayDirector(false);
  ask();
  const stale=button("中止を確定して閉室");
  act(()=>socket.close());
  await act(async()=>{ await vi.advanceTimersByTimeAsync(400); });
  await start();
  expect(button("中止して閉室")).toBeDefined();
  act(()=>stale.click());
  expect(perform).not.toHaveBeenCalled();
});

it.each([true,false])("rechecks a sleeping countdown before the raw start timer (room advanced=%s)",async advanced=>{
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  const {socket,links}=await open(seat);
  for(let i=0;i<3;i++) await socket.pong();
  const startsAt=epoch+3000;
  const view:TournamentView={...lobby,phase:"playing",game:{roundId:"sleep",startsAt,endsAt:startsAt+60000,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]},roster:[
      {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:2,now:epoch+performance.now(),view});
  const sync=()=>turn.sync(seat,links.at(-1)!,vi.fn());
  sync();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  stop.unshift(()=>act(()=>root.unmount()));
  act(()=>root.render(createElement(GameStage,{turn})));
  const key=()=>act(()=>{
    const event=new KeyboardEvent("keydown",{key:"a"});
    Object.defineProperty(event,"timeStamp",{value:performance.now()});
    window.dispatchEvent(event);
  });
  vi.setSystemTime(Date.now()+62000);
  key();
  expect(host.textContent).not.toContain("青空");
  expect(socket.pings).toHaveLength(4);
  act(()=>{
    vi.advanceTimersByTime(5);
    socket.deliver({type:"pong",sent:socket.pings.at(-1)!.sent,now:epoch+performance.now()+(advanced?62000:0)});
    sync();
  });
  if(!advanced){
    expect(host.textContent).not.toContain("青空");
    return;
  }
  expect(host.textContent).toContain("青空");
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  key();
  expect(send).not.toHaveBeenCalled();
  vi.setSystemTime(Date.now()+2000);
  key();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[{correctKeys:1,missKeys:0}]});
});

async function runningTurn(delay:number,end=1000){
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  const links:Link[]=[];
  stop.push(connect(seat,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets[0];
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(100);
  socket.deliver({type:"state",sequence:1,now:epoch+100-delay,view:lobby});
  for(let i=0;i<3;i++){
    const {sent}=socket.pings.at(-1)!;
    await vi.advanceTimersByTimeAsync(100);
    socket.deliver({type:"pong",sent,now:epoch+sent+100-delay});
  }
  const game={roundId:"wide",startsAt:epoch+end-60000,endsAt:epoch+end,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const view:TournamentView={...lobby,phase:"playing",game,
    roster:[{seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:2,now:epoch+400-delay,view});
  turn.requestPreparation(seat,lobby.revision);
  turn.sync(seat,links.at(-1)!,vi.fn());
  const run=turn.snapshot().run!;
  expect(run.startMs+60000).toBeGreaterThan(1040);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  stop.unshift(()=>act(()=>root.unmount()));
  act(()=>root.render(createElement(GameStage,{turn})));
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  const key=(key:string)=>act(()=>{window.dispatchEvent(new KeyboardEvent("keydown",{key}));});
  return {socket,links,seat,turn,run,view,send,key};
}

it.each(["early","exact","late","before end","unsent","duplicate","disconnect","old socket","gap","stale","sync","other round","other room","unknown"])(
  "uses only proven room time before the watchdog (%s)",async scenario=>{
    const end=3*LIVE_HEARTBEAT;
    const {socket,links,view,send,key,run}=await runningTurn(100,end);
    act(()=>vi.advanceTimersByTime(LIVE_HEARTBEAT-performance.now()));
    const {sent}=socket.pings.at(-1)!;
    expect(sent).toBe(LIVE_HEARTBEAT);
    const link=links.at(-1)!;
    const measure=vi.spyOn(link.clock,"measure");
    const time=vi.spyOn(performance,"now").mockReturnValue(end-2);
    key("a");
    expect(send).not.toHaveBeenCalled();
    const received=end+(scenario==="early"?-1:scenario==="late"?1:0);
    time.mockReturnValue(received);
    expect(link.clock.lowerBound()).toBeLessThan(view.game!.endsAt);
    expect(received).toBeLessThan(run.startMs+60000);
    const now=view.game!.endsAt;
    if(scenario==="sync"){
      socket.deliver({type:"state",sequence:5,now:now-1,view});
      socket.deliver({type:"state",sequence:4,now,view});
      expect(links.at(-1)?.reconnecting).toBe(true);
    }else if(["gap","stale","other round","other room"].includes(scenario)){
      socket.deliver({type:"state",sequence:scenario==="stale"?2:4,now,view:{
        ...view,...(scenario==="other round"?{game:{...view.game!,roundId:"other"}}:{}),
        ...(scenario==="other room"?{tournamentId:"other"}:{})}});
      if(scenario==="gap") expect(socket.sent.at(-1)?.type).toBe("sync");
    }else if(scenario==="unknown"){
      socket.onmessage?.({data:JSON.stringify({type:"unknown",sent,now})});
    }else{
      if(scenario==="old socket") socket.close();
      if(scenario==="duplicate") socket.deliver({type:"pong",sent,now:now-1});
      socket.deliver({type:"pong",sent:scenario==="unsent"?sent+1:sent,now:scenario==="before end"?now-1:now});
      if(scenario==="disconnect") socket.close();
    }
    expect(measure).toHaveBeenCalledTimes(scenario==="early"?1:0);
    key("o");
    const ended=["early","exact","late","disconnect","gap","stale","sync"].includes(scenario);
    if(!ended){
      expect(send).not.toHaveBeenCalled();
      time.mockReturnValue(run.startMs+60000);
      key("z");
    }
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[{correctKeys:ended?1:2,missKeys:0}]});
  });

it("retains late proof across a heartbeat without postponing the watchdog",async()=>{
  const end=3*LIVE_HEARTBEAT+1;
  const {socket,links,view,key,send}=await runningTurn(100,end);
  act(()=>vi.advanceTimersByTime(2*LIVE_HEARTBEAT-performance.now()));
  const [first,second]=socket.pings.slice(-2);
  expect(first.sent).toBe(LIVE_HEARTBEAT);
  socket.deliver({type:"pong",sent:second.sent,now:epoch+second.sent-100});
  act(()=>vi.advanceTimersByTime(LIVE_HEARTBEAT));
  expect(socket.pings.at(-1)?.sent).toBe(end-1);
  key("a");
  expect(send).not.toHaveBeenCalled();
  act(()=>vi.advanceTimersByTime(1));
  const clock=links.at(-1)!.clock;
  const lower=clock.lowerBound();
  expect(lower).toBeLessThan(view.game!.endsAt);
  socket.deliver({type:"pong",sent:first.sent,now:view.game!.endsAt});
  expect(clock.lowerBound()).toBe(lower);
  key("o");
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[{correctKeys:1,missKeys:0}]});
  await act(async()=>{await vi.advanceTimersByTimeAsync(LIVE_HEARTBEAT-1);});
  expect(socket.readyState).toBe(3);
});

it.each(["first","second","disconnect","invalid","silent"])("checks the room cutoff during reconnect (%s)",async scenario=>{
  const {socket,links,seat,turn,run,view,send,key}=await runningTurn(100);
  send.mockResolvedValueOnce({status:"ticket",ticket:"next"});
  act(()=>vi.advanceTimersByTime(60));
  socket.close();
  act(()=>turn.sync(seat,links.at(-1)!,vi.fn()));
  await act(async()=>{await vi.advanceTimersByTimeAsync(400);});
  const next=sockets.at(-1)!;
  next.onopen?.();
  act(()=>vi.advanceTimersByTime(100));
  next.deliver({type:"state",sequence:1,now:epoch+860,view});
  const link=links.at(-1)!;
  act(()=>turn.sync(seat,link,vi.fn()));
  expect(turn.snapshot().run).toBe(run);
  send.mockClear();
  const reply=(channel:Channel,now:number,sent=next.pings.at(-1)!.sent)=>
    channel.deliver({type:"pong",sent,now:epoch+now});
  act(()=>vi.advanceTimersByTime(5));
  const valid=scenario!=="invalid" && scenario!=="silent";
  if(scenario==="invalid"){
    reply(socket,1100);
    reply(next,1100,0);
  }else if(valid){
    reply(next,scenario==="second"?865:960);
    if(scenario==="second"){
      act(()=>vi.advanceTimersByTime(5));
      reply(next,965);
    }
  }
  expect(link.clock.ready).toBe(false);
  key("a");
  expect(send).not.toHaveBeenCalled();
  if(scenario==="disconnect") next.close();
  // Reach T+15 without firing another animation frame or timer.
  const now=vi.spyOn(performance,"now").mockReturnValue(1015);
  if(scenario!=="disconnect") expect(link.clock.lowerBound()>=view.game!.endsAt).toBe(valid);
  expect(send).not.toHaveBeenCalled();
  key("o");
  if(!valid){
    expect(send).not.toHaveBeenCalled();
    now.mockReturnValue(run.startMs+60000);
    key("z");
  }
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[{correctKeys:valid?1:2,missKeys:0}]});
});

it("continues typing after Escape inside a wide withdrawal cutoff interval",async()=>{
  const {turn,run,send,key}=await runningTurn(50);
  key("a");
  key("x");
  act(()=>vi.advanceTimersByTime(620));
  key("Escape");
  expect(turn.snapshot().run).toBe(run);
  key("o");
  expect(send).not.toHaveBeenCalled();
  await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[
    {wordId:"one",correctKeys:2,missKeys:1,completedAtMs:60000,completed:false}]});
});

function spectator(second:number,phase:"waiting"|"live"="live") {
  const view=relayFrame("director");
  view.roster[0].organizer=false;
  view.race!.firstStartsAt=epoch;
  view.race!.watch!.rows=[];
  view.race!.watch!.board={phase,leg:1,second,values:{blue:120,white:50},
    ...(phase==="live" && {leader:"blue" as const,gap:70})};
  return view;
}

it("holds a late live comparison after waiting on the director screen",()=>{
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  const render=(view:TournamentView)=>relayMarkup({clock,view,reconnecting:false}).replace(/<[^>]*>/g,"");
  expect(render(spectator(0,"waiting"))).toContain("速報");
  vi.advanceTimersByTime(13100);
  expect(render(spectator(10))).not.toContain("70");
});

it("expires a delayed field ranking independently of a newer pair",()=>{
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  const view=spectator(20);
  view.match.config={mode:"relay",teamSize:2,teamCount:3,signupMinutes:5};
  view.race!.watch!.board={phase:"live",leg:1,second:20,values:{blue:120,white:50,red:80},
    multi:{seconds:{blue:22,white:20,red:22},excluded:{},leaders:["blue"],ranks:{blue:{rank:1,gap:0},red:{rank:2,gap:40},white:{rank:3,gap:70}}},
    focus:{output:"screen",team:"blue",pairs:[{opponent:"white",second:20,base:120,other:50,leader:"blue",gap:70},{opponent:"red",second:22,base:120,other:80,leader:"blue",gap:40}]}};
  vi.advanceTimersByTime(23000);
  const html=relayMarkup({clock,view,reconnecting:false}).replace(/<[^>]*>/g,"");
  expect(html).not.toContain("1位");
  expect(html).not.toContain("70点");
  expect(html).toContain("40点上");
  const board=view.race!.watch!.board;
  const render=()=>relayMarkup({clock,view,reconnecting:false}).replace(/<[^>]*>/g,"");
  vi.advanceTimersByTime(1);
  board.second=board.focus!.pairs[0].second=21;
  expect(render()).not.toContain("1位");
  expect(render()).not.toContain("70点上");
  board.second=board.focus!.pairs[0].second=22;
  expect(render()).toContain("1位");
  expect(render()).toContain("70点上");
});

it.each([["frame",10,13000],["pageshow",10,13000],["focus",59,60000]] as const)(
  "drops the lead on %s without another state at %i s sample", (event,second,deadline)=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const clock=new RoomClock();
    for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
    const view=spectator(second);
    const host=document.createElement("div");
    const root=createRoot(host);
    try {
      vi.advanceTimersByTime(deadline-1);
      act(()=>root.render(createElement(RunningRelay,{link:{view,clock,reconnecting:false}})));
      expect(host.textContent).toContain("70点リード");
      if(event==="frame") act(()=>vi.advanceTimersToNextFrame());
      else {
        vi.setSystemTime(Date.now()+2000);
        act(()=>window.dispatchEvent(new Event(event)));
      }
      expect(host.textContent).not.toContain("70点リード");
      expect(host.textContent).toContain(second+"秒時点");
      expect(host.textContent).toContain("120点");
      expect(view.race!.watch!.board.gap).toBe(70);
    } finally { act(()=>root.unmount()); }
  });

it("holds a comparison across reconnects until less than two seconds behind",async()=>{
  const {socket,links}=await open(director);
  socket.deliver({type:"state",sequence:2,now:epoch,view:spectator(0,"waiting")});
  expect(relayMarkup(links.at(-1)!)).toContain("速報");
  socket.close();
  await vi.advanceTimersByTimeAsync(400);
  const next=sockets.at(-1)!;
  next.onopen?.();
  next.deliver({type:"state",sequence:1,now:epoch+13000,view:spectator(11)});
  expect(relayMarkup(links.at(-1)!)).not.toContain("リード");
  next.deliver({type:"state",sequence:2,now:epoch+13001,view:spectator(12)});
  expect(relayMarkup(links.at(-1)!)).toContain("リード");
});

it("allows a same-millisecond replacement and isolates other matches and generations",()=>{
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  const render=(view:TournamentView)=>relayMarkup({clock,view,reconnecting:false});
  vi.advanceTimersByTime(10000);
  expect(render(spectator(10))).toContain("リード");
  vi.advanceTimersByTime(3000);
  expect(render(spectator(10))).not.toContain("リード");
  expect(render(spectator(11))).toContain("リード");
  vi.advanceTimersByTime(1001);
  expect(render(spectator(12))).not.toContain("リード");
  const view=spectator(12);
  expect(render({...view,generation:view.generation+1})).toContain("リード");
  expect(render({...view,matchId:"different"})).toContain("リード");
  expect(render(view)).not.toContain("リード");
});

it("counts sleep between socket receipt and the first director paint",async()=>{
  const {socket,links}=await open(director);
  const view=spectator(10);
  view.race!.firstStartsAt=epoch-10000;
  socket.deliver({type:"state",sequence:2,now:epoch,view});
  vi.setSystemTime(Date.now()+3100);
  const html=relayMarkup(links.at(-1)!);
  expect(html).toContain("更新待ち");
  expect(html).toContain("120");
  expect(html).not.toContain("リード");
});

async function dualWatch(teamCount:number) {
  const control=await open(director);
  const seat=await open(player);
  function screen(channel:typeof control, role:TournamentView["role"]) {
    let sequence=1;
    return (second?:number)=>{
      if(second!==undefined){
        const view=spectator(second);
        view.role=role;
        view.roster[0].organizer=true;
        view.roster[0].self=role==="player";
        view.race!.firstStartsAt=epoch-10000;
        if(teamCount===3){
          view.match.config={mode:"relay",teamSize:2,teamCount,signupMinutes:5};
          view.race!.watch!.board={phase:"live",leg:1,second,values:{blue:120,white:50,red:80},
            multi:{seconds:{blue:second,white:second,red:second},excluded:{},leaders:["blue"],
              ranks:{blue:{rank:1,gap:0},red:{rank:2,gap:40},white:{rank:3,gap:70}}},
            focus:{output:"screen",team:"blue",pairs:[{opponent:"white",second,base:120,other:50,leader:"blue",gap:70}]}};
        }
        channel.socket.deliver({type:"state",sequence:++sequence,now:epoch+performance.now(),view});
      }
      return relayMarkup(channel.links.at(-1)!).replace(/<[^>]*>/g,"");
    };
  }
  return {director:screen(control,"director"),player:screen(seat,"player")};
}

it.each([[2,"player"],[2,"director"],[3,"player"],[3,"director"]] as const)(
  "keeps the other comparison held when %i teams recover on %s",async (teams,role)=>{
    const screens=await dualWatch(teams);
    const fast=screens[role], slow=role==="player"?screens.director:screens.player;
    const lead=teams===2?"70点リード":"1位";
    expect(fast(10)).toContain(lead);
    expect(slow(10)).toContain(lead);
    vi.advanceTimersByTime(3000);
    expect(fast()).not.toContain(lead);
    expect(slow()).not.toContain(lead);
    vi.advanceTimersByTime(500);
    expect(fast(12)).toContain(lead);
    expect(slow(11)).not.toContain(lead);
    expect(slow()).not.toContain("70点上");
    expect(slow(12)).toContain(lead);
  });

it.each([[2,"player"],[2,"director"],[3,"player"],[3,"director"]] as const)(
  "keeps the fresher %i-team comparison on %s during a repaint",async (teams,role)=>{
    const screens=await dualWatch(teams);
    const fast=screens[role], slow=role==="player"?screens.director:screens.player;
    const lead=teams===2?"70点リード":"1位";
    vi.advanceTimersByTime(1000);
    expect(fast(11)).toContain(lead);
    expect(slow(10)).toContain(lead);
    vi.advanceTimersByTime(2000);
    expect(slow()).not.toContain(lead);
    vi.advanceTimersByTime(200);
    expect(fast()).toContain(lead);
    if(teams===3) expect(fast()).toContain("70点上");
    vi.advanceTimersByTime(800);
    expect(fast()).not.toContain(lead);
  });

it.each(["socket","control"])("retains the held feed only while the same organizer watches (%s retry)",async retry=>{
  const control=await open(director);
  const seat=await open(player);
  const show=(channel:typeof seat,role:"director"|"player",sequence:number,second:number,organizer=true)=>{
    const view=spectator(second);
    view.role=role;
    view.roster[0].organizer=organizer;
    view.roster[0].self=role==="player";
    view.race!.firstStartsAt=epoch-10000;
    channel.socket.deliver({type:"state",sequence,now:epoch+performance.now(),view});
    return relayMarkup(channel.links.at(-1)!);
  };
  expect(show(control,"director",2,10)).toContain("リード");
  expect(show(seat,"player",2,10)).toContain("リード");
  vi.advanceTimersByTime(3000);
  expect(relayMarkup(control.links.at(-1)!)).not.toContain("リード");
  if(retry==="socket") control.socket.close();
  else control.disconnect();
  await vi.advanceTimersByTimeAsync(500);
  expect(show(seat,"player",3,12)).toContain("リード");
  const renewed=retry==="socket"?{...control,socket:sockets.at(-1)!}:await open(director);
  if(retry==="socket") renewed.socket.onopen?.();
  const held=show(renewed,"director",retry==="socket"?1:2,11);
  expect(held).toContain("更新待ち");
  expect(held).not.toContain("リード");
  expect(show(renewed,"director",retry==="socket"?2:3,12)).toContain("リード");
  expect(show(seat,"player",4,11,false)).toContain("リード");
  renewed.disconnect();
  const fresh=await open(director);
  expect(show(fresh,"director",2,11)).toContain("リード");
});

it("omits an identical board only for the same organizer seat",()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  const root=createRoot(host);
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  vi.advanceTimersByTime(10000);
  const control=spectator(10);
  control.roster[0].organizer=true;
  const seat=spectator(10);
  seat.role="player";
  seat.roster[0].self=true;
  const showRelay=vi.fn();
  const render=()=>act(()=>root.render(createElement(Fragment,null,
    createElement(RunningRelay,{link:{clock,view:control,reconnecting:false},showRelay}),
    createElement(RunningRelay,{link:{clock,view:seat,reconnecting:false},directorVisible:true}))));
  try {
    render();
    expect(host.textContent!.match(/70点リード/g)).toHaveLength(2);
    seat.roster[0].organizer=true;
    render();
    expect(host.textContent!.match(/70点リード/g)).toHaveLength(1);
    seat.roster[0].seatNumber++;
    render();
    expect(host.textContent!.match(/70点リード/g)).toHaveLength(2);
  } finally { act(()=>root.unmount()); }
});

it("shares a wait between the two roles without sharing scores",async()=>{
  const control=await open(director);
  const seat=await open(player);
  const waiting=spectator(0,"waiting");
  waiting.roster[0].organizer=true;
  waiting.race!.firstStartsAt=epoch-13100;
  control.socket.deliver({type:"state",sequence:2,now:epoch,view:waiting});
  expect(relayMarkup(control.links.at(-1)!)).toContain("更新待ち");
  const view=spectator(11);
  view.role="player";
  view.roster[0].organizer=view.roster[0].self=true;
  view.race!.firstStartsAt=epoch-13100;
  view.race!.watch!.board.values.blue=125;
  view.race!.watch!.board.gap=75;
  seat.socket.deliver({type:"state",sequence:2,now:epoch,view});
  const html=relayMarkup(seat.links.at(-1)!);
  expect(html).toContain("125");
  expect(html).not.toContain("リード");
});

function mountTypingStage(turn:Turn){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  stop.unshift(()=>act(()=>root.unmount()));
  act(()=>root.render(createElement(GameStage,{turn})));
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  const key=(key:string)=>act(()=>{
    const event=new KeyboardEvent("keydown",{key});
    Object.defineProperty(event,"timeStamp",{value:performance.now()});
    window.dispatchEvent(event);
  });
  return {send,key};
}

it("retains the countdown finish when a new login needs fresh samples at start",async()=>{
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  const startsAt=epoch+200;
  const game={roundId:"countdown",startsAt,endsAt:startsAt+60000,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const view:TournamentView={...lobby,phase:"playing",game,roster:[
    {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  const login=async(delay:number)=>{
    const close=connect(seat,link=>turn.sync(seat,link,vi.fn()),vi.fn());
    stop.push(close);
    await vi.advanceTimersByTimeAsync(0);
    const socket=sockets.at(-1)!;
    socket.onopen?.();
    await vi.advanceTimersByTimeAsync(delay);
    socket.deliver({type:"state",sequence:1,now:epoch+performance.now()-delay,view});
    return {close,measure:async()=>{
      for(let i=0;i<3;i++){
        const {sent}=socket.pings.at(-1)!;
        await vi.advanceTimersByTimeAsync(delay);
        socket.deliver({type:"pong",sent,now:epoch+performance.now()-delay});
      }
    }};
  };
  const first=await login(10);
  await first.measure();
  const original=turn.snapshot().run!;
  expect(original.startMs).toBeCloseTo(210,0);
  turn.suspend();
  first.close();
  const next=await login(100);
  await vi.advanceTimersByTimeAsync(Math.ceil(original.startMs)-performance.now());
  expect(turn.confirmStart(original,Symbol())).toBe(false);
  expect(turn.snapshot().run).toBeUndefined();
  await next.measure();
  const run=turn.snapshot().run!;
  expect(run.startMs).toBeCloseTo(300,0);
  const {send,key}=mountTypingStage(turn);
  next.close();
  act(()=>vi.advanceTimersByTime(60209-performance.now()));
  key("a");
  expect(send).not.toHaveBeenCalled();
  act(()=>vi.advanceTimersByTime(41));
  key("o");
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",roundId:game.roundId,wordLogs:[{correctKeys:1}]});
  act(()=>vi.advanceTimersByTime(100));
  expect(send).toHaveBeenCalledOnce();
});

it.each(["pong","disconnect","saving","sleep","escape","hidden","last key","zero"])("honors a tighter finish on the player's socket (%s)",async scenario=>{
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  turn.requestPreparation(seat,lobby.revision);
  const links:Link[]=[];
  stop.push(connect(seat,link=>links.push(link),vi.fn()));
  await vi.advanceTimersByTimeAsync(0);
  const socket=sockets[0];
  socket.onopen?.();
  await vi.advanceTimersByTimeAsync(1000);
  socket.deliver({type:"state",sequence:1,now:epoch,view:lobby});
  for(let i=0;i<3;i++){
    const {sent}=socket.pings.at(-1)!;
    await vi.advanceTimersByTimeAsync(1000);
    socket.deliver({type:"pong",sent,now:epoch+sent});
  }
  const end=LIVE_HEARTBEAT+1000;
  const game={roundId:"slow",startsAt:epoch+end-60000,endsAt:epoch+end,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const view:TournamentView={...lobby,phase:"playing",game,roster:[
    {seatNumber:4,name:"葵",team:"blue",confirmed:true,connected:true,self:true,organizer:false}]};
  socket.deliver({type:"state",sequence:2,now:epoch+3000,view});
  const sync=()=>turn.sync(seat,links.at(-1)!,vi.fn());
  sync();
  const run=turn.snapshot().run!;
  expect(run.startMs+60000).toBeGreaterThan(end+900);
  const {send,key}=mountTypingStage(turn);
  const sleep=scenario==="sleep"?400:0;
  vi.setSystemTime(Date.now()+sleep);
  act(()=>vi.advanceTimersByTime(LIVE_HEARTBEAT-performance.now()));
  if(scenario!=="saving"){
    socket.deliver({type:"pong",sent:socket.pings.at(-1)!.sent,now:epoch+LIVE_HEARTBEAT+sleep});
    if(scenario==="disconnect"){
      act(()=>vi.advanceTimersByTime(900));
      socket.close();
      act(sync);
    }
  }
  act(()=>vi.advanceTimersByTime(end-1-sleep-performance.now()));
  if(scenario==="last key") for(const letter of "aozor") key(letter);
  else {
    key("a");
    if(scenario==="zero") for(let i=0;i<5;i++) key("x");
  }
  expect(send).not.toHaveBeenCalled();
  act(()=>vi.advanceTimersByTime(2));
  if(scenario==="saving"){
    socket.deliver({type:"state",sequence:3,now:game.endsAt,view:{...view,phase:"saving"}});
    act(sync);
  }
  if(scenario==="hidden"){
    vi.spyOn(document,"hidden","get").mockReturnValue(true);
    act(()=>{document.dispatchEvent(new Event("visibilitychange"));});
  }else key(scenario==="escape"?"Escape":scenario==="last key"?"a":"o");
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",wordLogs:[
    {correctKeys:scenario==="last key"?5:1,missKeys:scenario==="zero"?5:0,completed:false}]});
});

it.each(["both","sleep","rounding","cutoff","countdown","grace","expired"])(
  "counts elapsed time once across turn clock reads (%s)",scenario=>{
  const seat={...player,inputProof:"input"};
  const turn=new Turn();
  stop.push(()=>turn.clear());
  const clock=new RoomClock();
  for(let i=0;i<3;i++) clock.measure(i,epoch+i,i);
  const view=relayFrame("player",1);
  const startsAt=epoch+100;
  view.race={leg:1,firstStartsAt:startsAt};
  view.game={roundId:"split",startsAt,endsAt:startsAt+60000,
    words:[{id:"one",display:"青空",reading:"あおぞら"}],order:[0]};
  const race=vi.fn();
  turn.sync(seat,{clock,view,reconnecting:false,race},vi.fn());
  const run=turn.snapshot().run!;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  stop.unshift(()=>act(()=>root.unmount()));
  act(()=>root.render(createElement(GameStage,{turn})));
  if(scenario==="countdown"){
    const before=performance.now();
    act(()=>vi.advanceTimersByTime(99));
    expect(run.now(before)).toBeLessThan(run.startMs);
    expect(run.now()).toBeLessThan(run.startMs);
    expect(turn.snapshot().activeStage).toBeUndefined();
    act(()=>vi.advanceTimersByTime(11));
  }else act(()=>vi.advanceTimersByTime(110));
  expect(turn.snapshot().activeStage).toBeDefined();
  const send=vi.mocked(transport.live).mockClear().mockResolvedValue({status:"scores",receipt:"accepted"});
  const key=(key:string)=>act(()=>{
    const event=new KeyboardEvent("keydown",{key});
    Object.defineProperty(event,"timeStamp",{value:performance.now()});
    window.dispatchEvent(event);
  });
  const wall=Date.now()-performance.now();
  let raw=Math.ceil(run.startMs)+54000;
  vi.spyOn(performance,"now").mockImplementation(()=>raw);
  const date=vi.spyOn(Date,"now").mockImplementation(()=>wall+Math.floor(raw));
  key("a");
  const before=raw;
  const advance=scenario==="cutoff"?6010:5000;
  date.mockImplementationOnce(()=>{
    if(scenario!=="sleep") raw+=advance;
    return wall+before+advance+(scenario==="rounding"?1:0);
  });
  const at=run.now(before);
  if(scenario==="cutoff"){
    expect(run.roomEnded()).toBe(true);
    return;
  }
  expect(at-before).toBe(5000);
  expect(run.now()-before).toBe(5000);
  // The wall clock returns to its original offset after the sleep.
  key("o");
  expect(send).not.toHaveBeenCalled();
  expect(race).toHaveBeenLastCalledWith({type:"sample",roundId:"split",second:59,correctKeys:1,missKeys:0});
  raw+=scenario==="grace"?4998:scenario==="expired"?5000:1000;
  key("z");
  if(scenario==="expired"){
    expect(send).not.toHaveBeenCalled();
    expect(turn.snapshot().notice).toContain("期限");
    return;
  }
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({action:"scores",inputProof:"input",wordLogs:[{correctKeys:2,missKeys:0}]});
});

it("echoes relay probes only on the current player's channel and handles replies without a state sequence", async () => {
  const report = vi.fn();
  const links: Link[] = [];
  stop.push(connect(player, link => links.push(link), vi.fn(), undefined, report));
  await vi.advanceTimersByTimeAsync(0);
  const socket = sockets.at(-1)!;
  socket.onopen?.();
  const view: TournamentView = {...lobby, match: {...matchExample, config: {
    mode:"relay", teamSize: 2, teamCount: 2, wordsPerLeg:2, signupMinutes:15,
  }}};
  socket.deliver({type: "state", sequence: 1, now: epoch, view});
  const pong = {type: "pong" as const, sent:socket.pings[0].sent, now:epoch, fixedProbe:"ping-number"};
  socket.deliver(pong);
  socket.deliver(pong);
  expect(socket.sent.filter(m => m.type === "fixed-echo")).toEqual([{type: "fixed-echo", probe: "ping-number"}]);
  const pending = {type: "fixed-pending" as const, id:"race", leg:1, submission:"first"};
  socket.deliver(pending);
  expect(report).toHaveBeenCalledWith(pending,links.at(-1)!.race);
  socket.deliver({type: "state", sequence: 2, now: epoch, view});
  expect(links.at(-1)?.reconnecting).toBe(false);
  socket.close();
  socket.deliver(pending);
  expect(report).toHaveBeenCalledTimes(1);
});

function fixedView(left: number) {
  const startsAt = epoch + left - 123000;
  const config = {teamCount:2, teamSize:2, wordsPerLeg:1, signupMinutes:5, packId:"preset-ja-daily"} as const;
  const word = {id:"preset-ja-daily-w-1",display:"時計",reading:"とけい"};
  const view: TournamentView = {...lobby, phase:"playing", closesAt:epoch+3600000,
    match:{...matchExample, config:{mode:"relay",teamCount:2,teamSize:2,wordsPerLeg:1,signupMinutes:5}},
    roster:relayFrame("player",1).roster,
    fixedRelay:{id:"test", config, startsAt, deadline:epoch+left,
      me:{team:"blue",leg:1,ready:true,seat:"here",seatVersion:1,phase:"active",turn:{startsAt,words:[word]}}}};
  return {view, word};
}

function visibility() {
  const hidden = vi.spyOn(document,"hidden","get").mockReturnValue(false);
  return (value: boolean) => act(() => {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function watchChannel(access: Control | Seat, initiallyHidden = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const hide = visibility();
  hide(initiallyHidden);
  const target = document.createElement("div"), root = createRoot(target);
  stop.push(() => act(() => root.unmount()));
  let current: Link | undefined;
  function Screen() {
    current = useRoom(access, vi.fn());
    return current?.view ? createElement(FixedWatch,{link:current}) : null;
  }
  await act(async () => root.render(createElement(Screen)));
  const socket = sockets.at(-1)!;
  socket.onopen?.();
  const {view} = fixedView(123000);
  view.role = access.role;
  const match = view.fixedRelay!;
  match.me = access.role === "player" ? {...match.me!,phase:"done",turn:undefined} : undefined;
  let sequence = 0;
  const state = (syncId?:number, sampleVersion = 1, channel = socket, step = 1, lag = 0) => act(() => {
    const now = epoch + performance.now() - lag;
    match.watch = {issuedAt:now,expiresAt:now+3000,sampleVersion,rows:[
      {team:"blue",leg:1,phase:"typing",completed:0,total:0,passages:[]},
      {team:"white",leg:1,phase:"typing",completed:0,total:0,passages:[]},
    ]};
    channel.deliver({type:"state",sequence:sequence+=step,now,view,syncId});
  });
  state();
  const pong = () => act(async () => { await socket.pong(); });
  await pong();
  await pong();
  return {socket,hide,state,pong,match,link:()=>current,
    requests:()=>socket.sent.filter(m=>m.type==="sync").map(m=>m.syncId),
    waiting:()=>expect(target.textContent).toContain("速報の更新を待っています。"),
    visible:()=>expect(target.textContent).toContain("チーム速報")};
}

it.each([player,director])("requires both the resume response and clock on $role", async access => {
  const {hide,state,pong,requests,waiting,visible,link} = await watchChannel(access);
  hide(true);
  state();
  hide(false);
  hide(false);
  if (access.role === "player") await pong();
  waiting();
  expect(requests()).toEqual([1]);
  state(undefined,1,undefined,1,10);
  state(99);
  waiting();
  state(1,2);
  if (access.role === "director") {
    waiting();
    await pong();
  }
  visible();
  state(undefined,4);
  state(undefined,3);
  expect(link()?.view?.fixedRelay?.watch?.sampleVersion).toBe(4);
  expect(link()?.syncId).toBe(0);
  visible();
});

it.each([true,false])("ignores superseded resume responses (old first %s)", async oldFirst => {
  const {hide,state,pong,requests,waiting,visible,link} = await watchChannel(player,true);
  await pong();
  hide(false);
  hide(true);
  hide(false);
  expect(requests()).toEqual([1,2]);
  if (oldFirst) state(1);
  waiting();
  state(2,2);
  if (!oldFirst) state(1,9);
  expect(link()?.view?.fixedRelay?.watch?.sampleVersion).toBe(2);
  visible();
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  hide(true);
  hide(false);
  expect(requests()).toHaveLength(2);
});

it.each([true,false])("separates normal and watch sync (gap first %s)", async gapFirst => {
  const {socket,hide,state,pong,requests,waiting,visible,link} = await watchChannel(director);
  await pong();
  hide(true);
  if (!gapFirst) hide(false);
  state(undefined,1,socket,2);
  if (gapFirst) hide(false);
  const normal = gapFirst ? 1 : 2;
  expect(requests()).toHaveLength(normal);
  state(gapFirst ? 99 : 1);
  expect(link()?.view).toBeUndefined();
  state(normal);
  waiting();
  expect(requests().at(-1)).toBe(normal+1);
  state(normal+1);
  visible();
});

it("holds only the watch after a failed send and refuses an unverified seat", async () => {
  const {hide,state,pong,requests,waiting,visible,socket,match,link} = await watchChannel(player);
  await pong();
  visible();
  hide(true);
  waiting();
  vi.spyOn(socket,"send").mockImplementationOnce(() => { throw Error("offline"); });
  hide(false);
  state();
  state(1);
  waiting();
  expect(link()?.reconnecting).toBe(false);
  expect(requests()).toEqual([]);
  hide(true); hide(false);
  expect(requests()).toEqual([2]);
  match.me!.seatVersion++;
  state(2);
  waiting();
  match.me!.seatVersion--;
  state();
  waiting();
  expect(requests()).toEqual([2,3]);
  state(3);
  visible();
});

it("rejects the old socket even when the new watch request has the same number", async () => {
  const {hide,state,pong,socket,waiting,visible} = await watchChannel(player);
  await pong();
  hide(true); hide(false);
  act(() => socket.close());
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  const next = sockets.at(-1)!;
  next.onopen?.();
  state(undefined,1,next);
  expect(next.sent).toContainEqual({type:"sync",syncId:1});
  await act(async () => { for (let i=0;i<3;i++) await next.pong(); });
  state(1,9,socket,0);
  waiting();
  state(1,2,next);
  visible();
});

it("does not extend a normal sync deadline on an obsolete watch response", async () => {
  const {hide,state,pong,socket} = await watchChannel(player);
  await pong();
  hide(true); hide(false);
  state(undefined,1,socket,2);
  act(() => { vi.advanceTimersByTime(LIVE_HEARTBEAT-1); });
  state(1);
  expect(socket.readyState).toBe(Channel.OPEN);
  act(() => { vi.advanceTimersByTime(1); });
  expect(socket.readyState).not.toBe(Channel.OPEN);
});

it("does not request a watch sync for a timed relay", async () => {
  const hide = visibility();
  const {socket} = await open();
  socket.deliver({type:"state",sequence:2,now:epoch,view:relayFrame("player")});
  hide(true); hide(false);
  expect(socket.sent.some(m=>m.type==="sync")).toBe(false);
});

it.each([true,false])("keeps typing and one submission (receipt before resume %s)", async before => {
  const hide = visibility();
  const {session,socket,finish} = await fixedChannel(123000,true);
  const play = session.play;
  hide(true); hide(false);
  expect(session.play).toBe(play);
  act(() => { finish(); });
  hide(true); hide(false);
  act(() => { vi.advanceTimersByTime(1000); session.tick(); });
  hide(true);
  const {id,leg,submission} = socket.sent.find(m=>m.type==="fixed-receipt")!;
  if (!before) hide(false);
  act(() => socket.deliver({type:"fixed-receipt",id,receipt:{id:submission,leg,arrivedAt:epoch,accepted:true}}));
  if (before) hide(false);
  expect(session.status).toBe("accepted");
  expect(socket.sent.filter(m=>m.type==="sync" || m.type==="fixed-submit" || m.type==="fixed-receipt")
    .map(m=>m.type)).toEqual(["fixed-submit","fixed-receipt"]);
});

function finishFixed(session: Turn["fixed"], word: {id:string}) {
  session.play!.finish({durationMs:700, correctKeys:5, missKeys:0, completedWords:1,
    maxCombo:5, missKeyCounts:{}, completedHints:[],
    wordLogs:[{wordId:word.id, completed:true, correctKeys:5, missKeys:0, completedAtMs:700}]});
}

it("resends only after missing on the same invited socket during a failed login check", async () => {
  vi.setSystemTime(epoch);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"), root=createRoot(host);
  const access=SeatAccess.issue(scopeExample,true,lobby.viewUntil,crypto.randomUUID());
  stop.push(()=>{ act(()=>root.unmount()); access.forget(); });
  const account={userId:"a",sessionId:"first"};
  const login=vi.spyOn(transport,"tournamentSession").mockResolvedValue(account);
  expect(access.seated({...scopeExample,status:"seated",seatNumber:4,seatVersion:1,
    loginRequired:true,expiresAt:lobby.viewUntil},account)).toBe(true);
  access.prepareInput();
  await act(async()=>root.render(createElement(PlayerArea,{access,onEnd:vi.fn()})));
  const socket=sockets[0], {view,word}=fixedView(123000);
  view.roster[0].organizer=false;
  await act(async()=>{
    socket.onopen?.();
    socket.deliver({type:"state",sequence:1,now:epoch,view});
    for(let i=0;i<3;i++) await socket.pong();
  });
  login.mockRejectedValue(new Error("offline"));
  await act(async()=>{ window.dispatchEvent(new Event("focus")); });
  const session=access.turn.fixed;
  expect(host.textContent).toContain("打鍵中はそのまま続けてください");
  await act(async()=>{ finishFixed(session,word); });
  const records=()=>socket.sent.filter(m=>m.type==="fixed-submit" || m.type==="fixed-receipt");
  const original=socket.sent.find(m=>m.type==="fixed-submit")!;
  expect(original).toMatchObject({id:"test",leg:1,submission:expect.any(String),logs:[[1,true,5]]});
  expect(records()).toEqual([original]);
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1000); session.tick(); });
  const query={type:"fixed-receipt",id:original.id,leg:original.leg,submission:original.submission,query:1} as const;
  expect(records()).toEqual([original,query]);
  expect(host.textContent).toContain("打鍵中はそのまま続けてください");
  await act(async()=>{ socket.deliver({...query,type:"fixed-missing"}); });
  expect(records()).toEqual([original,query,original]);
  await act(async()=>{
    socket.deliver({...query,type:"fixed-missing"});
    session.tick();
  });
  expect(records()).toEqual([original,query,original]);
  expect(host.textContent).toContain("打鍵中はそのまま続けてください");
  expect(access.turn.snapshot().suspended).toBeUndefined();
  expect(sockets).toHaveLength(1);
  expect(socket.readyState).toBe(Channel.OPEN);
});

async function fixedChannel(left = 123000, mounted = false, initialLag = 0) {
  const credentials = {...player, inputProof:"prepared"};
  const turn = new Turn(), session = turn.fixed;
  const {view,word} = fixedView(left);
  const state = (socket:Channel, sequence = 1, syncId?: number) =>
    socket.deliver({type:"state",sequence,now:epoch+performance.now(),view,syncId});
  if (mounted) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    stop.push(() => act(() => root.unmount()));
    function Screen() {
      const link = useRoom(credentials,vi.fn(),undefined,session.reply);
      useLayoutEffect(() => { if (link) turn.sync(credentials,link,vi.fn()); }, [link]);
      return null;
    }
    await act(async () => root.render(createElement(Screen)));
  } else {
    stop.push(connect(credentials,link => turn.sync(credentials,link,vi.fn()),vi.fn(),undefined,session.reply));
    await vi.advanceTimersByTimeAsync(0);
  }
  const socket = sockets.at(-1)!;
  socket.onopen?.();
  if (initialLag) vi.advanceTimersByTime(initialLag);
  act(() => socket.deliver({type:"state", sequence:1, now:epoch, view}));
  const finish = () => finishFixed(session,word);
  return {turn, session, socket, state, finish, view};
}

it.each(["missing", "pending", "silent", "login", "reconnect"] as const)(
  "sends the first due receipt query once after a gap (%s)", async mode => {
    const {turn, session, socket, finish, state} = await fixedChannel();
    for (let i = 0; i < 3; i++) await socket.pong();
    finish();
    const original = socket.sent.find(m => m.type === "fixed-submit")!;
    state(socket, 3);
    if (mode === "login") turn.suspend();
    await vi.advanceTimersByTimeAsync(1100);
    session.tick();
    expect(socket.sent.some(m => m.type === "fixed-receipt")).toBe(false);
    let current = socket;
    if (mode === "reconnect") {
      socket.close();
      await vi.advanceTimersByTimeAsync(400);
      current = sockets.at(-1)!;
      current.onopen?.();
      state(current);
    } else state(socket, 4, socket.sent.find(m => m.type === "sync")!.syncId);
    const queries = () => current.sent.filter(m => m.type === "fixed-receipt");
    const {id, leg, submission} = original;
    expect(queries()).toEqual([{type:"fixed-receipt", id, leg, submission, query:1}]);
    if (mode === "missing" || mode === "pending") {
      current.deliver({type:mode === "missing" ? "fixed-missing" : "fixed-pending", id, leg, submission, query:1});
    }
    // A second login check on the same socket must not start another query.
    turn.suspend();
    state(current, 6);
    state(current, 7, current.sent.filter(m => m.type === "sync").at(-1)!.syncId);
    await vi.advanceTimersByTimeAsync(1500);
    session.tick();
    expect(queries()).toHaveLength(1);
    const submissions = sockets.flatMap(s => s.sent.filter(m => m.type === "fixed-submit"));
    expect(submissions).toEqual(mode === "missing" ? [original, original] : [original]);
  });

it.each(["gap", "stale", "sync", "late pong", "disconnect", "before", "other race", "other deadline"] as const)(
  "keeps a proven fixed cutoff even without a displayable state (%s)", async mode => {
    const end = 2 * LIVE_HEARTBEAT + 200;
    const {session, socket, view, finish, state} = await fixedChannel(end, false, 200);
    const attempt = session.play!, match = view.fixedRelay!;
    const time = vi.spyOn(performance, "now").mockReturnValue(end);
    expect(attempt.deadlineMs).toBeGreaterThan(end + 100);
    if (mode === "sync") state(socket, 3);
    if (mode === "late pong") {
      socket.deliver({type:"pong", sent:socket.pings[0].sent, now:match.deadline});
    } else {
      const frame = {...match, ...(mode === "other race" && {id:"other"}),
        ...(mode === "other deadline" && {deadline:match.deadline + 1})};
      socket.deliver({type:"state", sequence:mode === "stale" ? 1 : 4,
        now:match.deadline - (mode === "before" ? 10 : 0), view:{...view, fixedRelay:frame}});
    }
    if (mode === "disconnect") socket.close();
    if (mode === "other race" || mode === "other deadline") {
      expect(attempt.schedule.roomEnded!()).toBe(false);
      return;
    }
    if (mode === "before") {
      time.mockReturnValue(end + 9);
      expect(attempt.schedule.roomEnded!()).toBe(false);
      time.mockReturnValue(end + 11);
    }
    finish();
    expect(attempt.phase).toBe("expired");
    expect(session.status).toBeUndefined();
    if (mode !== "disconnect") state(socket, 5, socket.sent.find(m => m.type === "sync")?.syncId);
    session.tick();
    expect(socket.sent.some(m => m.type === "fixed-submit")).toBe(false);
  });

it.each((["accepted","rejected","pending","missing"] as const).flatMap(answer =>
  [false, true].map(queried => ({answer, queried}))))(
  "keeps the first $answer reply across handoff (already queried: $queried)", async ({answer, queried}) => {
    const {session,socket,finish,state,view} = await fixedChannel(123000,true);
    act(() => {
      finish();
      if (queried) {
        vi.advanceTimersByTime(1000);
        session.tick();
      }
      expect(socket.sent.filter(m => m.type === "fixed-receipt")).toHaveLength(queried ? 1 : 0);
      view.fixedRelay!.me!.phase = "done";
      delete view.fixedRelay!.me!.turn;
      state(socket,2);
    });
    const {id,leg,submission,query} = socket.sent.find(m => m.type === "fixed-receipt")!;
    act(() => {
      state(socket,3);
      socket.deliver(answer === "accepted" || answer === "rejected"
        ? {type:"fixed-receipt",id,receipt:{id:submission,leg,arrivedAt:epoch,accepted:answer === "accepted"}}
        : {type:answer === "pending" ? "fixed-pending" : "fixed-missing",id,leg,submission,query});
    });
    expect(session.status).toBe(answer);
    expect(socket.sent.filter(m => m.type === "fixed-receipt")).toHaveLength(1);
    expect(socket.sent.filter(m => m.type === "fixed-submit")).toHaveLength(1);
  });

it.each(["accepted","rejected","pending","missing","reconnect"] as const)(
  "keeps an original lookup response across a state gap only on its own connection (%s)", async mode => {
    const {session,socket,finish,state} = await fixedChannel();
    for (let i=0; i<3; i++) await socket.pong();
    finish();
    session.check();
    const {id,leg,submission,query} = socket.sent.find(m => m.type === "fixed-receipt")!;
    state(socket,3);
    const sync = socket.sent.find(m => m.type === "sync")!;
    const reply: LiveDown = mode === "pending" || mode === "missing"
      ? {type:mode === "pending" ? "fixed-pending" : "fixed-missing",id,leg,submission,query}
      : {type:"fixed-receipt",id,receipt:{id:submission,leg,arrivedAt:epoch,accepted:mode === "accepted"}};
    socket.deliver(reply);
    expect(session.status).toBe("checking");
    if (mode === "reconnect") {
      socket.close();
      await vi.advanceTimersByTimeAsync(400);
      const next = sockets.at(-1)!;
      next.onopen?.();
      state(next);
      socket.deliver(reply);
      expect(session.status).toBe("checking");
      expect(next.sent.filter(m => m.type === "fixed-receipt")).toMatchObject([{submission,query:query!+1}]);
      expect(next.sent.some(m => m.type === "fixed-submit")).toBe(false);
      return;
    }
    state(socket,4,sync.syncId);
    expect(session.status).toBe(mode === "missing" ? "sent" : mode);
    expect(session.canRetry).toBe(mode === "rejected");
    expect(socket.sent.filter(m => m.type === "fixed-receipt")).toHaveLength(1);
    const sends = socket.sent.filter(m => m.type === "fixed-submit");
    expect(sends).toHaveLength(mode === "missing" ? 2 : 1);
    if (mode === "missing") expect(sends[0]).toEqual(sends[1]);
  });

it.each((["accepted","rejected","pending","missing"] as const).flatMap(answer =>
  [false,true].map(syncing => ({answer,syncing}))))(
  "keeps $answer through a login recheck on the same socket (syncing $syncing)", async ({answer,syncing}) => {
    const {turn,session,socket,finish,state} = await fixedChannel();
    for (let i=0; i<3; i++) await socket.pong();
    finish();
    session.check();
    const {id,leg,submission,query} = socket.sent.find(m => m.type === "fixed-receipt")!;
    turn.suspend();
    if (syncing) state(socket,3);
    socket.deliver(answer === "accepted" || answer === "rejected"
      ? {type:"fixed-receipt", id, receipt:{id:submission,leg,arrivedAt:epoch,accepted:answer === "accepted"}}
      : {type:answer === "pending" ? "fixed-pending" : "fixed-missing", id, leg, submission, query});
    expect(session.status).toBe("checking");
    expect(session.canRetry).toBe(false);
    if (syncing) state(socket,4,socket.sent.find(m => m.type === "sync")!.syncId);
    else state(socket,2);
    expect(session.status).toBe(answer === "missing" ? "sent" : answer);
    expect(session.canRetry).toBe(answer === "rejected");
    expect(socket.sent.filter(m => m.type === "fixed-receipt")).toHaveLength(1);
    expect(socket.sent.filter(m => m.type === "fixed-submit")).toHaveLength(answer === "missing" ? 2 : 1);
  });

it.each(["active","done"] as const)("requires the post-withdrawal state even with a delayed push (%s)", async phase => {
  const {session,socket,state,view} = await fixedChannel();
  const hide = visibility();
  session.play!.withdraw("unable");
  await vi.advanceTimersByTimeAsync(1000);
  session.tick();
  const request = socket.sent.find(m => m.type === "sync")!;
  hide(true); hide(false);
  expect(socket.sent.filter(m=>m.type==="sync")).toHaveLength(1);
  state(socket,2);
  expect(session.canRepeatWithdrawal).toBe(false);
  session.repeatWithdrawal();
  expect(request.syncId).toBeDefined();
  state(socket,3,request.syncId!+1);
  expect(session.canRepeatWithdrawal).toBe(false);
  view.fixedRelay!.me!.phase = phase;
  if (phase === "done") delete view.fixedRelay!.me!.turn;
  state(socket,4,request.syncId);
  expect(session.canRepeatWithdrawal).toBe(phase === "active");
  expect(socket.sent.filter(m => m.type === "fixed-withdraw")).toHaveLength(1);
});

it.each(["offline","closing","exception","deadline"] as const)(
  "sends an unsent finish on the first safe return sample (%s)", async mode => {
    const {session,socket,state,finish} = await fixedChannel(mode === "deadline" ? 660 : 800);
    if (mode === "offline" || mode === "deadline") socket.close();
    if (mode === "closing") socket.readyState = 2;
    if (mode === "exception") vi.spyOn(socket,"send").mockImplementationOnce(() => {throw Error("closed");});
    finish();
    expect(session.status).toBe("unsent");
    const key = session.play!.pendingCheck()!.request;
    if (mode === "closing") socket.close();
    await vi.advanceTimersByTimeAsync(400);
    const next = sockets.at(-1)!;
    next.onopen?.();
    await vi.advanceTimersByTimeAsync(250);
    state(next);
    expect(next.sent.map(m => m.type)).toEqual(["auth","ping"]);
    await next.pong();
    const record = () => next.sent.filter(m => m.type === "fixed-submit" || m.type === "fixed-receipt");
    if (mode === "deadline") return expect(record()).toEqual([]);
    expect(record()).toMatchObject([{...key,type:"fixed-submit",logs:[[1,true,5]]}]);
    await next.pong();
    await next.pong();
    expect(record()).toHaveLength(1);
  });

it.each(["missing","rejected","withdrawal"] as const)(
  "refreshes fixed controls when a clock reply restores a safe deadline (%s)", async mode => {
    const {session,socket,state,finish} = await fixedChannel();
    for (let i=0; i<3; i++) await socket.pong();
    const available = () => mode === "missing" ? session.canCheck :
      mode === "rejected" ? session.canRetry : session.canRepeatWithdrawal;
    let shown = false;
    stop.push(session.subscribe(() => { shown = available(); }));
    if (mode === "withdrawal") session.play!.withdraw("unable");
    else finish();
    vi.setSystemTime(Date.now()+50);
    if (mode === "withdrawal") {
      await vi.advanceTimersByTimeAsync(1000);
      session.tick();
      state(socket,2,socket.sent.find(m => m.type === "sync")!.syncId);
    } else {
      const {id,leg,submission} = session.play!.pendingCheck()!.request;
      if (mode === "missing") {
        session.check();
        socket.deliver({type:"fixed-missing",id,leg,submission,query:1});
      } else socket.deliver({type:"fixed-receipt",id,receipt:{id:submission,leg,arrivedAt:epoch,accepted:false}});
    }
    expect(shown).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.pings).toHaveLength(4);
    await socket.pong();
    expect(shown).toBe(true);
    expect(socket.sent.filter(m => m.type === "fixed-submit" || m.type === "fixed-withdraw")).toHaveLength(1);
  });

it.each(["here", "elsewhere"] as const)("uses the latest fixed leg when the start timer and a state arrive together (%s)", async seat => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  stop.push(() => act(() => root.unmount()));
  const credentials = {...player, inputProof:"prepared"};
  const turn = new Turn();
  function Screen() {
    const link = useRoom(credentials, vi.fn());
    useLayoutEffect(() => { if (link) turn.sync(credentials, link, vi.fn()); }, [link]);
    return null;
  }
  await act(async () => root.render(createElement(Screen)));
  const socket = sockets.at(-1)!;
  const startsAt = epoch + 4000;
  const config = {teamCount:2, teamSize:2, wordsPerLeg:1, signupMinutes:5, packId:"preset-ja-daily"} as const;
  const view: TournamentView = {...lobby, phase:"playing", closesAt:epoch+3600000,
    match:{...matchExample, config:{mode:"relay",teamCount:2,teamSize:2,wordsPerLeg:1,signupMinutes:5}},
    roster:relayFrame("player",1).roster,
    fixedRelay:{id:"test", config, startsAt, deadline:startsAt+123000,
      me:{team:"blue",leg:1,ready:true,seat:"here",seatVersion:1,phase:"active",
        turn:{startsAt,words:[{id:"preset-ja-daily-w-1",display:"時計",reading:"とけい"}]}}}};
  await act(async () => {
    socket.onopen?.();
    socket.deliver({type:"state", sequence:1, now:epoch, view});
    for (let i = 0; i < 3; i++) await socket.pong();
  });
  const play = turn.fixed.play!;
  await act(async () => { await vi.advanceTimersByTimeAsync(Math.ceil(play.schedule.startMs - performance.now())); });
  act(() => {
    const me = view.fixedRelay!.me!;
    me.seat = seat;
    if (seat === "elsewhere") delete me.turn;
    socket.deliver({type:"state", sequence:2, now:epoch+performance.now(), view});
    // The countdown callback can run before React paints the new frame.
    play.schedule.confirmStart!(performance.now());
  });
  expect(socket.sent.filter(m => m.type === "fixed-start")).toEqual(
    seat === "here" ? [{type:"fixed-start",id:"test",leg:1}] : []);
});
