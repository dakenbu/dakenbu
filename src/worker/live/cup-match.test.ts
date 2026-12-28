import { afterEach, expect, it, vi } from "vitest";
import type { CupConfig, CupSize } from "../../shared/cup";
import { TEMP_LIFETIME, TEMP_PACKS, TEMP_START_WINDOW } from "../../shared/room-live";
import { submit, type Viewer } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.UTC(2026, 11, 27, 5);
const cutoff = base + TEMP_START_WINDOW;
const end = base + TEMP_LIFETIME;
afterEach(() => vi.restoreAllMocks());

function setup(size: CupSize = 4, ownerPlays = false, options?: Partial<CupConfig>) {
  const config = { size, signupMinutes: 60, replySeconds: 30, ...options };
  const room = new TemporaryPractice(TEMP_PACKS[0].id, base, end, undefined, undefined, undefined, config);
  const host = room.viewer("host-id", "host-tab", true);
  const visitor = room.viewer("visitor-id", "visitor-tab", false);
  room.connect(host, base);
  const players = Array.from({ length: size }, (_, i) =>
    ownerPlays && i === 0 ? host : room.viewer("guest-id-" + i, "guest-tab-" + i, false));
  const lobby = (viewer = host) => {
    const round = room.view(viewer).round;
    if (round?.kind !== "lobby") throw new Error("expected lobby");
    return round;
  };
  const game = () => {
    const round = room.state.round;
    if (round?.kind !== "game") throw new Error("expected game");
    return round;
  };
  const cup = (viewer = host) => room.view(viewer).cup!;
  const revision = () => lobby().cup!.revision;
  const accept = (viewer: Viewer, now: number, ready = true, name?: string) => {
    const id = lobby().id;
    expect(room.join(viewer, id, name, now)).toBeUndefined();
    if (ready) expect(room.act(viewer, id, "ready", now)).toBeUndefined();
  };
  const fill = (at = base, names = players.map((_, i) => "選手" + i)) => {
    for (const [i, viewer] of players.entries()) {
      room.connect(viewer, at);
      accept(viewer, at, true, names[i]);
    }
  };
  const confirm = () => {
    for (const viewer of new Set([...players, host])) expect(room.confirm(viewer, lobby().id, revision())).toBeUndefined();
  };
  const start = (now = base) => {
    expect(room.advance(now)).toBe(true);
    expect(lobby().canStart).toBe(true);
    expect(room.start(lobby().id, now, revision())).toBeUndefined();
  };
  const first = (at = base) => {
    for (let t = base; t < at; t += 60_000) {
      expect(room.advance(t)).toBe(true);
      room.ping(host, t);
    }
    fill(at);
    confirm();
    start(at);
  };
  const who = (slot: number) => {
    const name = cup().current!.slots[slot];
    const player = players.find(p => cup(p)?.me === name);
    if (!player) throw new Error("expected player in slot " + slot);
    return player;
  };
  const decline = (p: Viewer, at: number) => expect(room.decline(p, lobby().id, revision(), at, lobby(p).seatVersion)).toBeUndefined();
  const logs = (keys: number, misses = 0) => [{
    wordId: room.pack.words[0].id, completed: false, completedAtMs: 60_000, correctKeys: keys, missKeys: misses,
  }];
  const reveal = (ties = false) => {
    const { id, endsAt, players: active } = game();
    const slots = cup().current!.slots;
    expect(room.advance(endsAt)).toBe(true);
    for (const player of active) {
      const i = slots.indexOf(player.name);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(submit(room.state, id, who(i), room.pack, logs(ties || i % 2 ? 1 : 2), endsAt))
        .toEqual({ receipt: "accepted" });
    }
    expect(room.advance(endsAt + 1999)).toBe(true);
    expect(cup().notice).toBeUndefined();
    expect(room.advance(endsAt + 2000)).toBe(true);
    return endsAt + 2000;
  };
  return { room, host, visitor, players, first, fill, confirm, lobby, game, cup, who, accept, decline, start, reveal, revision, logs };
}

