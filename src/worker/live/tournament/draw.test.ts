import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { afterEach, expect, it, vi } from "vitest";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import * as exchange from "../exchange-match";
import { target, type Lobby, type Player } from "./lobby";
import { advance, id, setup } from "./testing";

afterEach(() => { vi.restoreAllMocks(); });

function drawRoom(mode: "wins" | "cup", size: number) {
  return setup(true, false, undefined, {
    ...matchExample,
    config: mode === "cup" ? { mode, size: 4, replySeconds: 30, signupMinutes: 60 }
      : { mode, teamSize: size / 2, signupMinutes: 60 },
  });
}

it.each([
  ["wins", true], ["wins", false], ["cup", true], ["cup", false],
] as const)("requires a new broadcast grant for the first %s draw (transfer=%s)", async (mode, transfer) => {
  const { room, seats, logins, view } = await drawRoom(mode, 4);
  const { lobby } = room;
  const director = lobby.actors().find(actor => actor.kind === "director")!;
  const controlScreen = vi.mocked(director.socket!.send);
  const playerScreen = vi.mocked(lobby.players[0].socket!.send);
  const field = mode === "cup" ? "cup" : "pairs";
  const draws = (send: typeof controlScreen) => send.mock.calls
    .map(([data]) => JSON.parse(String(data)).view?.[field]).filter(Boolean);
  const revision = lobby.revision;
  lobby.players[2].confirmed = lobby.players[3].confirmed = false;
  const confirm = (index: number) => room.run({ identity: logins[index], command: {
    ...seats[index], action: "confirm", revision, inputProof: id(),
  } });
  expect(view()[field]).toBeUndefined();

  const grant = room.grant.bind(room);
  let checked = false;
  vi.spyOn(room, "grant").mockImplementation(async recipients => {
    const result = await grant(recipients);
    if (!result || recipients.length === 1) return result;
    if (!checked) {
      checked = true;
      await new Promise(resolve => setTimeout(resolve, 50));
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!transfer) return result;
    // Only the dual director's control screen lost access, not their player seat.
    return { ...result, heldControlGeneration: 2,
      allowed: who => who.id !== target(director).id && result.allowed(who) };
  });
  expect(await confirm(2)).toEqual({ status: "ok" });
  await advance(1);
  expect(checked).toBe(true);
  expect(await confirm(3)).toEqual({ status: "ok" });
  expect(lobby.revision).toBe(revision);
  const draw = view(0)[field];
  expect(draw).toBeDefined();
  await advance(50);
  expect(draws(controlScreen)).toEqual([]);
  expect(draws(playerScreen)).toEqual([]);
  await advance(100);
  if (transfer) {
    expect(draws(controlScreen)).toEqual([]);
    expect(controlScreen).toHaveBeenCalledWith(JSON.stringify({ type: "replaced" }));
  } else {
    expect(draws(controlScreen)).toContainEqual(draw);
    expect(draws(playerScreen)).toContainEqual(draw);
  }
  room.stop();
});

it("sends updated confirmations during slow checks while the cup draw remains hidden", async () => {
  const { room, seats, logins, view } = await drawRoom("cup", 4);
  const { lobby } = room;
  const send = vi.mocked(lobby.players[0].socket!.send);
  for (const player of lobby.players.slice(1)) player.confirmed = false;
  const grant = room.grant.bind(room);
  vi.spyOn(room, "grant").mockImplementation(async recipients => {
    const result = await grant(recipients);
    if (recipients.length > 1) await new Promise(resolve => setTimeout(resolve, 100));
    return result;
  });
  for (const index of [1, 2]) {
    expect(await room.run({ identity: logins[index], command: {
      ...seats[index], action: "confirm", revision: lobby.revision, inputProof: id(),
    } })).toEqual({ status: "ok" });
    await advance(60);
  }
  // Only the first check has returned. Its audience still sees the same fields.
  expect(send).toHaveBeenCalledTimes(1);
  const frame = JSON.parse(String(send.mock.calls[0][0]));
  expect(frame.view.cup).toBeUndefined();
  expect(frame.view.roster).toEqual(view(0).roster);
  room.stop();
});

