// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import type { FixedRelayInput, FixedRelayView } from "../../shared/fixed-relay-live";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { Seat, TournamentView } from "../../shared/tournament/live";
import { RoomClock } from "../live/clock";
import type { Link } from "./connection";
import { FixedStage, FixedWatch } from "./FixedRelay";
import { Turn } from "./turn";

const epoch = 1_900_000_000_000;
const seat: Seat = {...scopeExample, role:"player", seatNumber:4, seatVersion:1,
  screenProof:"original", inputProof:"prepared", returnProof:"current"};
const config = {...FIXED_RELAY_DEFAULTS, teamSize: 2, wordsPerLeg: 1};
const word = {id:config.packId+"-w-1", display:"時計", reading:"とけい"};
const completed = {durationMs:700, correctKeys:5, missKeys:0, completedWords:1, maxCombo:5, missKeyCounts:{},
  wordLogs:[{wordId:word.id, completed:true, correctKeys:5, missKeys:0, completedAtMs:700}], completedHints:[]};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const target = document.createElement("div");
  const root = createRoot(target);
  return {target, root, close: () => act(() => root.unmount())};
}

function game() {
  const clock = new RoomClock();
  for (let i = 0; i < 3; i++) clock.measure(0, epoch, 0);
  const me: NonNullable<FixedRelayView["me"]> = {team:"blue", leg:1, seatVersion:1, seat:"here",
    ready:true, phase:"active", turn:{startsAt:epoch, words:[word]}};
  const race: FixedRelayView = {id:"race", config, startsAt:epoch, deadline:epoch+123000, me};
  const view: TournamentView = {...scopeExample, role:"player", tournament:tournamentExample,
    match: {...matchExample, config:{mode:"relay", teamCount:2, teamSize:2, signupMinutes:15, wordsPerLeg:1}},
    revision:4, noticeVersion:2, startBy:epoch, viewUntil:epoch+3600000, eraseBy:epoch+86400000, closesAt:epoch+200000,
    hostConfirmed:true, canStart:false, phase:"playing", fixedRelay:race,
    roster:[{seatNumber:4,name:"葵",team:"blue",leg:1,confirmed:true, connected:true, self:true, organizer:false}]};
  const messages: FixedRelayInput[] = [];
  const link: Link = {view, clock, reconnecting:false, race:vi.fn(),
    refresh:vi.fn(() => { link.syncId = (link.syncId ?? 0) + 1; return true; }),
    fixed:m => { messages.push(m); return true; }};
  const turn = new Turn();
  const sync = (change:Partial<typeof me> = {}, owner = seat) => turn.sync(owner,
    {...link,view:{...view, fixedRelay:{...race, me:{...me, ...change}}}}, vi.fn());
  const offline = () => {
    turn.sync(seat, {clock, reconnecting:true}, vi.fn());
    link.race = vi.fn();
  };
  sync();
  const play = turn.fixed.play!;
  const submit = () => {
    play.finish(completed);
    const input = messages.find(m => m.type === "fixed-submit")!;
    return {id:input.id, leg:input.leg, submission:input.submission};
  };
  return {turn, session:turn.fixed, sync, offline, messages, submit, play, link};
}

it.each([-1500, 2000])("uses the first authenticated time after a missed cue (start offset %i ms)", offset => {
  const {link, messages} = game();
  const turn = new Turn();
  link.clock.reset({sentMs:0, serverMs:epoch});
  link.view!.fixedRelay!.me!.turn!.startsAt = epoch + offset;
  turn.sync(seat, link, vi.fn());
  expect(turn.fixed.play).toBeUndefined();
  expect(turn.fixed.online).toBe(false);

  // Authentication bounds room time before any ping has returned.
  link.clock.estimate(epoch, 0);
  turn.sync(seat, link, vi.fn());
  expect(link.clock.ready).toBe(false);
  const attempt = turn.fixed.play!;
  expect(attempt).toBeDefined();
  expect(attempt.schedule.startMs).toBeCloseTo(offset, 0);
  expect(turn.fixed.online).toBe(true);
  const {root, target, close} = mount();
  try {
    act(() => root.render(createElement(FixedWatch, {link})));
    expect(target.textContent).toBe("");
  } finally { close(); }
  expect(messages).toEqual([]);
  if (offset > 0) vi.advanceTimersByTime(Math.ceil(attempt.schedule.startMs));
  expect(attempt.schedule.confirmStart!(performance.now())).toBe(true);
  expect(messages.map(m => m.type)).toEqual(["fixed-start"]);
  for (let i = 0; i < 3; i++) link.clock.measure(0, epoch, 0);
  turn.sync(seat, link, vi.fn());
  expect(turn.fixed.play).toBe(attempt);
  expect(messages).toHaveLength(1);
});

