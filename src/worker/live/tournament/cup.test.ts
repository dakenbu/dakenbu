import { expect, it, vi } from "vitest";
import type { CupSize } from "../../../shared/cup";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { cupResult } from "../../tournament/cup-result";
import { readOwned } from "../../tournament/queries";
import { advance, database, id, keysClose, offset, setup, time } from "./testing";

async function cup(size: CupSize = 4, dual = true, required = true) {
  const ctx = await setup(dual, required, undefined, {
    ...matchExample,
    config: { mode: "cup", size, replySeconds: 30, signupMinutes: 60 },
  });
  const { room, direct, control, view, seats, logins, start, make, submit } = ctx;
  const { lobby } = room;
  for (const a of lobby.actors()) a.seenUntil = time + 3_700_000;
  lobby.holder.confirmed = false;
  expect(view().cup).toBeUndefined();
  expect(view().roster[0]).not.toHaveProperty("team");
  expect(await direct({ ...control, action: "confirm", revision: lobby.revision })).toEqual({ status: "ok" });
  const slots = view().cup!.current!.slots;
  expect(new Set(slots).size).toBe(size);
  expect(view(1).cup?.current?.slots).toEqual(slots);
  const reply = (i: number, yes = true, revision = lobby.revision) => {
    const seat = seats[i];
    if (!lobby.players[i].confirmed && yes) seat.inputProof = id();
    return room.run({
      identity: logins[i],
      command: yes
        ? { ...seat, action: "confirm", revision, inputProof: seat.inputProof! }
        : { ...seat, action: "decline", revision, confirmed: true },
    });
  };
  const ready = async () => {
    for (const [i, p] of lobby.players.entries()) {
      if (view().cup!.current!.slots.includes(p.name)) expect(await reply(i)).toEqual({ status: "ok" });
    }
  };
  const play = async (scores = (_i: number) => 2) => {
    const requests = lobby.players.flatMap((_, i) => (view(i).game?.words ? [make(i, scores(i))] : []));
    if (requests.length) {
      await advance(keysClose);
      const final = view().cup!.current!.number === Math.log2(size);
      expect(view().phase).toBe(final ? "saving" : "playing");
      expect(view().result).toBeUndefined();
      for (const request of requests) {
        expect((await submit(request, lobby.players[request.seatNumber - 1].login)).status).toBe("scores");
      }
      await advance(5001);
    } else await advance(5);
  };
  const resume = () => ({ ...start, operationId: id(), revision: lobby.revision });
  return { ...ctx, slots, reply, ready, play, resume };
}

it.each([4, 8, 16] as const)(
  "finishes the entire %i-person bracket with joint champions and immutable tie picks",
  async (size) => {
    const { room, db, owner, view, direct, control, start, ready, resume, play, state, slots, result } =
      await cup(size);
    const count = Math.log2(size);
    let signal = start;
    for (let n = 1; n <= count; n++) {
      expect(await direct(signal)).toEqual({ status: "ok" });
      const game = view(0).game!;
      expect(game.words).toBeDefined();
      expect(view().game?.words).toBeUndefined();
      expect(await direct(signal)).toEqual({ status: "ok" });
      expect(view(0).game!.roundId).toBe(game.roundId);
      await play();
      if (n === count) break;
      expect(view().phase).toBe("break");
      expect(view().cup!.rounds[n - 1].outcomes.every((o) => o.startsWith("draw-"))).toBe(true);
      expect(view().cup?.players).toEqual([]);
      expect(view(0).cup?.players).toHaveLength(n * size);
      const next = view().cup?.current?.slots;
      expect((await state()).roundNumber).toBe(n);
      expect(result().result_json).toBeNull();
      expect(await direct(resume())).toMatchObject({ status: "denied" });
      await ready();
      expect(view().canStart).toBe(true);
      expect(view().cup?.current?.slots).toEqual(next);
      signal = resume();
    }
    expect(view().phase).toBe("published");
    const parsed = cupResult.parse(JSON.parse(String(result().result_json)));
    expect(parsed.rounds[0].slots).toEqual(slots);
    expect(parsed.rounds).toHaveLength(count);
    expect(parsed.ranks[0]).toHaveLength(2);
    expect(parsed.ranks[1]).toEqual([]);
    expect(new Set(parsed.ranks.flat()).size).toBe(size);
    expect(parsed.players).toHaveLength(count * size);
    expect(view().result).not.toHaveProperty("players");
    expect(view(1).result).toEqual(parsed);
    const stored = async () => {
      const response = await readOwned(db, owner, scope.tournamentId);
      if (!("tournament" in response)) throw new Error(response.code);
      return response.tournament.matches[0].result;
    };
    expect(await stored()).toEqual(view().result);
    expect(await direct({ ...control, action: "close", phase: "published", operationId: id() })).toEqual({
      status: "closed",
    });
    expect(await stored()).toEqual(parsed);
    expect(result().result_json).not.toMatch(/private|login|Proof|wordId|account:|correctKeys/);
    for (const bad of [
      { ranks: [] },
      { rounds: parsed.rounds.slice(1) },
      { players: parsed.players.slice(1) },
      { players: parsed.players.map((p) => ({ ...p, team: "blue" })) },
      { players: parsed.players.map((p) => ({ ...p, number: 1 })) },
      { rounds: parsed.rounds.map((r) => ({ ...r, outcomes: r.outcomes.map(() => "draw") })) },
    ]) {
      expect(cupResult.safeParse({ ...parsed, ...bad }).success).toBe(false);
    }
    room.stop();
  },
);

