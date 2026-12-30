import { expect, it } from "vitest";
import { exchangeTeams } from "../../shared/exchange";
import { RELAY_LEAD } from "../../shared/relay";
import { TEMP_LIFETIME, TEMP_PACKS, TEMP_START_WINDOW } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import { wordKeystrokeRanges } from "../../shared/word-typing";
import { ExchangeMatch } from "./exchange-match";
import { dayAt, LiveMeter, midnight, type LiveMeasure } from "./metrics";
import type { Viewer } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const created = Date.UTC(2026, 11, 27, 3);
const closing = created + TEMP_LIFETIME;

// All offsets in the tests are relative to the beginning of leg one's
// typing time, not the start button or the beginning of the countdown.
function setup(teamSize = 2, ownerAt = 0, accept = created, opened = created, meter?: LiveMeter) {
  const room = new TemporaryPractice(TEMP_PACKS[0].id, opened, opened + TEMP_LIFETIME, meter, undefined,
    { mode: "relay", teamSize, signupMinutes: 60 });
  const owner = room.viewer(ownerAt ? "b" + ownerAt : "host", "host-tab", true);
  const visitor = room.viewer("visitor", "visitor-tab", false);
  room.connect(owner, opened);
  const id = room.state.round!.id;
  const blue = Array.from({ length: teamSize }, (_, i) => ownerAt === i + 1 ? owner : room.viewer("b" + (i + 1), "bt" + i, false));
  const white = Array.from({ length: teamSize }, (_, i) => room.viewer("w" + (i + 1), "wt" + i, false));
  const roster = [...blue, ...white];
  const lobby = (viewer = owner) => {
    const round = room.view(viewer).round;
    if (round?.kind !== "lobby") throw new Error("expected lobby");
    return round;
  };
  const revision = () => lobby().exchange!.revision;
  const prepare = (name?: string) => {
    for (let t = opened; t < accept; t += 60_000) {
      expect(room.advance(t)).toBe(true);
      room.ping(owner, t);
    }
    for (const [i, player] of roster.entries()) {
      room.connect(player, accept);
      expect(room.join(player, id, name ?? "選手" + i, accept, i < teamSize ? "blue" : "white", i % teamSize + 1)).toBeUndefined();
      expect(room.act(player, id, "ready", accept)).toBeUndefined();
    }
    for (const player of new Set([owner, ...roster])) expect(room.confirm(player, id, revision())).toBeUndefined();
  };
  const start = () => {
    prepare();
    expect(room.start(id, accept, revision())).toBeUndefined();
  };
  const current = () => {
    if (room.state.round?.kind !== "game") throw new Error("expected active leg");
    return room.state.round;
  };
  function logs(correct = 1, misses = 0): WordPlayLog[] {
    const list: WordPlayLog[] = [];
    for (const i of current().order) {
      if (!correct) break;
      const word = room.pack.words[i];
      const length = wordKeystrokeRanges(word)[0].min;
      const keys = Math.min(length, correct);
      list.push({ wordId: word.id, correctKeys: keys, missKeys: list.length ? 0 : misses,
        completedAtMs: 60000, completed: keys === length });
      correct -= keys;
    }
    return list;
  }
  const at = (t: number) => accept + RELAY_LEAD + t;
  const advance = (t: number) => {
    expect(room.advance(at(t))).toBe(true);
    expect(room.deadline).toBeGreaterThan(at(t));
  };
  const sample = (viewer: Viewer, t: number, second: number, correctKeys: number, missKeys = 0, legId = current().id) => {
    advance(t);
    room.relay!.sample(viewer, { type: "relay-progress", id: legId, second, correctKeys, missKeys }, at(t));
  };
  const send = (viewer: Viewer, t: number, wordLogs: WordPlayLog[], legId = current().id) => {
    advance(t);
    return room.relay!.submit(viewer, legId, wordLogs, at(t));
  };
  const watch = (viewer = owner) => room.view(viewer).relay!.watch!;
  const seat = (viewer: Viewer) => room.view(viewer).relay!.me!.seatVersion;
  return { room, owner, visitor, blue, white, roster, id, lobby, revision, prepare, start, current, logs,
    at, advance, sample, send, watch, seat };
}