it("fixes one draw per roster A → B → A, hides labels from visitors and invalidates old confirmations", () => {
  const { room, host, visitor, players, fill, confirm, lobby, revision, accept } = setup();
  const id = lobby().id;
  expect(room.isExchange && room.isCup).toBe(true);
  expect(room.join(players[0], id, "青", base, "blue")).toMatch(/チーム/);
  expect(room.join(players[0], id, "青", base, undefined, 2)).toMatch(/打順/);
  expect(room.changePack(id, TEMP_PACKS[1].id)).toMatch(/変更/);
  fill();
  expect(room.join(visitor, id, "客", base)).toMatch(/満員/);
  expect(room.practice(id, revision())).toMatch(/そろって/);
  expect(room.confirm(visitor, id, revision())).toMatch(/タブ/);
  expect(lobby().canStart).toBe(false);
  for (const p of players) room.confirm(p, id, revision());
  expect(lobby().cup?.slots).toBeUndefined();
  const draw = vi.spyOn(crypto, "getRandomValues");
  confirm();
  const slots = lobby().cup!.slots!;
  expect(slots.slice().sort()).toEqual(["選手0", "選手1", "選手2", "選手3"]);
  expect(lobby(visitor).roster).toBeUndefined();
  expect(lobby(visitor).cup?.slots).toBeUndefined();
  expect(lobby(visitor).cup?.hostConfirmed).toBe(false);
  const original = revision();
  const remove = (viewer: Viewer) => {
    expect(room.act(viewer, id, "leave", base, lobby(viewer).seatVersion)).toBeUndefined();
    expect(lobby().cup!.hostConfirmed).toBe(false);
    expect(lobby().cup!.slots).toBeUndefined();
  };
  const first = players[0];
  remove(first);
  players[0] = visitor;
  accept(visitor, base, true, "客");
  expect(room.confirm(host, id, original)).toMatch(/名簿/);
  confirm();
  const calls = draw.mock.calls.length;
  expect(lobby().cup?.slots).toContain("客");
  remove(visitor);
  players[0] = first;
  accept(first, base);
  confirm();
  confirm();
  expect(draw).toHaveBeenCalledTimes(calls);
  expect(lobby().cup?.slots).toEqual(slots);
  expect(room.start(id, base, original)).toMatch(/名簿/);
  expect(room.start(id, base)).toMatch(/名簿/);
  expect(room.view(visitor).cup).toBeUndefined();
});

it.each(["expired", "removed", "disconnected"])("releases a %s first seat and switches an incomplete field to fresh practice", loss => {
  const { room, host, players, lobby, fill, confirm, revision } = setup();
  fill();
  confirm();
  const old = revision();
  const { id, seatVersion } = lobby(players[0]);
  if (loss === "removed") room.remove(id, seatVersion!);
  else if (loss === "disconnected") room.disconnect(players[0], base);
  else room.act(players[0], id, "away", base);
  room.advance(base + 30_000);
  expect(lobby().count).toBe(3);
  expect(lobby().cup?.slots).toBeUndefined();
  expect(revision()).toBeGreaterThan(old);
  expect(room.practice(id, old)).toBeTruthy();
  expect(room.practice(id, revision())).toBeUndefined();
  expect(lobby().id).not.toBe(id);
  expect(lobby().count).toBe(0);
  expect(room.isCup || room.isExchange).toBe(false);
  expect(room.confirm(host, id, old)).toBeTruthy();
  expect(room.view(host).nickname).toBeUndefined();
});