it("uses the first state to check the old submission without assuming there is time to retry", () => {
  const {link, offline, sync, submit, session, messages} = game();
  const key = submit();
  offline();
  link.clock.reset({sentMs:0, serverMs:epoch+122900});
  vi.advanceTimersByTime(150);
  link.clock.estimate(epoch+122900, performance.now());
  sync();
  expect(messages[1]).toEqual({...key, type:"fixed-receipt", query:1});
  session.reply({...key, type:"fixed-missing", query:1});
  expect(messages).toHaveLength(2);
  expect(session.status).toBe("missing");
});

it("retains an unsent finish and sends it once on the same input screen", () => {
  const {offline, sync, play, messages, session} = game();
  offline();
  play.finish(completed);
  expect(messages).toEqual([]);
  sync();
  sync();
  expect(session.play).toBe(play);
  expect(messages).toMatchObject([{type:"fixed-submit", logs:[[1,true,5]]}]);
});

it("looks up a sent finish once on timeout and only resends a confirmed missing receipt", () => {
  const {submit, messages, session, play, sync} = game();
  const key = submit();
  vi.advanceTimersByTime(1200);
  session.tick();
  vi.advanceTimersByTime(8000);
  session.tick();
  expect(messages.map(m => m.type)).toEqual(["fixed-submit", "fixed-receipt"]);
  session.reply({...key, type:"fixed-pending", query:1});
  session.reply({...key, type:"fixed-missing", query:1, id:"other"});
  sync();
  expect(messages).toHaveLength(2);
  session.check();
  session.reply({...key, type:"fixed-missing", query:2});
  session.reply({...key, type:"fixed-missing", query:2});
  expect(messages).toHaveLength(4);
  expect(messages[3]).toEqual(messages[0]);
  session.reply({type:"fixed-receipt",id:key.id,receipt:{leg:key.leg,id:key.submission,arrivedAt:epoch+1000,accepted:true}});
  expect(play.phase).toBe("accepted");
  session.retry();
  expect(messages).toHaveLength(4);
});

it("keeps the first receipt check scheduled until it is actually sent", () => {
  const {link, submit, messages, session, sync} = game();
  const key = submit();
  link.fixed = vi.fn(link.fixed!).mockReturnValueOnce(false);
  sync();
  vi.advanceTimersByTime(1000);
  session.tick();
  expect(session.status).toBe("sent");
  session.tick();
  session.tick();
  expect(messages.slice(1)).toEqual([{...key, type:"fixed-receipt", query:1}]);
});

it("requires a current lookup for each resend, even when multiple answers are delayed", () => {
  const {submit, messages, session} = game();
  const key = submit();
  session.check();
  session.check();
  const missing = (query:number) => session.reply({...key, type:"fixed-missing", query});
  missing(1);
  expect(messages).toHaveLength(3);
  missing(2);
  expect(messages[3]).toEqual(messages[0]);
  session.check();
  missing(2);
  session.reply({...key, type:"fixed-pending", query:1});
  expect(session.status).toBe("checking");
  expect(messages).toHaveLength(5);
  expect(session.canCheck).toBe(true);
  session.check();
  missing(3);
  expect(messages).toHaveLength(6);
  missing(4);
  expect(messages[6]).toEqual(messages[0]);
  expect(messages.filter(m => m.type === "fixed-receipt").map(m => m.query)).toEqual([1,2,3,4]);
});

