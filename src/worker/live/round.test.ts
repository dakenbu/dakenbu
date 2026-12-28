import { describe, expect, it } from "vitest";
import type { LiveLobby } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import { freezePack } from "./pack";
import { Progress } from "./progress";
import {
  action, advance, closeLobby, disconnected, heartbeat, nextDeadline, openLobby,
  startRound, submit, viewFor, type Game, type RoomState, type Viewer,
} from "./round";

const t = Date.parse("2026-12-20T12:00:00+09:00");
const pack = freezePack({
  id: "custom", title: "英字", words: ["a", "b", "c"].map(id => ({ id, display: id, reading: id })),
}, t);
const owner: Viewer = { owner: true, tab: "host-secret" };
const member = (i: number, name = `部員${i}`): Viewer => ({
  owner: false, member: { id: `id-${i}`, nickname: name }, tab: `secret-${i}`,
});
const a = member(0, "田中"), b = member(1, "田中"), c = member(2), d = member(3);
function lobby(people: Viewer[] = []) {
  const state: RoomState = { version: 0 };
  expect(openLobby(state, pack, t)).toBeUndefined();
  const id = state.round!.id;
  for (const person of people) {
    expect(action(state, id, person, "join", t)).toBeUndefined();
    expect(action(state, id, person, "ready", t)).toBeUndefined();
  }
  return { state, id, see: (viewer = owner) => viewFor(state, viewer).round as LiveLobby };
}
function practice(people = [a, b]) {
  const { state, id } = lobby(people);
  expect(startRound(state, id, pack, t)).toBeUndefined();
  const game = state.round as Game;
  return { state, id, game, end: game.endsAt };
}
function leave(state: RoomState, id: string, viewer: Viewer, now: number) {
  return action(state, id, viewer, "leave", now, viewFor(state, viewer).round?.seatVersion);
}
function record(correctKeys: number): WordPlayLog[] {
  return [{ wordId: pack.words[0].id, completed: false, completedAtMs: 60000, correctKeys, missKeys: 0 }];
}