it.each([-6001, -6000, -4000, -1, 0, 1])("counts both relay events on the signal day at JST midnight %ims", async offset => {
  const day = dayAt(created) + 1;
  const signal = midnight(day) + offset;
  const events: LiveMeasure[] = [];
  const pending: Promise<unknown>[] = [];
  const meter = new LiveMeter("temporary", { waitUntil: promise => pending.push(promise) },
    async (_, batch) => { events.push(...batch); });
  const { start, advance, at } = setup(2, 0, signal, signal, meter);
  start();
  advance(60_000);
  advance(128_000);
  meter.flush(at(128_000));
  await Promise.all(pending);
  const expected = offset < 0 ? day - 1 : day;
  expect(events.filter(e => e.type === "start" || e.type === "reveal")).toMatchObject([
    { type: "start", day: expected, seats: 4 }, { type: "reveal", day: expected, seats: 4 },
  ]);
});

it.each(["blue", "white"] as const)("distinguishes a full %s team from a single occupied slot", team => {
  const match = new ExchangeMatch({ mode: "relay", teamSize: 2, signupMinutes: 10 });
  match.setTeam("a", team, 1);
  expect(match.checkJoin("c", team, 1)?.message).toContain("別の打順");
  match.setTeam("b", team, 2);
  expect(match.checkJoin("a", team, 1)).toBeUndefined();
  expect(match.checkJoin("a", team, 2)?.message).toContain("取り消して");
  for (const leg of [1, 2]) {
    expect(match.checkJoin("c", team, leg)).toEqual({ full: true, message: team === "blue" ? "青は満員です。" : "白は満員です。" });
  }
  match.setTeam("b");
  expect(match.checkJoin("c", team, 2)).toBeUndefined();
});

it("requires every slot, confirmation and readiness in all 18 larger fields, regardless of signup order", () => {
  let fields = 0;
  for (let teamCount = 3; teamCount <= 10; teamCount++) {
    const teams = exchangeTeams(teamCount);
    for (let teamSize = 2; teamSize * teamCount <= 20; teamSize++) {
      const room = new TemporaryPractice(TEMP_PACKS[0].id, created, closing, undefined, undefined,
        { mode: "relay", teamSize, teamCount, signupMinutes: 60 });
      const host = room.viewer("host", "page", true);
      room.connect(host, created);
      const id = room.state.round!.id;
      const roster: Viewer[] = [];
      const revision = () => {
        const round = room.view(host).round;
        if (round?.kind !== "lobby") throw new Error("expected lobby");
        return round.exchange!.revision;
      };
      const inactive = exchangeTeams(10)[teamCount];
      if (inactive) expect(room.join(host, id, "host", created, inactive, 1)).toMatch(/チーム/);
      for (const team of [...teams].reverse()) for (let leg = teamSize; leg > 0; --leg) {
        expect(room.exchangeFull).toBe(false);
        const name = team + leg;
        const player = room.viewer(name, "tab-" + name, false);
        room.connect(player, created);
        expect(room.join(player, id, name, created, team, leg)).toBeUndefined();
        roster.push(player);
      }
      expect(room.exchangeFull).toBe(true);
      expect(room.practice(id, revision())).toBeTruthy();
      expect(room.join(roster[0], id, undefined, created, "white", 1)).toMatch(/取り消し/);
      for (const player of [host, ...roster.slice(1)]) expect(room.confirm(player, id, revision())).toBeUndefined();
      for (const player of roster.slice(1)) expect(room.act(player, id, "ready", created)).toBeUndefined();
      expect(room.start(id, created, revision())).toMatch(/確認/);
      expect(room.confirm(roster[0], id, revision())).toBeUndefined();
      expect(room.start(id, created, revision())).toMatch(/準備/);
      expect(room.act(roster[0], id, "ready", created)).toBeUndefined();
      expect(room.start(id, created, revision())).toBeUndefined();
      const relay = room.view(host).relay!;
      expect(Object.keys(relay.lineup)).toEqual(teams);
      for (const team of teams) {
        expect(relay.lineup[team]).toEqual(Array.from({ length: teamSize }, (_, i) => team + (i + 1)));
      }
      fields++;
    }
  }
  expect(fields).toBe(18);
});