it.each(["waiting", "pending", "resent"] as const)(
  "does not restart automatic receipt checks on handoff (%s)", mode => {
    const {submit, messages, session, sync} = game();
    const key = submit();
    vi.advanceTimersByTime(1000);
    session.tick();
    if (mode !== "waiting") session.reply({...key, type:mode === "pending" ? "fixed-pending" : "fixed-missing", query:1});
    sync({phase:"done", turn:undefined});
    vi.advanceTimersByTime(1200);
    session.tick();
    expect(messages.filter(m => m.type === "fixed-receipt")).toEqual([{...key, type:"fixed-receipt", query:1}]);
    expect(messages.filter(m => m.type === "fixed-submit")).toHaveLength(mode === "resent" ? 2 : 1);
  });

it("keeps a pending receipt through deadline resyncs and checks only on return or request", () => {
  const {submit, turn, session, messages, sync, link} = game();
  const key = submit();
  vi.advanceTimersByTime(123001);
  const past = {phase:"done", turn:undefined} as const;
  sync(past);
  session.reply({...key, type:"fixed-pending", query:1});
  for (let i=0; i<2; i++) {
    turn.sync(seat, {clock:link.clock, reconnecting:true}, vi.fn());
    sync(past);
  }
  expect(messages).toHaveLength(2);
  expect(session.status).toBe("pending");
  session.check();
  expect(messages).toHaveLength(3);
  link.race = vi.fn();
  sync(past);
  sync(past);
  expect(messages).toHaveLength(4);
});

it("looks up a previously sent record after a failed resend instead of treating it as unsent", () => {
  const {session, link, submit, messages, offline, sync} = game();
  const key = submit();
  session.check();
  const send = link.fixed!;
  link.fixed = m => m.type !== "fixed-submit" && send(m);
  sync();
  session.reply({...key, type:"fixed-missing", query:1});
  expect(session.status).toBe("missing");
  offline();
  link.fixed = send;
  sync();
  expect(messages.map(m => m.type)).toEqual(["fixed-submit","fixed-receipt","fixed-receipt"]);
  expect(messages[2]).toEqual({...key, type:"fixed-receipt", query:2});
});

it("checks a sent finish on return, and only starts a new ID on explicit retry after refusal", () => {
  const {submit, messages, session, sync, offline} = game();
  const key = submit();
  offline();
  session.retry();
  sync();
  expect(messages[1]).toEqual({...key, type:"fixed-receipt", query:1});
  session.reply({type:"fixed-receipt",id:key.id,receipt:{leg:1,id:key.submission,arrivedAt:epoch+1000,accepted:false}});
  expect(messages).toHaveLength(2);
  session.retry();
  expect(messages[2]).toMatchObject({type:"fixed-submit", logs:[[1,true,5]]});
  expect(messages[2]).not.toEqual(messages[0]);
});

it.each(["another page","changed proof","wrong seat","different leg","finished","late"] as const)(
  "does not replay logs when the same leg is unconfirmed (%s)", mode => {
    const {submit, session, messages, offline, sync} = game();
    const key = submit();
    offline();
    if (mode === "late") vi.advanceTimersByTime(123001);
    if (mode === "another page") sync({seat:"elsewhere"});
    else if (mode === "changed proof") sync({}, {...seat, inputProof:"replacement"});
    else if (mode === "wrong seat") sync({}, {...seat, seatNumber:3});
    else if (mode === "different leg") sync({leg:2});
    else if (mode === "finished") sync({phase:"done",turn:undefined});
    else sync();
    session.reply({...key, type:"fixed-missing", query:1});
    session.retry();
    session.tick();
    expect(messages.filter(m => m.type === "fixed-submit")).toHaveLength(1);
    if (mode !== "finished" && mode !== "late") expect(messages).toHaveLength(1);
  });

it("retains a frozen submission on reauthentication only with the same screen and renewed seat", () => {
  const {turn, session, submit, sync, messages} = game();
  const key = submit();
  turn.suspend();
  session.check();
  expect(messages).toHaveLength(1);
  sync({seatVersion:2}, {...seat, seatVersion:2, returnProof:"new"});
  expect(messages[1]).toEqual({...key, type:"fixed-receipt", query:1});
  turn.clear();
  session.reply({...key, type:"fixed-missing", query:1});
  expect(messages).toHaveLength(2);
  expect(session.play).toBeUndefined();
});