it.each([4, 8, 16] as const)("plays every %i-person placement including the first-round losers with fresh orders", size => {
  const { room, first, visitor, players, game, cup, accept, start, reveal, host } = setup(size);
  first();
  const at = Math.log2(size);
  const initial = cup().current!.slots;
  const expected = initial.map((_, i) => [initial[Number.parseInt(i.toString(2).padStart(at, "0").split("").reverse().join(""), 2)]]);
  const original = game().id;
  let prior: number[] | undefined;
  for (let n = 1; n <= at; ++n) {
    expect(game()).toMatchObject({ number: n, startsAt: base + 4000 + (n - 1) * 66_000 });
    expect(game().players).toHaveLength(size);
    expect(game().order).not.toEqual(prior);
    prior = game().order;
    expect(cup().notice).toBeUndefined();
    expect(cup().rounds).toHaveLength(n - 1);
    expect(room.closedForEntry).toBe(true);
    expect(room.inviteDeadline).toBe(end);
    for (const p of [host, ...players]) {
      expect(room.view(p).round).toMatchObject({ kind: "game", participant: p !== host });
      expect(room.view(p).round).not.toHaveProperty("total");
      expect(room.view(p).round).not.toHaveProperty("received");
    }
    const now = reveal();
    expect(cup().rounds[n - 1].outcomes).toEqual(Array(size / 2).fill("left"));
    expect(cup().notice).toMatchObject({ at: now, output: "common" });
    expect(JSON.stringify(cup().notice)).not.toMatch(/選手|順位なし|点|勝者/);
    if (n < at) {
      expect(cup().current?.number).toBe(n + 1);
      expect(cup().current?.replyBy).toBe(now + 30_000);
      expect(cup().ranks).toBeUndefined();
      for (const p of players) accept(p, now);
      start(now);
    }
  }
  expect(cup().ranks).toEqual(expected);
  expect(cup().current).toBeUndefined();
  expect(room.cupReceipt(players[0], original)).toEqual({ receipt: "accepted" });
  expect(room.cupReceipt({ ...players[0], tab: "copy" }, original)).toBeUndefined();
  expect(room.cupReceipt(visitor, original)).toBeUndefined();
  expect(room.inviteDeadline).toBe(cutoff);
  expect(room.advance(cutoff - 1)).toBe(true);
  for (const viewer of [host, ...players]) {
    expect(cup(viewer).ranks).toEqual(expected);
    expect(room.read(viewer).results.map(r => r.number)).toEqual(Array.from({ length: at }, (_, i) => at - i));
    expect(JSON.stringify(cup(viewer))).not.toMatch(/guest-id|host-id|guest-tab|correctKeys|score|wordId/);
  }
  expect(room.view(visitor).cup).toBeUndefined();
  expect(room.view(visitor).result).toBeUndefined();
  expect(room.read(visitor).results).toEqual([]);
  expect(room.advance(cutoff)).toBe(false);
});

it("splits a tie once per first pair and never draws for joint final ranks", () => {
  const { room, first, players, cup, accept, start, reveal } = setup();
  first();
  const random = vi.spyOn(crypto, "getRandomValues");
  const now = reveal(true);
  const picks = () => random.mock.calls.filter(([value]) => value instanceof Uint8Array && value.length === 1);
  expect(picks()).toHaveLength(2);
  const slots = cup().current!.slots;
  for (const p of players) {
    room.disconnect(p, now);
    room.connect(p, now);
    accept(p, now);
    expect(cup(p).current!.slots).toEqual(slots);
    expect(cup(p).rounds[0].outcomes).toEqual([expect.stringMatching(/^draw-/), expect.stringMatching(/^draw-/)]);
  }
  start(now);
  reveal(true);
  expect(picks()).toHaveLength(2);
  expect(cup().ranks).toEqual([slots.slice(0, 2), [], slots.slice(2), []]);
  expect(cup().rounds[1].outcomes).toEqual(["draw", "draw"]);
});

it("keeps rounded zero, rejects late scores, and ends with no champion rather than promoting a lower pair", () => {
  const { room, first, host, game, logs, who, cup, accept, decline, start } = setup();
  first();
  const { id, endsAt } = game();
  const [zero, absent, winner, loser] = [0, 1, 2, 3].map(who);
  room.advance(endsAt);
  expect(submit(room.state, id, zero, room.pack, logs(1, 4), endsAt)).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, winner, room.pack, logs(2), endsAt + 1)).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, loser, room.pack, logs(1), endsAt + 3999)).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, absent, room.pack, logs(2), endsAt + 4000)).toMatchObject({ status: 410 });
  room.advance(endsAt + 4999);
  expect(cup().rounds).toHaveLength(0);
  const now = endsAt + 5000;
  room.advance(now);
  expect(room.read(host).results[0].rows.at(-1)).toMatchObject({ name: cup(zero).me, score: 0 });
  expect(cup().rounds[0].outcomes).toEqual(["left-only", "left"]);
  expect(cup().current?.slots).toEqual([cup(zero).me, cup(winner).me, null, cup(loser).me]);
  expect(room.join(absent, room.state.round!.id, undefined, now)).toBeTruthy();
  decline(zero, now);
  decline(winner, now);
  accept(loser, now);
  start(now);
  expect(cup().rounds[1].outcomes).toEqual(["empty", "bye"]);
  expect(cup().ranks).toEqual([[], [], [cup(loser).me], []]);
  expect(cup().notice?.at).toBe(now);
  expect(room.view(host).round).toBeNull();
  expect(room.view(host).result).toBeUndefined();
  for (const p of [host, zero, absent, winner, loser]) {
    expect(room.read(p).results.map(r => r.number)).toEqual([1]);
    expect(cup(p).ranks).toEqual(cup().ranks);
  }
});