it("locks unique team positions and invalidates a confirmation when a position is released", () => {
  const { room, owner, blue, white, visitor, lobby, id, revision } = setup();
  const [one, two] = blue;
  for (const n of [undefined, 0, -1, 1.5, 3]) expect(room.join(one, id, "名", created, "blue", n)).toMatch(/打順/);
  for (const p of [...blue, ...white]) room.connect(p, created);
  expect(room.join(one, id, "名", created, "blue", 2)).toBeUndefined();
  expect(room.join(two, id, "名", created, "blue", 2)).toMatch(/打順/);
  expect(room.join(one, id, "名", created, "blue", 1)).toMatch(/取り消し/);
  expect(lobby(visitor).roster).toBeUndefined();
  expect(lobby(visitor).exchange!.occupied).toEqual({ blue: [2], white: [] });
  room.join(two, id, "名", created, "blue", 1);
  room.join(white[0], id, "名（1）", created, "white", 1);
  room.join(white[1], id, "名", created, "white", 2);
  const confirm = () => {
    for (const p of [...blue, ...white, owner]) {
      if (p !== owner) room.act(p, id, "ready", created);
      expect(room.confirm(p, id, revision())).toBeUndefined();
    }
  };
  confirm();
  const old = revision();
  expect(room.remove(id, lobby(one).seatVersion!)).toBeUndefined();
  expect(lobby().exchange).toMatchObject({ hostConfirmed: false, occupied: { blue: [1], white: [1, 2] } });
  expect(room.join(one, id, "名", created, "blue", 2)).toBeUndefined();
  expect(room.start(id, created, old)).toMatch(/変わりました/);
  expect(room.start(id, created, revision())).toMatch(/確認/);
  confirm();
  expect(room.start(id, created, revision())).toBeUndefined();
  expect(room.view(owner).relay?.lineup).toEqual({ blue: ["名（2）", "名（4）"], white: ["名（1）", "名（3）"] });
  expect(room.view(one).relay?.me?.leg).toBe(2);
  expect(room.view(two).round).toMatchObject({ participant: true, canPlay: true });
  expect(room.join(visitor, id, "飛び入り", created, "blue", 2)).toBeTruthy();
});

it("collects the first leg while the second is playing, then replaces 200 by 181 and adds 10 once", () => {
  const { room, owner, visitor, id, blue, white, at, advance, start, current, logs, send, sample, watch } = setup();
  start();
  const firstOrder = current().order;
  const submitted = logs(20, 1);
  sample(blue[0], 59_000, 59, 20);
  sample(white[0], 59_000, 59, 12);
  expect(watch().board).toMatchObject({ phase: "live", second: 59, values: { blue: 200, white: 120 }, gap: 80 });
  expect(send(blue[0], 59_999, submitted)).toMatchObject({ status: 425 });
  advance(60_000);
  const second = current();
  expect(second).toMatchObject({ number: 2, startsAt: at(63_000), endsAt: at(123_000) });
  expect(second.order).not.toEqual(firstOrder);
  expect(second.id).not.toBe(id);
  expect(watch(blue[0]).board).toEqual({ phase: "collecting", leg: 1, second: 59, values: { blue: 200, white: 120 } });
  expect(watch(blue[1])).toBeUndefined();
  expect(room.view(visitor).relay).toBeUndefined();
  expect(send({ ...blue[0], tab: "reloaded" }, 60_001, submitted, id)).toMatchObject({ status: 403 });
  expect(send(blue[0], 60_002, [{ ...submitted[0], wordId: "bad" }], id)).toMatchObject({ status: 400 });
  expect(send(blue[0], 63_500, submitted, id)).toEqual({ receipt: "accepted" });
  expect(send(blue[0], 63_501, [], id)).toEqual({ receipt: "accepted" });
  sample(blue[1], 64_000, 1, 1);
  sample(white[1], 64_000, 1, 0);
  expect(send(white[0], 64_000, submitted, id)).toMatchObject({ status: 410 });
  expect(send(white[0], 64_001, [], id)).toMatchObject({ status: 410 });
  expect(watch().board).toEqual({ phase: "collecting", leg: 1, second: 59, values: { blue: 200, white: 120 } });
  expect(room.read(owner)).toEqual({ results: [] });
  advance(65_000);
  expect(watch().board).toMatchObject({ phase: "live", leg: 2, second: 1, values: { blue: 191, white: 0 }, gap: 191 });
  expect(watch().results).toEqual([{ leg: 1, revealedAt: at(65_000),
    status: { blue: "accepted", white: "missing" }, recalculated: ["blue"] }]);
  expect(send(blue[0], 65_100, [], id)).toEqual({ receipt: "accepted" });
  sample(blue[0], 65_100, 57, 500, 0, id);
  room.connect(blue[0], at(65_100));
  expect(watch(blue[0]).board.values.blue).toBe(191);
  expect(room.read(blue[1]).results).toHaveLength(0);
  expect(room.read(blue[0]).results[0].rows[0].score).toBe(181);
  advance(123_000);
  expect(watch().board.phase).toBe("finalizing");
  expect(watch().board.outcome).toBeUndefined();
  expect(watch().board.gap).toBeUndefined();
  expect(send(blue[1], 123_600, [])).toEqual({ receipt: "empty" });
  expect(send(white[1], 123_600, logs(20))).toEqual({ receipt: "accepted" });
  advance(124_999);
  expect(watch().board.phase).toBe("finalizing");
  advance(125_000);
  expect(room.view(owner).round).toBeNull();
  expect(watch().board).toMatchObject({ phase: "final", outcome: "white", values: { blue: 181, white: 200 }, gap: 19 });
  expect(room.view(visitor).relay).toBeUndefined();
  for (const p of [owner, visitor, ...blue, ...white]) {
    const expected = p === owner ? [2, 1] : p === visitor ? [] : [blue.includes(p) ? blue.indexOf(p) + 1 : white.indexOf(p) + 1];
    expect(room.read(p).results.map(r => r.number)).toEqual(expected);
  }
});