it("ends an all-empty first round as completed, even after a lost publication response", async () => {
  const { room, records, direct, start, result, view } = await cup(4, false, false);
  const publish = records.publish;
  records.publish = vi.fn(async (request) => {
    await publish(request);
    return { status: "unknown" as const };
  });
  await direct(start);
  await advance(keysClose + 6001);
  expect(result().outcome).toBe("completed");
  expect(view(0).result).toMatchObject({
    mode: "cup",
    ranks: [[], [], [], []],
    rounds: [{ outcomes: ["void", "void"] }],
  });
  expect(records.publish).toHaveBeenCalledOnce();
  room.stop();
});

it("keeps the reply cutoff on D1 time, starts a no-game final once and does not leak a bye table", async () => {
  const { room, records, view, direct, start, reply, resume, play, result } = await cup();
  const original = records.intermission;
  records.intermission = vi.fn(async (request) => {
    await original(request);
    return { status: "unknown" as const };
  });
  await direct(start);
  await play();
  await advance(1500);
  const deadline = view().cup!.current!.replyBy!;
  expect(deadline).toBe(Number(database.prepare("SELECT break_at FROM tournament_rooms").get()!.break_at) + 30_000);
  expect(records.intermission).toHaveBeenCalledOnce();
  const revision = room.lobby.revision;
  expect(await reply(1, false)).toEqual({ status: "ok" });
  expect(await reply(1)).toMatchObject({ status: "denied" });
  expect(await reply(2, true, revision - 1)).toMatchObject({ status: "denied" });
  await advance(deadline - offset - Date.now() - 1);
  expect(await reply(0)).toEqual({ status: "ok" });
  await advance(1);
  expect(await reply(2)).toMatchObject({ status: "denied" });
  expect(await reply(3, false)).toMatchObject({ status: "denied" });
  expect(view().canStart).toBe(true);
  const request = resume();
  expect(await direct(request)).toEqual({ status: "ok" });
  expect(view(0).game).toBeUndefined();
  expect(await direct(request)).toEqual({ status: "ok" });
  await advance(10);
  const full = cupResult.parse(JSON.parse(String(result().result_json)));
  expect(full.rounds[1].outcomes.sort()).toEqual(["bye", "empty"]);
  expect(full.ranks.flat()).toEqual(["参加者0"]);
  expect(full.players.filter((p) => p.round === 2 && p.status === "declined")).toHaveLength(3);
  expect(view(0).result).toMatchObject({ players: full.players.filter((p) => p.round === 1) });
  room.stop();
});