it("preserves the first labels, forbids re-entry after a decline and limits scores to actual pairs", () => {
  const { room, host, fill, confirm, lobby, game, who, cup, players, visitor, accept, decline, start, reveal, revision } = setup(4, true);
  fill(base, ["同名", "同名", "同名（1）", "同名（3）"]);
  confirm();
  const firstNames = players.map(p => lobby(p).roster!.find(s => s.me)!.name);
  expect(firstNames).toEqual(["同名（2）", "同名（4）", "同名（1）", "同名（3）"]);
  start();
  const now = reveal();
  const { id } = lobby();
  const index = cup().current!.slots.indexOf(cup(host).me!);
  const bye = who(index ^ 1);
  const playing = players.filter(p => p !== host && p !== bye);
  expect(room.remove(id, 1)).toBeTruthy();
  expect(room.practice(id, revision())).toBeTruthy();
  expect(room.confirm(host, id, revision())).toBeTruthy();
  expect(room.decline(host, id, revision() - 1, now)).toBeTruthy();
  expect(room.join(visitor, id, "客", now)).toBeTruthy();
  expect(room.view(visitor).round).toBeNull();
  expect(room.view(visitor).cup).toBeUndefined();
  expect(room.decline(visitor, id, revision(), now)).toBeTruthy();
  decline(host, now);
  decline(host, now);
  expect(cup().current?.answers?.[index]).toBe("declined");
  expect(room.join(host, id, undefined, now)).toBeTruthy();
  for (const p of [bye, ...playing]) accept(p, now);
  expect(lobby().canStart).toBe(true);
  start(now);
  expect(cup().current?.slots[index]).toBeNull();
  expect(game().players.map(p => p.name).sort()).toEqual(playing.map(p => cup(p).me).sort());
  for (const p of [host, bye]) expect(room.view(p).round).toMatchObject({ participant: false, canPlay: false });
  expect(submit(room.state, id, bye, room.pack, [], game().endsAt)).toMatchObject({ status: 403 });
  reveal();
  expect(cup().ranks?.[index & ~1]).toEqual([cup(bye).me]);
  for (const [i, p] of players.entries()) {
    const copy = { ...p, tab: "copy" };
    expect(cup(copy).me).toBe(firstNames[i]);
    expect(cup(copy).ranks).toEqual(cup().ranks);
    expect(room.read(copy).results.map(r => r.number)).toEqual(p === bye ? [1] : [2, 1]);
    if (p === bye) expect(room.view(copy).result).toBeUndefined();
    expect(room.hasCupSeat(copy)).toBe(true);
  }
});