async function fixture(mode: "wins" | "cup", names: string[]) {
  const { room, direct, control, connected, view } = await drawRoom(mode, names.length);
  const { lobby } = room;
  const shuffle = vi.spyOn(exchange, "permutation");
  function add(player: Player, name = player.name, team = player.team, proofs?: Player) {
    const seat = lobby.add({
      ...scope, action: "apply", name, ...(mode === "wins" && { team }),
      accepted: true, operationId: id(), noticeVersion: TOURNAMENT_NOTICE_VERSION, receipt: id(),
      screenProof: proofs?.screenProof ?? id(), returnProof: proofs?.returnProof ?? id(),
    }, player.login);
    if ("status" in seat) throw new Error("seating failed");
    return seat;
  }
  const original = [...lobby.players];
  original.forEach(p => lobby.remove(p));
  const players = original.map((p, i) => add(p, names[i]));
  async function confirm(bySeat = false) {
    expect(view().pairs).toBeUndefined();
    expect(view().cup).toBeUndefined();
    for (const p of lobby.players) {
      connected(p);
      p.confirmed = false;
      expect(await room.run({ identity: p.login, command: {
        ...scope, action: "confirm", role: "player", seatNumber: p.number, seatVersion: p.version,
        screenProof: p.screenProof, returnProof: p.returnProof, inputProof: id(), revision: lobby.revision,
      } })).toEqual({ status: "ok" });
    }
    expect(view().pairs).toBeUndefined();
    expect(view().cup).toBeUndefined();
    expect(await direct({ ...control, action: "confirm", revision: lobby.revision })).toEqual({ status: "ok" });
    const visible = view(0);
    const table = mode === "cup" ? visible.cup!.current!.slots : visible.pairs!.flatMap(p => [p.blue, p.white]);
    expect([...table].sort()).toEqual(visible.roster.map(p => p.name).sort());
    if (bySeat) return table.map(name => String(visible.roster.find(p => p.name === name)!.seatNumber));
    return table;
  }
  return { room, lobby, players, add, confirm, shuffle, direct, control, connected };
}

it.each(["wins", "cup"] as const)("keeps the guest's draw when the dual director reapplies in %s", async mode => {
  const { room, lobby, players: [owner], add, confirm, shuffle } = await fixture(mode, ["松", "松", "竹", "梅"]);
  const first = await confirm();
  lobby.remove(owner);
  const returned = add(owner);
  const second = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(1);
  expect(second).toEqual(first.map(name => name === "松（1）" ? "松（2）" : name === "松（2）" ? "松（1）" : name));
  lobby.remove(returned);
  add(returned, "桜");
  expect(await confirm()).toEqual(first.map(name => name === "松（1）" ? "桜" : name === "松（2）" ? "松" : name));
  expect(shuffle).toHaveBeenCalledTimes(1);
  room.stop();
});

it.each(["wins", "cup"] as const)("reuses only vacant guest IDs and reserves literal suffixes in %s", async mode => {
  const { room, lobby, players: [, guest], add, confirm, shuffle } = await fixture(mode, ["松", "松", "松", "松（2）"]);
  const first = await confirm();
  expect([...first].sort()).toEqual(["松（1）", "松（2）", "松（3）", "松（4）"]);
  lobby.remove(guest);
  add(guest);
  const second = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(1);
  expect(second).toEqual(first.map(name => name === "松（3）" ? "松（4）" : name === "松（4）" ? "松（3）" : name));
  room.stop();
});