it.each([59_910, 60_000])("decides a withdrawal arriving %ims into the anchor on the room clock", elapsed => {
  const { room, blue, white, start, sample, advance, at, current, seat, watch } = setup();
  start();
  advance(65_000);
  sample(blue[1], 122_010, 59, 20);
  sample(white[1], 122_010, 59, 19);
  expect(watch().board.values).toEqual({ blue: 200, white: 190 });
  const arrived = 63_000 + elapsed;
  advance(arrived);
  expect(room.act(blue[1], current().id, "leave", at(arrived), seat(blue[1]))).toBeUndefined();
  expect(watch().board.values.blue).toBe(elapsed < 60_000 ? 0 : 200);
  if (elapsed < 60_000) expect(watch(blue[1])).toBeUndefined();
  advance(128_000);
  expect(watch().results[1].status.blue).toBe(elapsed < 60_000 ? "withdrawn" : "missing");
});

it("keeps a director's turn private on every tab, even after starting failure or withdrawal", () => {
  const { room, owner, id, blue, white, start, advance, watch, seat, sample, send, current, at } = setup(2, 2);
  start();
  const copy = { ...owner, tab: "other", owner: false };
  sample(white[0], 1000, 1, 10);
  sample(blue[0], 1000, 1, 20);
  expect(watch(owner).board.gap).toBe(100);
  advance(60_000);
  expect(room.act(owner, current().id, "leave", at(60_000), seat(owner), true)).toBeUndefined();
  expect(send(blue[0], 60_600, [], id)).toEqual({ receipt: "empty" });
  expect(send(white[0], 60_600, [], id)).toEqual({ receipt: "empty" });
  advance(62_000);
  expect(watch(blue[0]).results).toHaveLength(1);
  for (const p of [owner, copy]) {
    expect(watch(p)).toBeUndefined();
    expect(room.read(p).results).toEqual([]);
    expect(room.view(p).temporary?.hasHistory).toBe(false);
  }
  sample(owner, 64_000, 1, 8);
  sample(white[1], 64_000, 1, 4);
  expect(watch(blue[0]).board).toMatchObject({ noRecord: ["blue"], values: { blue: 0, white: 40 }, gap: 40 });
  expect(room.act(white[1], current().id, "leave", at(65_000), seat(white[1]))).toBeUndefined();
  expect(watch(white[1])).toBeUndefined();
  expect(watch(blue[0]).board.phase).toBe("no-record");
  expect(watch(blue[0]).board.gap).toBeUndefined();
  advance(123_000);
  expect(room.read(owner).results).toHaveLength(1);
  advance(125_000);
  expect(watch().results[1].status).toEqual({ blue: "failed", white: "withdrawn" });
  expect(watch().board).toMatchObject({ phase: "final", noRecord: ["blue", "white"], outcome: "void" });
  expect(room.read(owner).results).toHaveLength(2);
  expect(room.read(copy).results.map(r => r.number)).toEqual([2]);
});