it("requires the host to start even an empty round, announces immediately and opens the next reply window", () => {
  const { room, host, first, lobby, who, cup, game, accept, decline, start, reveal } = setup(8);
  first();
  const now = reveal();
  const slots = cup().current!.slots;
  const accepted = [0, 2, 4, 6].map(who);
  for (const i of [1, 3, 5, 7]) decline(who(i), now);
  for (const p of accepted) accept(p, now);
  expect(lobby().canStart).toBe(true);
  expect(cup().rounds).toHaveLength(1);
  const signal = now + 4200;
  const id = lobby().id;
  start(signal);
  expect(cup().notice).toMatchObject({ id: id + ".cup", at: signal });
  expect(cup().current).toMatchObject({ number: 3, replyBy: signal + 30_000, answers: [
    "pending", "pending", null, null, "pending", "pending", null, null,
  ] });
  expect(lobby().number).toBe(3);
  expect(lobby().id).not.toBe(id);
  expect(cup().rounds[1].outcomes).toEqual(["bye", "bye", "bye", "bye"]);
  expect(cup().rounds[1].slots).toEqual(slots.map((s, i) => i % 2 ? null : s));
  expect(room.read(host).results.map(r => r.number)).toEqual([1]);
  for (const p of accepted) accept(p, signal);
  start(signal);
  expect(game().number).toBe(3);
  expect(game().startsAt).toBe(signal + 4000);
  expect(game().players).toHaveLength(4);
  reveal();
  expect(cup().ranks?.map(group => group.length)).toEqual([1, 1, 0, 0, 1, 1, 0, 0]);
  expect(room.read(host).results.map(r => r.number)).toEqual([3, 1]);
});

it("ends early when all records or replies are absent without adding extra rounds or score tables", () => {
  for (const lost of ["records", "replies", "withdrawals"]) {
    const { room, host, game, cup, first, start, lobby, reveal, players } = setup(16);
    first();
    let rounds = 1;
    if (lost === "records") room.advance(game().endsAt + 5000);
    else if (lost === "withdrawals") {
      const { id, players: playing, endsAt } = game();
      for (const [i, p] of players.entries()) room.act(p, id, "leave", endsAt - 1, playing[i].seatVersion);
      room.advance(endsAt + 2000);
      expect(room.cupReceipt(players[0], id)).toEqual({ receipt: "withdrawn" });
    } else {
      const at = reveal() + 30_000;
      expect(lobby().canStart).toBe(false);
      room.advance(at);
      expect(lobby().canStart).toBe(true);
      expect(cup().rounds).toHaveLength(1);
      start(at);
      rounds++;
    }
    expect(cup().ranks).toEqual(Array(16).fill([]));
    expect(cup().rounds).toHaveLength(rounds);
    expect(cup().current).toBeUndefined();
    expect(room.read(host).results.map(r => r.number)).toEqual([1]);
  }
});

it("keeps an unavailable seat until the reply deadline, checks it then and rechecks at the signal", () => {
  const { room, lobby, game, first, reveal, cup, who, accept, start, revision } = setup(8, false, { replySeconds: 60 });
  first();
  const now = reveal();
  const deadline = now + 60_000;
  const participants = Array.from({ length: 8 }, (_, i) => who(i));
  const [away, absent, preparing, later, staying, moved, restored, opponent] = participants;
  const { id } = lobby();
  accept(away, now);
  room.disconnect(away, now);
  accept(preparing, now, false);
  expect(room.advance(deadline - 2)).toBe(true);
  expect(lobby(away).seat).toBe("here");
  expect(cup().current!.answers!.slice(0, 3)).toEqual(["preparing", "pending", "preparing"]);
  room.connect(away, deadline - 1);
  room.act(away, id, "ready", deadline - 1);
  for (const p of [later, staying, moved, restored, opponent]) accept(p, deadline - 1);
  expect(room.start(id, deadline - 1, revision())).toBeTruthy();
  expect(room.deadline).toBe(deadline);
  room.advance(deadline, member => member !== moved.member!.id);
  expect(room.join(absent, id, undefined, deadline)).toBeTruthy();
  expect(room.act(preparing, id, "ready", deadline)).toBeTruthy();
  expect(room.act(moved, id, "ready", deadline)).toBeTruthy();
  expect(cup().current?.answers).toEqual(["ready", "declined", "declined", "ready", "ready", "declined", "ready", "ready"]);
  expect(lobby().canStart).toBe(true);
  expect(room.decline(staying, id, revision(), deadline + 1, lobby(staying).seatVersion)).toMatch(/終了/);
  room.disconnect(restored, deadline + 2);
  room.connect(restored, deadline + 3);
  room.act(restored, id, "ready", deadline + 4);
  room.advance(deadline + 5, member => member !== later.member!.id);
  expect(lobby().canStart).toBe(true);
  expect(cup().current!.answers![3]).toBe("preparing");
  start(deadline + 5);
  expect(game().players.map(p => p.name)).toEqual([cup(restored).me, cup(opponent).me]);
  expect(cup().current?.slots).toEqual([cup(away).me, null, null, null, cup(staying).me, null, cup(restored).me, cup(opponent).me]);
  reveal();
  expect(cup().rounds[1].outcomes).toEqual(["bye", "empty", "bye", "left"]);
});