it("shows the draw after restoring the same roster without reassigning retained accounts", async () => {
  const { room, view, control, direct, connected, slots, logins } = await cup();
  const { lobby } = room;
  const former = lobby.players[1];
  lobby.remove(former);
  expect(view().cup).toBeUndefined();
  const apply = {
    ...scope,
    action: "apply" as const,
    name: "改名",
    receipt: id(),
    accepted: true as const,
    operationId: id(),
    screenProof: id(),
    returnProof: id(),
    noticeVersion: 1,
  };
  expect(lobby.add({ ...apply, team: "blue" }, logins[1])).toMatchObject({ status: "denied" });
  expect(lobby.add({ ...apply, leg: 1 }, logins[1])).toMatchObject({ status: "denied" });
  expect(lobby.add(apply, logins[1])).toMatchObject({ kind: "player" });
  lobby.players.forEach((p) => {
    connected(p);
    p.inputProof = id();
  });
  expect(await direct({ ...control, action: "confirm", revision: lobby.revision })).toEqual({ status: "ok" });
  expect(view().cup?.current?.slots).toEqual(slots.map((name) => (name === former.name ? "改名" : name)));
  room.stop();
});

it("invalidates stale starts and resolves an accepted second start after losing the reply", async () => {
  const { room, direct, records, view, play, ready, start, resume, control, state } = await cup(8);
  await direct(start);
  await play();
  await ready();
  const original = records.resume;
  records.resume = vi.fn(async (req) => {
    await original(req);
    return { status: "unknown" as const };
  });
  expect(await direct({ ...start, operationId: id() })).toMatchObject({ status: "denied" });
  const second = resume();
  expect(await direct(second)).toEqual({ status: "ok" });
  const originalSignal = view(1).game!.roundId;
  expect(
    await direct({ ...control, action: "operation-status", operation: "start", operationId: second.operationId }),
  ).toEqual({ status: "ok" });
  expect(view(1).game?.roundId).toBe(originalSignal);
  expect(
    await direct({ ...control, action: "close", operationId: id(), phase: "playing", revision: start.revision }),
  ).toMatchObject({ status: "denied" });
  expect(records.resume).toHaveBeenCalledOnce();
  expect(await state()).toMatchObject({ phase: "playing", roundNumber: 2, absentAt: null, breakAt: null });
  room.stop();
});

it("skips a bye in the same round as another pair, and preserves the final candidate through retry", async () => {
  const { room, direct, view, records, start, control, play, resume, reply, result } = await cup();
  await direct(start);
  await play();
  const { slots } = view(0).cup!.current!;
  const without = Number(slots[slots.indexOf("参加者0") ^ 1]!.slice(-1));
  for (let i = 0; i < 4; i++) expect(await reply(i, i !== without)).toEqual({ status: "ok" });
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view(0).game).toBeUndefined();
  expect(view(without).game).toBeUndefined();
  expect(room.lobby.players.filter((_, i) => view(i).game?.words)).toHaveLength(2);
  const original = records.publish;
  const candidates: unknown[] = [];
  records.publish = async (req) => {
    candidates.push(req.result);
    return candidates.length === 1 ? { status: "unknown" } : original(req);
  };
  await play();
  await advance(10001);
  expect(view().phase).toBe("failed");
  expect(view(0).result).toBeUndefined();
  expect(view(0).cup?.rounds).toHaveLength(1);
  expect(result().result_json).toBeNull();
  expect(
    await direct({ ...control, action: "retry", operationId: id(), choice: view().choice!, confirmed: true }),
  ).toEqual({ status: "ok" });
  await advance(10);
  expect(candidates).toHaveLength(2);
  expect(candidates[1]).toEqual(candidates[0]);
  const full = cupResult.parse(JSON.parse(String(result().result_json)));
  expect(view(0).result).toMatchObject({ players: full.players.slice(0, 4) });
  expect(view(without).result).toMatchObject({ players: full.players.slice(0, 4) });
  expect(view(without === 1 ? 2 : 1).result).toEqual(full);
  room.stop();
});

it.each(["manual", "absence", "timeout"])("keeps no partial records after %s during the break", async (reason) => {
  const { room, direct, start, control, result, view, state, play } = await cup();
  await direct(start);
  await play();
  if (reason === "manual") {
    expect(
      await direct({ ...control, action: "close", operationId: id(), phase: "break", revision: view().revision }),
    ).toEqual({ status: "closed" });
  } else {
    if (reason === "timeout") database.exec("UPDATE tournament_rooms SET absent_at=room_deadline+1");
    const details = await state();
    vi.setSystemTime((reason === "timeout" ? details.roomDeadline! : details.absentAt!) - offset);
    await room.check();
  }
  expect(result()).toMatchObject({ outcome: "cancelled", reason, result_json: null });
  room.stop();
});