it("distinguishes invalid records from missing ones and only counts attempts by the playing page", () => {
  const { blue, white, id, advance, start, send, watch, logs } = setup();
  start();
  const invalid = [{ ...logs()[0], wordId: "unknown" }];
  expect(send(blue[0], 60_600, invalid, id)).toMatchObject({ status: 400 });
  expect(send({ ...white[0], tab: "other" }, 60_601, invalid, id)).toMatchObject({ status: 403 });
  expect(send(blue[1], 60_602, invalid, id)).toMatchObject({ status: 403 });
  expect(send(white[0], 64_000, invalid, id)).toMatchObject({ status: 410 });
  advance(65_000);
  expect(watch().results[0].status).toEqual({ blue: "invalid", white: "missing" });
  expect(send(blue[1], 123_000, invalid)).toMatchObject({ status: 400 });
  expect(send(blue[1], 123_010, [])).toEqual({ receipt: "empty" });
  advance(128_000);
  expect(watch().results[1].status).toEqual({ blue: "empty", white: "missing" });
});

it("pins each future seat to the last prepared page and rejects late transfer, reads and submissions", () => {
  const { room, id, blue, white, at, start, advance, watch, seat, current, sample, send, logs } = setup();
  start();
  const old = blue[1], replacement = { ...old, tab: "new" };
  const saved = seat(old);
  room.connect(replacement, at(5000));
  expect(room.act(replacement, id, "transfer", at(5000), saved)).toBeUndefined();
  expect(seat(replacement)).not.toBe(saved);
  expect(room.act(old, id, "ready", at(5001), saved)).toBeTruthy();
  expect(room.act(old, id, "transfer", at(5001), saved)).toBeTruthy();
  expect(room.view(replacement).relay!.me).toMatchObject({ ready: false, seat: "here" });
  expect(room.act(replacement, id, "ready", at(59_999), seat(replacement))).toBeUndefined();
  room.disconnect(white[1], at(59_999));
  advance(60_000);
  expect(room.view(replacement).round).toMatchObject({ canPlay: true });
  expect(room.view(old).round).toMatchObject({ participant: true, canPlay: false });
  expect(watch(old)).toBeUndefined();
  expect(room.act(old, id, "transfer", at(60_000), seat(old))).toBeTruthy();
  const missed = white[1];
  room.connect(missed, at(60_001));
  expect(room.view(missed).relay!.me?.absent).toBe(true);
  expect(room.act(missed, id, "ready", at(60_001), seat(missed))).toBeTruthy();
  expect(watch(missed).board).toMatchObject({ phase: "collecting", leg: 1 });
  sample(old, 66_000, 3, 20);
  expect(watch(missed).board).toMatchObject({ second: 0, noRecord: ["white"] });
  sample(replacement, 66_000, 3, 2);
  expect(watch(missed).board).toMatchObject({ phase: "live", values: { blue: 20, white: 0 } });
  expect(room.act(old, current().id, "leave", at(66_000), seat(old))).toBeTruthy();
  const values = logs(1, 4);
  expect(send(old, 123_000, values)).toMatchObject({ status: 403 });
  expect(send(missed, 123_000, values)).toMatchObject({ status: 403 });
  expect(send(replacement, 123_000, values)).toEqual({ receipt: "accepted" });
  advance(125_000);
  expect(watch(missed).board).toMatchObject({ outcome: "blue", noRecord: ["white"], values: { blue: 0, white: 0 } });
  expect(watch(missed).board.gap).toBeUndefined();
  expect(room.read(missed)).toEqual({ results: [] });
  expect(room.read(old).results[0].rows[0].score).toBe(0);
});