it.each([-1, 0, 1])("closes both forms of opt-out at the reply cutoff (%i ms)", offset => {
  const { room, lobby, first, reveal, who, accept, revision, cup } = setup();
  first();
  const cutoff = reveal() + 30000;
  const a = who(0), b = who(1);
  accept(a, cutoff - 5);
  accept(b, cutoff - 5);
  const { id } = lobby();
  const seat = lobby(b).seatVersion;
  const at = cutoff + offset;
  room.advance(at);
  const decline = room.decline(a, id, revision(), at, lobby(a).seatVersion);
  const leave = room.act(b, id, "leave", at, seat);
  if (offset < 0) {
    expect(decline).toBeUndefined();
    expect(leave).toBeUndefined();
    room.advance(cutoff);
    expect(room.decline(a, id, revision(), cutoff + 1)).toBeUndefined();
    expect(cup().current?.answers?.slice(0, 2)).toEqual(["declined", "declined"]);
  } else {
    expect(decline).toMatch(/終了/);
    expect(leave).toMatch(/終了/);
    expect(cup().current?.answers?.slice(0, 2)).toEqual(["ready", "ready"]);
  }
  expect(cup().current?.replyClosed).toBe(true);
});

it("allows transfer of the selected page, ignores a stale leave, and needs the new page ready", () => {
  const { room, first, lobby, who, accept, start, reveal, revision, cup, game } = setup();
  first();
  const now = reveal();
  const { id } = lobby();
  const p = who(0);
  const copy = room.viewer(p.member!.id, "new-tab", false);
  for (const i of [0, 1, 2, 3]) accept(who(i), now);
  const old = lobby(p).seatVersion!;
  room.connect(copy, now);
  expect(room.decline(copy, id, revision(), now)).toMatch(/タブ/);
  expect(room.decline(p, id, revision(), now)).toMatch(/席が変わりました/);
  expect(room.act(copy, id, "transfer", now, old)).toBeUndefined();
  expect(lobby(p).seat).toBe("elsewhere");
  expect(lobby().canStart).toBe(false);
  expect(room.act(p, id, "leave", now, old)).toMatch(/タブ/);
  expect(room.act(copy, id, "leave", now, old)).toBeUndefined();
  expect(room.decline(copy, id, revision(), now, old)).toMatch(/席が変わりました/);
  expect(cup().current?.answers![0]).toBe("preparing");
  expect(room.act(copy, id, "ready", now)).toBeUndefined();
  start(now);
  expect(game().players.find(s => s.memberId === p.member!.id)?.tab).toBe(copy.tab);
  expect(room.view(p).round).toMatchObject({ participant: true, canPlay: false });
  expect(room.view(copy).round).toMatchObject({ participant: true, canPlay: true });
  expect(room.decline(copy, id, 1, now)).toBeTruthy();
});

it.each([-1, 0, 1])("checks the initial signup deadline independently of the later replies (%i ms)", offset => {
  const { room, revision, fill, confirm, reveal, lobby } = setup(4, false, { signupMinutes: 1 });
  const at = base + 60_000 + offset;
  fill(at - 1);
  confirm();
  const { id, expiresAt } = lobby();
  const prior = revision();
  expect(expiresAt).toBe(base + 60_000);
  expect(room.advance(at)).toBe(offset <= 0);
  if (offset === 1) expect(room.start(id, at, prior)).toMatch(/受付/);
  else {
    expect(room.start(id, at, prior)).toBeUndefined();
    expect(room.lastStart).toBe(cutoff);
    reveal();
    expect(lobby()).toMatchObject({ number: 2, expiresAt: cutoff });
  }
});