describe("room-specific waiting list", () => {
  it("allows 2 to 20 ready players and reserves a separate place for a non-playing owner", () => {
    const { state, see, id } = lobby([a]);
    expect(openLobby(state, pack, t)).toBeTruthy();
    expect(startRound(state, id, pack, t)).toBeTruthy();
    expect(see().canStart).toBe(false);
    for (let i = 1; i < 20; i++) action(state, id, member(i), "join", t);
    expect(action(state, id, member(20), "join", t)).toContain("満員");
    expect(see().count).toBe(20);
    expect(see().readyCount).toBe(1);
    leave(state, id, member(1), t);
    expect(action(state, id, member(20), "join", t)).toBeUndefined();
    action(state, id, member(20), "ready", t);
    expect(see().canStart).toBe(true);
    expect(startRound(state, id, pack, t)).toBeUndefined();
    expect(viewFor(state, owner).round).toMatchObject({ count: 2, participant: false, canPlay: false });
    expect(viewFor(state, c).round).toMatchObject({ participant: false, canPlay: false });
  });

  it("only reveals the roster after opt-in, distinguishes duplicates and freezes names in seat order", () => {
    const { state, see, id } = lobby([a, b]);
    expect(see(c).roster).toBeUndefined();
    expect(see(a).roster).toEqual([
      { name: "田中（1）", me: true, ready: true }, { name: "田中（2）", me: false, ready: true },
    ]);
    expect(JSON.stringify(see())).not.toMatch(/secret|id-0/);
    const renamed = { ...a, member: { ...a.member!, nickname: "新しい名前" } };
    action(state, id, renamed, "join", t);
    expect(see().roster?.[0].name).toBe("田中（1）");
    expect(see().count).toBe(2);
    leave(state, id, a, t);
    expect(see(a).roster).toBeUndefined();
  });

  it("requires explicit transfer, and requires a playing owner to be ready", () => {
    const { state, id, see } = lobby([a, b]);
    const host = { ...c, owner: true };
    action(state, id, host, "join", t);
    expect(startRound(state, id, pack, t)).toBeTruthy();
    action(state, id, host, "ready", t);
    const other = { ...a, tab: "other" };
    expect(action(state, id, other, "join", t)).toBeTruthy();
    expect(see(other).seat).toBe("elsewhere");
    action(state, id, other, "transfer", t);
    expect(see(a)).toMatchObject({ seat: "elsewhere", ready: false });
    expect(action(state, id, a, "ready", t)).toBeTruthy();
    expect(leave(state, id, a, t)).toBeTruthy();
    action(state, id, other, "ready", t);
    startRound(state, id, pack, t);
    expect(viewFor(state, other).round).toMatchObject({ canPlay: true, count: 3 });
    expect(viewFor(state, a).round).toMatchObject({ canPlay: false, participant: true });
    expect(action(state, id, a, "transfer", t)).toBeTruthy();
    expect(leave(state, id, a, t)).toBeTruthy();
    expect(submit(state, id, a, pack, record(2), t + 64000)).toMatchObject({ status: 403 });
  });

  it("reserves literal suffixes through cancellations, then keeps the exact ready players' lobby names", () => {
    const literal = member(4, "田中（1）");
    const { state, id, see } = lobby([a, b, literal, c]);
    const names = () => see().roster?.map(s => s.name);
    expect(names()).toEqual(["田中（2）", "田中（3）", "田中（1）", "部員2"]);
    leave(state, id, literal, t);
    expect(names()).toEqual(["田中（1）", "田中（2）", "部員2"]);
    action(state, id, literal, "join", t);
    action(state, id, literal, "ready", t);
    action(state, id, a, "away", t);
    const readyNames = see().roster?.filter(s => s.ready).map(s => s.name);
    expect(readyNames).toEqual(["田中（3）", "部員2", "田中（1）"]);
    startRound(state, id, pack, t);
    for (const person of [b, c, literal]) submit(state, id, person, pack, record(1), t + 64_000);
    advance(state, t + 66_000);
    expect(viewFor(state, owner).result?.rows.map(r => r.name)).toEqual(readyNames);
  });

  it("never silently readies a returning or disconnected player, and expires forgotten seats", () => {
    const { state, see, id } = lobby([a, b, c]);
    action(state, id, a, "away", t);
    disconnected(state, b, t + 100, false);
    heartbeat(state, a, t + 5000);
    expect(see().readyCount).toBe(1);
    expect(nextDeadline(state)).toBe(t + 10_000);
    advance(state, t + 10_000);
    expect(see().readyCount).toBe(0);
    advance(state, t + 30_000);
    expect(see().count).toBe(2);
    advance(state, t + 40_000);
    expect(see().count).toBe(0);
  });

  it("treats repeated cancellations and a withdrawal arriving at E as harmless", () => {
    const { state, id, see } = lobby([a, b, c]);
    leave(state, id, a, t);
    const version = state.version;
    expect(leave(state, id, a, t)).toBeUndefined();
    expect(state.version).toBe(version);
    expect(see().count).toBe(2);
    startRound(state, id, pack, t);
    expect(leave(state, id, a, t + 1)).toBeUndefined();
    const end = t + 64000;
    advance(state, end);
    expect(leave(state, id, b, end)).toBeUndefined();
    expect(viewFor(state, b).round).toMatchObject({ received: 0 });
    advance(state, end + 5000);
    expect(viewFor(state, b).result?.revealedAt).toBe(end + 5000);
  });

  it("binds a delayed cancellation to the original seat, even after transfer, re-entry and start", () => {
    const { state, id, see } = lobby([a, b]);
    const old = see(a).seatVersion;
    expect(old).toBeDefined();
    expect(see(owner).seatVersion).toBeUndefined();
    const otherTab = { ...a, tab: "other" };
    expect(see(otherTab).seatVersion).toBeUndefined();
    action(state, id, otherTab, "transfer", t);
    action(state, id, a, "transfer", t);
    expect(see(a).seatVersion).not.toBe(old);
    const cancel = see(a).seatVersion;
    action(state, id, a, "leave", t, cancel);
    action(state, id, a, "join", t);
    action(state, id, a, "ready", t);
    const rejoined = see(a).seatVersion;
    expect(rejoined).not.toBe(cancel);
    const version = state.version;
    action(state, id, a, "leave", t + 1, cancel);
    expect(state.version).toBe(version);
    expect(see(a)).toMatchObject({ seat: "here", ready: true });
    startRound(state, id, pack, t + 2);
    action(state, id, a, "leave", t + 3, cancel);
    expect(viewFor(state, a).round).toMatchObject({ kind: "game", seatVersion: rejoined, canPlay: true });
    expect(submit(state, id, a, pack, record(1), t + 64002)).toEqual({ receipt: "accepted" });
  });

  it("closes after 2 minutes without an owner or 10 minutes regardless of presence", () => {
    const { state } = lobby();
    heartbeat(state, owner, t + 5000);
    advance(state, t + 120_000);
    expect(state.round).toBeTruthy();
    advance(state, t + 125_000);
    expect(state.round).toBeUndefined();
    openLobby(state, pack, t + 126_000);
    for (let i = 1; i <= 9; i++) {
      advance(state, t + 126_000 + i * 60000);
      heartbeat(state, owner, t + 126_000 + i * 60000);
    }
    advance(state, t + 726_000);
    expect(state.round).toBeUndefined();
  });
});