it("holds the whole empty leg and never restores the gap at the preceding publication", () => {
  const { room, id, blue, white, start, seat, advance, at, watch, current } = setup(3);
  start();
  for (const side of [blue, white]) {
    room.act(side[0], id, "leave", at(0), seat(side[0]));
    for (const p of side.slice(1)) room.act(p, id, "away", at(0), seat(p));
  }
  for (const t of [60_000, 62_000, 63_000, 122_999, 123_000, 124_999, 125_000]) {
    advance(t);
    expect(watch().board.gap).toBeUndefined();
    expect(watch().board.leader).toBeUndefined();
  }
  expect(current()).toMatchObject({ number: 3, startsAt: at(126_000), endsAt: at(186_000), players: [] });
  advance(188_000);
  expect(watch().board.outcome).toBe("void");
  expect(watch().results.map(r => r.status.blue)).toEqual(["withdrawn", "absent", "absent"]);
  for (const viewer of [...blue.slice(1), ...white.slice(1)]) expect(room.read(viewer).results).toEqual([]);
});

it("keeps the last common point until lag recovers, and removes only a confirmed withdrawal", () => {
  const { room, blue, white, id, start, at, advance, sample, watch, seat } = setup();
  start();
  sample(blue[0], 30_000, 30, 20);
  sample(white[0], 30_000, 30, 15);
  const lead = watch().notice!;
  expect(lead).toMatchObject({ kind: "resume", output: "common", gap: 50 });
  room.disconnect(blue[0], at(30_001));
  sample(white[0], 31_000, 31, 18);
  expect(watch().notice).toEqual(lead);
  expect(watch().board.second).toBe(30);
  room.connect(blue[0], at(32_990));
  sample(blue[0], 33_000, 31, 20, 1);
  expect(watch().board).toMatchObject({ phase: "live", second: 31, values: { blue: 181, white: 180 }, gap: 1 });
  advance(34_000);
  expect(watch().board.phase).toBe("stale");
  sample(white[0], 34_001, 33, 22);
  sample(blue[0], 35_000, 33, 20, 1);
  expect(watch().board.phase).toBe("stale");
  sample(white[0], 35_000, 34, 23);
  sample(blue[0], 35_000, 34, 21, 1);
  expect(watch().board).toMatchObject({ phase: "live", second: 34, leader: "white" });
  expect(watch().notice).toMatchObject({ kind: "resume" });
  expect(watch().notice!.id).not.toBe(lead.id);
  sample(white[0], 36_000, 36, 25);
  room.act(blue[0], id, "leave", at(36_000), seat(blue[0]));
  expect(watch().board).toMatchObject({ second: 36, gap: 250, values: { blue: 0, white: 250 }, noRecord: ["blue"] });
  advance(60_000);
  expect(watch().board).toMatchObject({ phase: "collecting", second: 36, values: { blue: 0, white: 250 } });
});

it.each([[2, 3_527_000], [3, 3_464_000], [10, 3_023_000]])("allows a %i-leg start through the anchor cutoff", (size, offset) => {
  const acceptedAt = created + offset;
  const { room, owner, lobby, prepare, revision, id } = setup(size, 0, acceptedAt);
  expect(lobby().expiresAt).toBe(acceptedAt);
  prepare();
  expect(room.start(id, acceptedAt + 1, revision())).toBeTruthy();
  expect(room.start(id, acceptedAt, revision())).toBeUndefined();
  expect(room.view(owner).temporary).toMatchObject({ closesAt: closing, expiresAt: closing });
  const anchor = created + TEMP_START_WINDOW;
  expect(room.advance(anchor)).toBe(true);
  expect(room.view(owner).round).toMatchObject({ startsAt: anchor, endsAt: anchor + 60_000, number: size });
  expect(room.advance(anchor + 65_000)).toBe(true);
  expect(room.view(owner).relay?.watch?.board.phase).toBe("final");
  expect(room.advance(closing - 1)).toBe(true);
  expect(room.advance(closing)).toBe(false);
});

it("waits for the final publication before starting an absent director's two-minute grace period", () => {
  const { room, owner, blue, white, advance, start, send, watch, id, at } = setup(4);
  start();
  room.disconnect(owner, at(0));
  for (const p of [blue[0], white[0]]) send(p, 60_600, [], id);
  advance(62_000);
  advance(182_000);
  advance(249_000);
  expect(watch(blue[0]).board.phase).toBe("finalizing");
  advance(254_000);
  expect(room.view(blue[0]).temporary?.closesAt).toBe(at(374_000));
  advance(373_999);
  expect(room.advance(at(374_000))).toBe(false);
});