it.each([-1000, 0])("allows a final start at the 60-minute boundary (%i ms) including byes", offset => {
  for (const noGames of [false, true]) {
    const { room, host, game, first, who, accept, decline, start, reveal, cup } = setup();
    first(cutoff + offset - 66_000);
    const now = reveal();
    expect(now).toBe(cutoff + offset);
    expect(room.inviteDeadline).toBe(end);
    for (const i of [0, 1, 2, 3]) {
      if (noGames && i % 2) decline(who(i), now);
      else accept(who(i), now);
    }
    start(now);
    if (noGames) expect(cup().rounds[1].outcomes).toEqual(["bye", "bye"]);
    else {
      expect(game().endsAt).toBe(now + 64_000);
      expect(room.advance(game().endsAt + 4999)).toBe(true);
      expect(cup().ranks).toBeUndefined();
      expect(room.advance(game().endsAt + 5000)).toBe(true);
      expect(cup().rounds[1].outcomes).toEqual(["void", "void"]);
    }
    expect(cup().ranks).toHaveLength(4);
    expect(room.view(host).temporary?.closesAt).toBe(now + 120_000);
    expect(room.inviteDeadline).toBe(now + 120_000);
    expect(room.advance(now + 119_999)).toBe(true);
    expect(room.advance(now + 120_000)).toBe(false);
  }
});

it("cancels an unfinished cup one millisecond after the start window without assigning ranks", () => {
  const { room, host, first, players, lobby, reveal, accept, revision, cup } = setup();
  first(cutoff - 67_000);
  const now = reveal();
  const { id } = lobby();
  for (const p of players) accept(p, now);
  const old = revision();
  expect(room.deadline).toBe(cutoff + 1);
  expect(room.advance(cutoff)).toBe(true);
  expect(lobby().canStart).toBe(true);
  expect(room.advance(cutoff + 1)).toBe(true);
  expect(room.start(id, cutoff + 1, old)).toMatch(/受付/);
  expect(room.view(host).round).toBeNull();
  expect(cup().cancelled).toBe(true);
  expect(cup().current).toBeUndefined();
  expect(cup().ranks).toBeUndefined();
  expect(cup().notice).toBeUndefined();
  expect(room.read(host).results.map(r => r.number)).toEqual([1]);
  expect(room.deadline).toBe(cutoff + 53_000);
  expect(room.advance(cutoff + 53_000)).toBe(false);
});

it("finishes a late first game and distinguishes no valid records from a cancelled next round", () => {
  for (const valid of [false, true]) {
    const { room, host, first, reveal, cup } = setup();
    first(cutoff);
    if (valid) reveal();
    else room.advance(cutoff + 69_000);
    expect(cup().current).toBeUndefined();
    if (valid) {
      expect(cup().cancelled).toBe(true);
      expect(cup().ranks).toBeUndefined();
    } else {
      expect(cup().cancelled).toBeUndefined();
      expect(cup().ranks).toEqual([[], [], [], []]);
    }
    expect(room.read(host).results.map(r => r.number)).toEqual([1]);
    expect(room.deadline).toBe(end);
    expect(room.advance(end)).toBe(false);
  }
});

it.each(["playing", "replying", "missing heartbeat"])("holds the director grace separately from replies (%s)", phase => {
  for (const returns of [true, false]) {
    const { room, host, first, reveal, start, lobby, cup } = setup();
    first();
    if (phase === "playing") room.disconnect(host, base + 1);
    const now = reveal();
    const last = phase === "playing" ? now : now + 6000;
    if (phase !== "playing") room.ping(host, last, last + 10_000);
    if (phase === "replying") room.disconnect(host, last + 2000);
    const until = last + 120_000;
    expect(cup().current!.replyBy).toBe(now + 30_000);
    expect(room.advance(now + 30_000)).toBe(true);
    expect(cup().current!.answers).toEqual(Array(4).fill("declined"));
    expect(room.deadline).toBe(until);
    expect(room.advance(until - 1)).toBe(true);
    expect(cup().ranks).toBeUndefined();
    expect(cup().rounds).toHaveLength(1);
    if (returns) room.connect(host, until - 1);
    expect(room.advance(until)).toBe(returns);
    if (returns) {
      expect(lobby().canStart).toBe(true);
      start(until);
      expect(cup().ranks).toEqual([[], [], [], []]);
    }
  }
});