describe("one schedule and one authoritative result", () => {
  it("locks once, accepts no late joins, and keeps the schedule when the owner leaves", () => {
    const { state, id, game } = practice();
    expect(game).toMatchObject({ startsAt: t + 4000, endsAt: t + 64000 });
    expect(startRound(state, id, pack, t + 200)).toBeTruthy();
    expect(closeLobby(state, id)).toBeTruthy();
    expect(action(state, id, c, "join", t)).toBeTruthy();
    disconnected(state, owner, t + 500, true);
    expect(viewFor(state, a).round).toMatchObject({ startsAt: t + 4000, endsAt: t + 64000 });
    expect(nextDeadline(state)).toBe(t + 64000);
  });

  it("ignores early and invalid logs, counts the first valid submission, handles retries and stable ties", () => {
    const { state, id, game, end } = practice([a, b, c, d]);
    expect(submit(state, id, a, pack, record(1), end - 1)).toMatchObject({ status: 425 });
    expect(submit(state, id, a, pack, record(99), end)).toMatchObject({ status: 400 });
    advance(state, end);
    for (const [person, n] of [[d, 1], [c, 3], [b, 3], [a, 4]] as const) {
      expect(submit(state, id, person, pack, record(n), end + 600)).toEqual({ receipt: "accepted" });
      expect(submit(state, id, person, pack, record(6), end + 700)).toEqual({ receipt: "accepted" });
    }
    expect(game.revealAt).toBe(end + 2000);
    expect(viewFor(state, a).round).toMatchObject({ received: 4 });
    expect(viewFor(state, member(9)).round).not.toHaveProperty("total", expect.any(Number));
    expect(JSON.stringify(viewFor(state, a).round)).not.toMatch(/"score"|田中/);
    advance(state, end + 1999);
    expect(viewFor(state, a).result).toBeUndefined();
    advance(state, end + 2000);
    const result = viewFor(state, c).result!;
    expect(result.total).toBe(11);
    expect(result.rows.map(r => r.rank)).toEqual([1, 2, 2, 4]);
    expect(result.rows.map(r => r.name)).toEqual(["田中（1）", "田中（2）", "部員2", "部員3"]);
    expect(result.rows.map(r => r.me)).toEqual([false, false, true, false]);
    expect(viewFor(state, member(9)).result).toBeUndefined();
    expect(viewFor(state, { ...a, tab: "reloaded" }).result?.total).toBe(11);
    expect(submit(state, id, { ...a, tab: "reloaded" }, undefined, record(3), end + 5000)).toMatchObject({ status: 403 });
    expect(submit(state, id, a, undefined, [], end + 5000)).toEqual({ receipt: "accepted" });
    expect(viewFor(state, owner).result?.total).toBe(11);
  });

  it("publishes at E + 4999 for the final valid millisecond and refuses a different tab", () => {
    const { id, state, end, game } = practice();
    leave(state, id, b, end - 1);
    expect(submit(state, id, b, pack, record(1), end)).toEqual({ receipt: "withdrawn" });
    expect(submit(state, id, c, pack, record(1), end)).toMatchObject({ status: 403 });
    const beforeOtherTab = structuredClone(state);
    expect(submit(state, id, { ...a, tab: "other" }, pack, record(2), end + 3999)).toMatchObject({ status: 403 });
    expect(state).toStrictEqual(beforeOtherTab);
    expect(submit(state, id, a, pack, record(2), end + 3999)).toEqual({ receipt: "accepted" });
    expect(game.revealAt).toBe(end + 4999);
    advance(state, end + 4999);
    expect(viewFor(state, b).result).toMatchObject({ total: 2, receipt: "withdrawn", count: 2 });
    expect(viewFor(state, b).result?.rows).toHaveLength(1);
  });

  it.each([4000, 4001, 8500])("rejects missing entries at E + %i without shifting publication", delay => {
    const { id, state, end } = practice();
    advance(state, end + delay);
    expect(submit(state, id, a, pack, record(1), end + delay)).toMatchObject({ status: 410 });
    advance(state, end + 9000);
    advance(state, end + 9000);
    expect(viewFor(state, b).result).toMatchObject({ revealedAt: end + 5000, rows: [], total: 0 });
    expect(nextDeadline(state)).toBe(end + 605000);
    advance(state, end + 605000);
    expect(state.result).toBeUndefined();
  });

  it("counts zero and withdrawn players as received, without assigning last place", () => {
    const { state, id, end } = practice();
    leave(state, id, a, t);
    advance(state, end);
    expect(submit(state, id, b, pack, [], end + 500)).toEqual({ receipt: "empty" });
    expect(nextDeadline(state)).toBe(end + 2000);
    advance(state, end + 2000);
    expect(viewFor(state, a).result?.rows).toEqual([]);
    const both = practice();
    for (const p of [a, b]) leave(both.state, both.id, p, t + 100);
    advance(both.state, both.end + 8000);
    expect(both.state.result?.revealedAt).toBe(both.end + 2000);
  });

  it("does not mix old and new membership or carry results past the next lock or close", () => {
    for (const stop of [false, true]) {
      const { state, id, end } = practice();
      advance(state, end + 5000);
      openLobby(state, pack, end + 5000);
      const next = state.round!.id;
      expect(next).not.toBe(id);
      expect(action(state, id, a, "join", end + 5100)).toBeTruthy();
      for (const p of [b, c]) {
        action(state, next, p, "join", end + 5100);
        action(state, next, p, "ready", end + 5100);
      }
      expect(viewFor(state, a).result).toBeDefined();
      expect(viewFor(state, c).result).toBeUndefined();
      expect(viewFor(state, a).round).toMatchObject({ seat: null, count: 2, number: 2 });
      if (stop) closeLobby(state, next);
      else startRound(state, next, pack, end + 5200);
      expect(state.result).toBeUndefined();
      expect(submit(state, id, b, pack, [], end + 5300)).toMatchObject({ status: 403 });
    }
  });
});