it.each(["withdrawn","unable"] as const)(
  "requires fresh state after login resumes on the same socket (%s)", reason => {
    const {turn,play,messages,link,session,sync} = game();
    play.withdraw(reason);
    turn.suspend();
    sync();
    session.repeatWithdrawal();
    expect(messages).toHaveLength(1);
    expect(session.canRepeatWithdrawal).toBe(false);
    vi.advanceTimersByTime(1100);
    session.tick();
    expect(link.refresh).toHaveBeenCalledTimes(1);
    sync();
    expect(session.canRepeatWithdrawal).toBe(true);
    session.repeatWithdrawal();
    expect(messages).toEqual([messages[0],messages[0]]);
  });

it("does not repeat a withdrawal if a sync was not actually sent", () => {
  const {play, messages, link, session, sync} = game();
  play.withdraw("unable");
  vi.mocked(link.refresh!).mockReturnValueOnce(false);
  vi.advanceTimersByTime(1500);
  session.tick();
  sync();
  expect(session.canRepeatWithdrawal).toBe(false);
  session.tick();
  expect(link.refresh).toHaveBeenCalledTimes(2);
  sync();
  expect(session.canRepeatWithdrawal).toBe(true);
  expect(messages).toHaveLength(1);
});

it("checks the fresh leg before repeating the same withdrawal and stops after handoff", () => {
  const {play, messages, link, session, sync} = game();
  play.withdraw("unable");
  vi.advanceTimersByTime(1500);
  session.tick();
  expect(link.refresh).toHaveBeenCalledTimes(1);
  expect(messages).toHaveLength(1);
  sync();
  session.repeatWithdrawal();
  expect(messages).toEqual([messages[0],messages[0]]);
  sync({phase:"done",turn:undefined});
  session.repeatWithdrawal();
  expect(messages).toHaveLength(2);
});

it.each([true, false])("keeps the original decision visible after handoff (accepted=%s)", accepted => {
  const {submit, offline, sync, session, messages} = game();
  const key = submit();
  offline();
  sync({phase:"done", turn:undefined});
  const {root, target, close} = mount();
  try {
    act(() => root.render(createElement(FixedStage, {turn:session, blocked:false})));
    expect(target.textContent).toContain("提出の結果は未確認");
    act(() => session.reply({type:"fixed-receipt", id:key.id,
      receipt:{leg:key.leg, id:key.submission, arrivedAt:epoch+1000, accepted}}));
    expect(target.textContent).toContain(accepted ? "提出を確認しました" : "提出は不採用です");
    expect(target.querySelector("button")).toBeNull();
    expect(messages).toHaveLength(2);
  } finally { close(); }
});

it("keeps a confirmed rejection visible if the local deadline precedes the next state", () => {
  const {submit, session} = game();
  const key = submit();
  session.reply({type:"fixed-receipt",id:key.id,receipt:{leg:key.leg,id:key.submission,arrivedAt:epoch,accepted:false}});
  const {root,target,close} = mount();
  try {
    act(() => root.render(createElement(FixedStage,{turn:session,blocked:false})));
    expect(target.textContent).toContain("再提出できます");
    act(() => { vi.advanceTimersByTime(123100); session.tick(); });
    expect(target.textContent).toContain("提出は不採用です");
    expect(target.textContent).not.toContain("再提出できます");
    expect(target.querySelector("button")).toBeNull();
  } finally { close(); }
});

it("does not offer a resend or another query for a confirmed missing record after handoff", () => {
  const {submit, offline, sync, session, messages} = game();
  const key = submit();
  offline();
  sync({phase:"done",turn:undefined});
  session.reply({...key, type:"fixed-missing", query:1});
  expect(session.status).toBe("missing");
  expect(session.canCheck).toBe(false);
  session.check();
  expect(messages).toHaveLength(2);
});

it("does not ask about an unsent record while waiting for a fresh time sample", () => {
  const {play, offline, sync, session, messages, link} = game();
  offline();
  play.finish(completed);
  link.gameTiming = () => ({upper:Infinity, lower:-Infinity, earliestEnd:0, midpointEnd:0, awaitingSample:true});
  sync();
  expect(session.canCheck).toBe(false);
  expect(messages).toHaveLength(0);
  delete link.gameTiming;
  sync();
  expect(messages.map(m => m.type)).toEqual(["fixed-submit"]);
});