it("lets an accepted last game finish while the host is away and starts the return clock only on reveal", () => {
  const { room, first, host, players, accept, start, reveal, cup } = setup();
  first();
  const now = reveal();
  for (const p of players) accept(p, now);
  start(now);
  room.disconnect(host, now + 100);
  const final = reveal();
  expect(cup(players[0]).ranks).toHaveLength(4);
  expect(room.deadline).toBe(final + 120_000);
  expect(room.advance(final + 119_999)).toBe(true);
  expect(room.advance(final + 120_000)).toBe(false);
});

it.each([
  { closed: false, ready: true },
  { closed: true, ready: true },
  { closed: true, ready: false },
])("uses the host's transferred seat at the signal (replies closed $closed, ready $ready)", ({ closed, ready }) => {
  const { room, host, players, first, reveal, lobby, game, accept, revision, visitor } = setup(4, true);
  first();
  expect(room.view(visitor).round).toBeNull();
  let now = reveal();
  expect(room.view(visitor).round).toBeNull();
  if (closed) now += 29_999;
  for (const player of players) accept(player, now);
  if (closed) expect(room.advance(++now)).toBe(true);
  const { id, seatVersion } = lobby();
  expect(lobby().canStart).toBe(true);
  room.disconnect(host, now + 1);
  const current = room.viewer(host.member!.id, "reloaded", true);
  room.connect(current, now + 2);
  expect(lobby(current)).toMatchObject({ seat: "elsewhere", canStart: false });
  expect(room.start(id, now + 2, revision())).toMatch(/席をこのタブに移して/);
  expect(room.act(current, id, "transfer", now + 3, seatVersion)).toBeUndefined();
  expect(lobby(current).ready).toBe(false);
  expect(lobby(current).canStart).toBe(closed);
  // The last status seen by the host can still say "preparing" when
  // the ready message reaches the room just before the signal.
  if (ready) expect(room.act(current, id, "ready", now + 4)).toBeUndefined();
  expect(lobby(current).canStart).toBe(true);
  expect(room.start(id, now + 4, revision())).toBeUndefined();
  expect(game().players.find(s => s.memberId === host.member!.id)?.tab).toBe(ready ? current.tab : undefined);
  expect(room.view(visitor).round).toBeNull();
});

it("only advertises the next start to the host page that can currently direct it", () => {
  const { room, host, first, reveal, who, accept, lobby } = setup();
  first();
  const now = reveal();
  for (let i = 0; i < 4; ++i) accept(who(i), now);
  expect(lobby().canStart).toBe(true);
  room.disconnect(host, now + 1);
  expect(lobby().canStart).toBe(false);
  const current = room.viewer(host.member!.id, "reloaded", true);
  room.connect(current, now + 2);
  expect(lobby().canStart).toBe(false);
  expect(lobby(current).canStart).toBe(true);
  expect(lobby(who(0)).canStart).toBe(false);
});

it("uses the actual publication for the next reply window and host return after a delayed reveal timer", () => {
  const { room, host, players, first, game, cup, lobby, logs, revision } = setup();
  first();
  const { id, endsAt } = game();
  room.disconnect(host, base + 1);
  for (const p of players) {
    expect(submit(room.state, id, p, room.pack, logs(1), endsAt)).toEqual({ receipt: "accepted" });
  }
  expect(game().revealAt).toBe(endsAt + 2000);
  const announced = endsAt + 2500;
  expect(room.advance(announced)).toBe(true);
  expect(cup().current?.replyBy).toBe(announced + 30_000);
  expect(cup().notice?.at).toBe(announced);
  expect(room.view(players[0]).result?.revealedAt).toBe(announced);
  expect(room.read(players[0]).results[0].revealedAt).toBe(announced);
  expect(room.advance(announced + 30_000)).toBe(true);
  expect(lobby(host).canStart).toBe(false);
  expect(room.start(lobby().id, announced + 30_000, revision())).toMatch(/主催者/);
  expect(cup().ranks).toBeUndefined();
  expect(room.deadline).toBe(announced + 120_000);
  expect(room.advance(announced + 120_000)).toBe(false);
});