describe("progress privacy", () => {
  it("has no progress stream for two, aggregates only monotone per-page counts and throttles the whole room", () => {
    const progress = new Progress();
    const { game } = practice([a, b, c]);
    const now = game.startsAt;
    expect(progress.update(practice().game, a, 1, 20, now)).toBe(false);
    expect(progress.update(game, a, 1, 12, now - 1)).toBe(false);
    expect(progress.update(game, { ...a, tab: "other" }, 1, 40, now)).toBe(false);
    expect(progress.update(game, a, 1, 12, now)).toBe(true);
    expect(progress.total).toBe(10);
    expect(progress.update(game, b, 1, 19, now + 5)).toBe(false);
    expect(progress.update(game, a, 2, 13, now + 600)).toBe(false);
    expect(progress.update(game, c, 1, 9, now + 1000)).toBe(true);
    expect(progress.total).toBe(40);
    const published = structuredClone(progress.snapshot(game.id));
    expect(progress.update(game, a, 1, 90, now + 2100)).toBe(false);
    expect(progress.update(game, a, 2, 90, now + 2100)).toBe(false);
    expect(progress.update(game, a, 3, 2, now + 2100)).toBe(false);
    expect(progress.update(game, a, 4, 1081, now + 2200)).toBe(false);
    const beforeEnd = new Progress(published);
    expect(beforeEnd.update(game, a, 5, 22, game.endsAt - 1)).toBe(true);
    expect(beforeEnd.total).toBe(50);
    expect(progress.update(game, a, 5, 22, game.endsAt)).toBe(false);
    expect(progress.total).toBe(40);
    expect(progress.snapshot(game.id)).toEqual(published);

    const last = new Progress(published);
    expect(last.update(game, a, 3, 1080, game.endsAt - 1)).toBe(true);
    expect(last.snapshot(game.id).latest).toContainEqual([a.member!.id, { seq: 3, correct: 1080 }]);
    expect(last.total).toBe(1100); // 1080 + 19 + 9, rounded down to tens.
  });

  it("retains a cumulative update 940ms after the previous one and restores the last broadcast at wake", () => {
    const { game } = practice([a, b, c]);
    const now = game.startsAt;
    const progress = new Progress();
    expect(progress.update(game, a, 1, 10, now)).toBe(true);
    expect(progress.update(game, a, 2, 20, now + 940)).toBe(false);
    expect(progress.total).toBe(10);
    expect(progress.update(game, b, 1, 10, now + 1010)).toBe(true);
    expect(progress.total).toBe(30);
    const restored = new Progress(structuredClone(progress.snapshot(game.id)));
    expect(restored.total).toBe(30);
    expect(restored.update(game, c, 1, 10, now + 1600)).toBe(false);
    expect(restored.update(game, a, 2, 90, now + 2300)).toBe(false);
    expect(restored.update(game, c, 2, 10, now + 2400)).toBe(true);
    expect(restored.total).toBe(40);
  });
});