it.each(["wins", "cup"] as const)("distinguishes a literal name from an earlier display suffix in %s", async mode => {
  const { room, lobby, players: [owner, guest], add, confirm, shuffle } = await fixture(mode, ["松", "松", "竹", "梅"]);
  const first = await confirm();
  lobby.remove(owner);
  lobby.remove(guest);
  const renamed = add(owner, "松（1）");
  const literal = add(guest, "松（2）");
  await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  lobby.remove(renamed);
  lobby.remove(literal);
  add(owner);
  add(guest);
  expect(await confirm()).toEqual(first);
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it("restores the original draw after reversing a team change with same-name guests", async () => {
  const { room, lobby, players: [owner, blue, white], add, confirm, shuffle } =
    await fixture("wins", ["桜", "松", "松", "梅"]);
  const first = await confirm();
  lobby.remove(owner);
  lobby.remove(white);
  const moved = add(owner, owner.name, "white");
  const extra = add(white, white.name, "blue");
  await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  for (const p of [moved, extra, blue]) lobby.remove(p);
  add(white);
  add(blue);
  add(owner);
  const restored = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  expect(restored).toEqual(first.map(name => name === "松（1）" ? "松（2）" : name === "松（2）" ? "松（1）" : name));
  room.stop();
});

it.each(["wins", "cup"] as const)("keeps the remaining guest's draw after reapplying in %s", async mode => {
  const { room, lobby, players: [, , a, b], add, confirm, shuffle } =
    await fixture(mode, ["桜", "竹", "松", "松"]);
  const first = await confirm();
  lobby.remove(a);
  const c = add(a, "梅");
  const previous = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  lobby.remove(b);
  const returned = add(b, b.name, b.team, b);
  expect(returned).not.toBe(b);
  const reapplied = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  expect(reapplied).toEqual(previous);

  lobby.remove(c);
  add(a);
  expect(await confirm()).toEqual(first.map(name => name === "松（1）" ? "松（2）" : name === "松（2）" ? "松（1）" : name));
  expect(shuffle).toHaveBeenCalledTimes(2);
  lobby.remove(returned);
  add(c);
  expect(await confirm()).toEqual(previous);
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it.each(["wins", "cup"] as const)("preserves seated guests across changes to a duplicate group in %s", async mode => {
  const { room, lobby, players, add, confirm, shuffle } =
    await fixture(mode, mode === "wins" ? ["桜", "竹", "杉", "松", "松", "松"] : ["桜", "松", "松", "松"]);
  const [a, b, c] = players.slice(-3);
  await confirm();
  lobby.remove(a);
  const replacement = add(a, "梅");
  const smaller = await confirm();
  lobby.remove(replacement);
  add(a);
  await confirm();
  lobby.remove(b);
  add(replacement);
  const restored = await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  // C stayed seated and now displays as 松（1） instead of 松（2）.
  expect(restored).toEqual(smaller.map(name => name === "松（1）" ? "松（2）" : name === "松（2）" ? "松（1）" : name));
  lobby.remove(c);
  add(c);
  expect(await confirm()).toEqual(smaller);
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it.each(["wins", "cup"] as const)("reserves both returning guests before assigning duplicate names in %s", async mode => {
  const { room, lobby, players, add, confirm, shuffle } =
    await fixture(mode, mode === "wins" ? ["桜", "竹", "杉", "松", "松", "松"] : ["桜", "松", "松", "松"]);
  const [a, b, c] = players.slice(-3);
  const first = await confirm(true);
  lobby.remove(a);
  lobby.remove(b);
  const backB = add(b, b.name, b.team, b);
  const backA = add(a, a.name, a.team, a);
  expect(backA.inputProof).toBeUndefined();
  expect(lobby.resolve({ ...scope, role: "player", seatNumber: a.number, seatVersion: a.version,
    screenProof: a.screenProof, returnProof: a.returnProof })).toBeUndefined();
  const expected = first.map(n => n === String(a.number) ? String(backA.number) :
    n === String(b.number) ? String(backB.number) : n);
  expect(await confirm(true)).toEqual(expected);
  expect(shuffle).toHaveBeenCalledTimes(1);

  lobby.remove(c);
  const other = add(c, "梅");
  await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  lobby.remove(other);
  lobby.remove(backB);
  const fresh = add(c);
  const again = add(b, b.name, b.team, b);
  expect(await confirm(true)).toEqual(expected.map(n => n === String(c.number) ? String(fresh.number) :
    n === String(backB.number) ? String(again.number) : n));
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it.each(["wins", "cup"] as const)("keeps a renamed guest's actual position in %s", async mode => {
  const { room, lobby, players: [, , a], add, confirm, shuffle } = await fixture(mode, ["桜", "竹", "松", "松"]);
  const first = await confirm(true);
  lobby.remove(a);
  const renamed = add(a, "楓", a.team, a);
  expect(await confirm(true)).toEqual(first.map(n => n === String(a.number) ? String(renamed.number) : n));
  expect(shuffle).toHaveBeenCalledTimes(1);
  room.stop();
});

it("distinguishes same-name guests changing sides and restores their original positions", async () => {
  const { room, lobby, players: [, a, b], add, confirm, shuffle } = await fixture("wins", ["桜", "松", "松", "竹"]);
  const first = await confirm(true);
  lobby.remove(a);
  lobby.remove(b);
  const movedA = add(a, a.name, b.team, a);
  const movedB = add(b, b.name, a.team, b);
  await confirm();
  expect(shuffle).toHaveBeenCalledTimes(2);
  lobby.remove(movedA);
  lobby.remove(movedB);
  const backB = add(b, b.name, b.team, b);
  const backA = add(a, a.name, a.team, a);
  expect(await confirm(true)).toEqual(first.map(n => n === String(a.number) ? String(backA.number) :
    n === String(b.number) ? String(backB.number) : n));
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it.each(["wins", "cup"] as const)("requires both guest proofs to recognise a new name in %s", async mode => {
  const { room, lobby, players: [, , a], add, confirm, shuffle } = await fixture(mode, ["桜", "竹", "松", "梅"]);
  await confirm();
  lobby.remove(a);
  const screenOnly = add(a, "楓", a.team, { ...a, returnProof: id() });
  await confirm();
  lobby.remove(screenOnly);
  add(a, "杉", a.team, { ...a, screenProof: id() });
  await confirm();
  expect(shuffle).toHaveBeenCalledTimes(3);
  room.stop();
});

function rotate(lobby: Lobby, player: Player) {
  player.socket = undefined;
  const screenProof = id();
  const nextReturnProof = id();
  expect(lobby.restore(player, {
    ...scope, action: "return", operationId: id(), returnProof: player.returnProof,
    screenProof, nextReturnProof,
  }, null, true)).toMatchObject({ status: "seated" });
  expect(player).toMatchObject({ screenProof, returnProof: nextReturnProof, confirmed: false });
}

it.each(["wins", "cup"] as const)("keeps the draw across guest proof rotations and renames in %s", async mode => {
  const { room, lobby, players: [, , a], add, confirm, shuffle } = await fixture(mode, ["桜", "竹", "松", "松"]);
  const original = { ...a };
  rotate(lobby, a);
  const atDraw = { ...a };
  const first = await confirm(true);
  let current = a;
  async function reapply(proofs: Player, name: string) {
    lobby.remove(current);
    current = add(a, name, a.team, proofs);
    expect(lobby.actors().every(actor => !actor.confirmed)).toBe(true);
    expect(current.inputProof).toBeUndefined();
    expect(await confirm(true)).toEqual(first.map(n => n === String(a.number) ? String(current.number) : n));
    expect(shuffle).toHaveBeenCalledTimes(1);
  }
  await reapply(atDraw, "楓");
  rotate(lobby, current);
  const latest = { ...current };
  await reapply(original, "杉");
  await reapply(latest, "桃");
  await reapply(atDraw, "柳");
  room.stop();
});

it.each([
  ["wins", true], ["wins", false], ["cup", true], ["cup", false],
] as const)("keeps separate seats when another guest uses an old pair in %s (rotated=%s)", async (mode, rotated) => {
  const { room, lobby, players: [, , a, b], add, confirm, shuffle } = await fixture(mode, ["桜", "竹", "松", "梅"]);
  if (rotated) rotate(lobby, a);
  const old = { ...a };
  rotate(lobby, a);
  lobby.remove(b);
  const other = add(b, "松", b.team, old);
  const first = await confirm(true);
  lobby.remove(other);
  lobby.remove(a);
  const backOther = add(other, "楓", other.team, old);
  const backA = add(a, "柳", a.team, a);
  expect(await confirm(true)).toEqual(first.map(n => n === String(a.number) ? String(backA.number) :
    n === String(other.number) ? String(backOther.number) : n));
  expect(shuffle).toHaveBeenCalledTimes(1);
  room.stop();
});

it.each(["wins", "cup"] as const)("keeps a guest's draw after an uncertain start is rejected in %s", async mode => {
  const { room, lobby, players: [, , guest], add, confirm, shuffle, direct, control, connected } =
    await fixture(mode, ["桜", "竹", "松", "松"]);
  const first = await confirm(true);
  const start = { ...control, action: "start", operationId: id(), revision: lobby.revision } as const;
  vi.spyOn(room.records, "start").mockRejectedValueOnce(new Error("response lost"));
  const fence = vi.spyOn(room.records, "fence").mockResolvedValue({ status: "denied" });
  expect(await direct(start)).toMatchObject({ status: "pending" });
  expect(fence).toHaveBeenCalled();
  expect(room.progress.lobby).toBe(true);
  expect(room.beforeStart).toBe(false);

  vi.spyOn(room.records, "disconnected").mockResolvedValue({ status: "denied" });
  room.sockets.drop(guest);
  const request = () => ({ ...scope, action: "return", operationId: id(), returnProof: guest.returnProof,
    screenProof: id(), nextReturnProof: id() } as const);
  const failed = request();
  const status = (cmd: ReturnType<typeof request>) =>
    room.run({ identity: null, command: { ...cmd, action: "return-status" } });
  expect(await status(failed)).toMatchObject({ reason: "uncommitted" });
  expect(await room.run({ identity: null, command: failed })).toMatchObject({ reason: "uncommitted" });
  const restore = request();
  const version = guest.version + 1;
  for (const reply of [await room.run({ identity: null, command: restore }), await status(restore)]) {
    expect(reply).toMatchObject({ status: "seated", seatNumber: guest.number, seatVersion: version });
  }
  expect(guest).toMatchObject({ screenProof: restore.screenProof, returnProof: restore.nextReturnProof });
  connected(guest);
  const remove = () => direct({ ...control, action: "remove", revision: lobby.revision, seatNumber: guest.number });
  expect(await remove()).toMatchObject({ reason: "expired" });
  fence.mockResolvedValue({ ...room.snapshot, status: "ok" });
  expect(await direct(start)).toMatchObject({ reason: "changed" });
  expect(await remove()).toEqual({ status: "ok" });
  const back = add(guest, "楓", guest.team, guest);
  const second = await confirm(true);
  expect(shuffle).toHaveBeenCalledTimes(1);
  expect(second).toEqual(first.map(n => n === String(guest.number) ? String(back.number) : n));

  lobby.remove(back);
  add(guest, "杉", guest.team, { ...guest, screenProof: failed.screenProof, returnProof: failed.nextReturnProof });
  await confirm(true);
  expect(shuffle).toHaveBeenCalledTimes(2);
  room.stop();
});

it.each(["wins", "cup"] as const)("keeps the roster locked after a successful start in %s", async mode => {
  const { room, lobby, players: [, , guest], confirm, direct, control } =
    await fixture(mode, ["桜", "竹", "松", "松"]);
  await confirm();
  const revision = lobby.revision;
  expect(await direct({ ...control, action: "start", operationId: id(), revision })).toEqual({ status: "ok" });
  expect(room.progress.lobby).toBe(false);
  expect(await direct({ ...control, action: "remove", revision, seatNumber: guest.number }))
    .toMatchObject({ reason: "expired" });
  expect(lobby.players).toContain(guest);
  room.stop();
});