it("marks a lagging row as waiting when the latest room time overtakes the clock estimate", () => {
  const {link} = game();
  const {clock} = link;
  clock.reset();
  // Each pong takes 600 ms on the way back. A fresh board then arrives
  // without delay and raises the lower bound above the midpoint estimate.
  for (const sent of [0, 1000, 2000]) clock.measure(sent, epoch + sent, sent + 600);
  vi.advanceTimersByTime(5000);
  clock.estimate(epoch + 5000, performance.now());
  const match = link.view!.fixedRelay!;
  match.me = {...match.me!, phase:"waiting", leg:2, turn:undefined};
  match.config = {...match.config, wordsPerLeg:2};
  match.watch = {issuedAt:epoch+5000, expiresAt:epoch+8000, sampleVersion:1, rows:[
    {team:"blue", leg:1, phase:"typing", at:epoch+2100, completed:1, total:1, passages:[]},
    {team:"white", leg:1, phase:"typing", at:epoch+5000, completed:0, total:0, passages:[]},
  ]};
  const {root, target, close} = mount();
  try {
    act(() => root.render(createElement(FixedWatch, {link})));
    const blue = target.querySelector('[data-exchange-team="blue"]')!;
    expect(blue.textContent).toContain("打鍵中");
    act(() => { vi.advanceTimersByTime(200); });
    expect(clock.now()).toBe(epoch + 4900);
    expect(clock.lowerBound()).toBeGreaterThanOrEqual(epoch + 5199);
    expect(blue.textContent).toContain("更新待ち");
    expect(blue.textContent).toContain("1/2題");
    expect(target.querySelector('[data-exchange-team="white"]')!.textContent).toContain("打鍵中");
  } finally { close(); }
});

it.each(["timeout", "wake", "own turn", "before paint", "clock sample", "resume grant"] as const)("hides stale or ineligible progress (%s)", mode => {
  const {link} = game();
  const match = link.view!.fixedRelay!;
  const active = match.me!;
  match.me = {...active, phase:"waiting", leg:2, turn:undefined};
  match.watch = {issuedAt:epoch, expiresAt:epoch+3000, sampleVersion:1, rows:[
    {team:"blue", leg:1, phase:"typing", completed:0, total:0, passages:[]},
    {team:"white", leg:1, phase:"typing", completed:0, total:0, passages:[]},
  ]};
  const {root, target, close} = mount();
  try {
    if (mode === "resume grant") {
      let reads = 0;
      link.canShowFixedWatch = () => ++reads === 1;
      act(() => root.render(createElement(FixedWatch, {link})));
      expect(target.textContent).toContain("速報の更新を待っています。");
      act(() => root.render(createElement(FixedWatch, {link:{...link}})));
      expect(target.textContent).not.toContain("チーム速報");
      link.canShowFixedWatch = () => true;
      act(() => root.render(createElement(FixedWatch, {link:{...link}})));
      expect(target.textContent).toContain("チーム速報");
      return;
    }
    if (mode === "before paint" || mode === "clock sample") {
      let reads = 0;
      link.gameTiming = () => ({upper:epoch + (++reads === 1 ? 2999 : 3000),
        lower:epoch, earliestEnd:3000, midpointEnd:3000, awaitingSample:mode === "clock sample" && reads > 1});
      act(() => root.render(createElement(FixedWatch, {link})));
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(target.textContent).toContain("速報の更新を待っています");
      delete link.gameTiming;
      act(() => root.render(createElement(FixedWatch, {link:{...link}})));
      expect(target.textContent!.includes("チーム速報")).toBe(mode === "clock sample");
      return;
    }
    act(() => root.render(createElement(FixedWatch, {link})));
    expect(target.textContent).toContain("次はあなたの番です");
    if (mode === "timeout") {
      act(() => { vi.advanceTimersByTime(3000); });
    } else if (mode === "wake") {
      const wall = Date.now();
      vi.setSystemTime(wall + 5000);
      act(() => { window.dispatchEvent(new Event("pageshow")); });
      vi.setSystemTime(wall);
      act(() => root.render(createElement(FixedWatch, {link})));
    } else {
      match.me = active;
      act(() => root.render(createElement(FixedWatch, {link})));
    }
    expect(target.textContent).not.toContain("チーム速報");
  } finally { close(); }
});
