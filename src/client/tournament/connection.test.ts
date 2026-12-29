// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_HEARTBEAT } from "../../shared/room-live";
import { matchExample, resultExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { Control, LiveDown, LiveUp, Seat, TournamentView } from "../../shared/tournament/live";
import { connect, type Link } from "./connection";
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
