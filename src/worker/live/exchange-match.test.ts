import { afterEach, expect, it, vi } from "vitest";
import { exchangeRules } from "../../shared/exchange-rules";
import { sixConfig, sixDraw, sixExpected, sixPlayers, sixRecords } from "../../shared/exchange.test-helper";
import type { ExchangeConfig } from "../../shared/exchange";
import { LIVE_MAX_KEYS, LIVE_RETENTION, TEMP_LIFETIME, TEMP_PACKS, TEMP_START_WINDOW } from "../../shared/room-live";
import { wordKeystrokeRanges } from "../../shared/word-typing";
import type { WordPlayLog } from "../../shared/types";
import { submit } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.UTC(2026, 11, 27, 2);
const end = base + TEMP_LIFETIME;
const close = base + TEMP_START_WINDOW;
const small: ExchangeConfig = { mode: "total", teamSize: 2, signupMinutes: 5 };
afterEach(() => vi.restoreAllMocks());

function setup(config: ExchangeConfig = small, hostPlays = false) {
  const room = new TemporaryPractice(TEMP_PACKS[0].id, base, end, undefined, undefined, config);
  const host = room.viewer(hostPlays ? "b1" : "director", "director-tab", true);
  const guest = room.viewer("visitor", "visitor-tab", false);
  const id = room.state.round!.id;
  room.connect(host, base);
  const lobby = (viewer = host) => {
    const round = room.view(viewer).round;
    if (round?.kind !== "lobby") throw new Error("expected lobby");
    return round;
  };
  const revision = () => lobby().exchange!.revision;
  const players = sixPlayers.filter(p => p.memberId[1] <= String(config.teamSize)).map(p => ({
    ...p, viewer: hostPlays && p.memberId === "b1" ? host : room.viewer(p.memberId, p.memberId + "-tab", false),
  }));
  const join = (now = base, sameName = false) => {
    for (const { name, team, viewer } of players) {
      room.connect(viewer, now);
      expect(room.join(viewer, id, sameName ? "同名" : name, now, team)).toBeUndefined();
      expect(room.act(viewer, id, "ready", now)).toBeUndefined();
    }
  };
  const confirm = () => {
    for (const viewer of new Set([...players.map(p => p.viewer), host])) {
      expect(room.confirm(viewer, id, revision())).toBeUndefined();
    }
  };
  const leave = (index: number) => {
    const viewer = players[index].viewer;
    expect(room.act(viewer, id, "leave", base, lobby(viewer).seatVersion)).toBeUndefined();
  };
  return { room, id, host, guest, players, lobby, join, leave, confirm, revision };
}

// Construct legal logs for the actual shuffled pack, including partial final words.
function logs(room: TemporaryPractice, correct: number): WordPlayLog[] {
  const game = room.state.round;
  if (game?.kind !== "game") throw new Error("expected game");
  const entries: WordPlayLog[] = [];
  for (const i of game.order) {
    if (!correct) break;
    const word = room.pack.words[i];
    const length = wordKeystrokeRanges(word)[0].min;
    const keys = Math.min(length, correct);
    entries.push({ wordId: word.id, correctKeys: keys, completedAtMs: 60000, missKeys: 0, completed: keys === length });
    correct -= keys;
  }
  return entries;
}

it.each(["total", "wins"] as const)("rejects excess keys and reveals a valid maximum score in %s", mode => {
  const { room, id, host, players, join, confirm, revision } = setup({ ...small, mode });
  join();
  confirm();
  expect(room.start(id, base, revision())).toBeUndefined();
  const endAt = base + 64000;
  room.advance(endAt);
  const submitKeys = (count: number) => submit(room.state, id, players[0].viewer, room.pack, logs(room, count), endAt);
  expect(submitKeys(LIVE_MAX_KEYS + 1)).toMatchObject({ status: 400 });
  expect(submitKeys(LIVE_MAX_KEYS)).toEqual({ receipt: "accepted" });
  for (const { viewer } of players.slice(1)) {
    expect(submit(room.state, id, viewer, room.pack, [], endAt)).toEqual({ receipt: "empty" });
  }
  room.advance(endAt + 2000);
  const result = room.view(host).result!.exchange!;
  expect(result.players[0]).toMatchObject({ status: "accepted", score: LIVE_MAX_KEYS * 10 });
  expect(result.values).toEqual({ blue: mode === "total" ? LIVE_MAX_KEYS * 10 : 1, white: 0 });
  expect(result.outcome).toBe("blue");
});

it.each(["total", "wins"] as const)("plays the hand-calculated six-player %s match with one reveal and no rematch", mode => {
  const { room, id, host, guest, lobby, players, join, confirm, revision } = setup({ ...sixConfig, mode });
  const draw = vi.spyOn(exchangeRules, "draw").mockReturnValue(sixDraw);
  join();
  expect(lobby().canStart).toBe(false);
  expect(room.start(id, base, revision())).toMatch(/確認/);
  expect(lobby(guest).roster).toBeUndefined();
  expect(room.confirm(guest, id, revision())).toMatch(/タブ/);
  confirm();
  expect(lobby().canStart).toBe(true);
  expect(draw).toHaveBeenCalledTimes(mode === "wins" ? 1 : 0);
  expect(lobby().exchange!.pairs).toEqual(mode === "wins" ? [
    { blue: "青1", white: "白1" }, { blue: "青2", white: "白2" }, { blue: "青3", white: "白3" },
  ] : undefined);
  expect(lobby(guest).exchange!.pairs).toBeUndefined();
  expect(room.start(id, base, revision())).toBeUndefined();
  const endsAt = base + 64000;
  const notice = { id: id + ".start", at: base + 4000, expiresAt: endsAt, output: "screen", kind: "start" };
  expect(room.view(host).round).toMatchObject({ kind: "game", participant: false, exchange: { notice } });
  expect(room.view(guest).round).toMatchObject({ exchange: { ...sixConfig, mode } });
  expect(JSON.stringify(room.view(guest))).not.toMatch(/notice|青1|白1|pairs/);
  for (const { viewer, team } of players) {
    const game = room.view(viewer).round;
    if (game?.kind !== "game") throw new Error("expected game");
    expect(game.total).toBeUndefined();
    expect(game.exchange).toEqual({ ...sixConfig, mode, team, notice });
  }
  expect(room.advance(endsAt)).toBe(true);
  for (const { memberId, viewer } of players) {
    const record = sixRecords.get(memberId);
    if (record?.status !== "accepted") throw new Error("expected six valid scores");
    const payload = logs(room, record.score / 10);
    expect(submit(room.state, id, viewer, room.pack, payload, endsAt + 600)).toEqual({ receipt: "accepted" });
    expect(submit(room.state, id, viewer, room.pack, [], endsAt + 601)).toEqual({ receipt: "accepted" });
  }
  room.advance(endsAt + 1999);
  expect(room.read(host).results).toEqual([]);
  expect(room.view(players[0].viewer).result).toBeUndefined();
  room.advance(endsAt + 2000);
  const result = room.view(host).result!.exchange!;
  expect(result).toMatchObject({ ...sixExpected[mode], mode, notice: {
    id: id + ".result", at: endsAt + 2000, expiresAt: close, output: "screen", kind: "result",
  } });
  expect(JSON.stringify(result)).not.toMatch(/memberId|[bw][123]-tab|"[bw][123]"|wordId|correctKeys|missKeys/);
  for (const now of [endsAt + 2000, endsAt + 2000 + LIVE_RETENTION, close - 1]) {
    expect(room.advance(now)).toBe(true);
    for (const user of [host, ...players.map(p => p.viewer)]) {
      expect(room.view(user)).toMatchObject({ round: null, result: { exchange: result }, temporary: { closed: true } });
      expect(room.read(user).results).toHaveLength(1);
      expect(room.read(user).results[0].exchange).toEqual(result);
    }
    expect(room.view(guest).result).toBeUndefined();
    expect(room.read(guest).results).toEqual([]);
  }
  expect(room.advance(close)).toBe(false);
});

it.each(["total", "wins"] as const)("accepts new %s submissions up to the last millisecond from the original page only", mode => {
  const { room, id, host, players, join, confirm, revision } = setup({ ...small, mode });
  join();
  confirm();
  expect(room.start(id, base, revision())).toBeUndefined();
  const at = (ms: number) => base + 4000 + ms;
  const log = logs(room, 3);
  const first = players[0].viewer;
  const reload = room.viewer(players[0].memberId, "reloaded-tab", false);
  room.disconnect(first, at(58000));
  room.connect(reload, at(59000));
  room.advance(at(60000));
  expect(submit(room.state, id, reload, room.pack, log, at(60000))).toMatchObject({ status: 403 });
  room.connect(first, at(63400));
  expect(submit(room.state, id, first, room.pack, log, at(63500))).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, first, room.pack, [], at(63501))).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, players[1].viewer, room.pack, log, at(63999))).toEqual({ receipt: "accepted" });
  for (const [i, ms] of [64000, 64001].entries()) {
    room.advance(at(ms));
    expect(submit(room.state, id, players[i + 2].viewer, room.pack, log, at(ms))).toMatchObject({ status: 410 });
  }
  room.advance(at(64999));
  expect(room.view(host).result).toBeUndefined();
  room.advance(at(65000));
  const result = room.view(host).result!;
  expect(result.rows).toHaveLength(2);
  expect(result.exchange?.players.map(row => row.status)).toEqual(["accepted", "accepted", "missing", "missing"]);
  expect(result.exchange?.values).toEqual({ blue: mode === "total" ? 60 : 2, white: 0 });
});

it("requires both sides and the host, rejects duplicate memberships, and rechecks the playing page", () => {
  const { room, id, host, guest, players, lobby, join, revision } = setup(small, true);
  expect(room.changePack(id, TEMP_PACKS[1].id)).toMatch(/変更/);
  expect(room.join(host, id, "青1", base)).toMatch(/選んで/);
  expect(room.confirm(host, id, revision())).toMatch(/名簿/);
  join();
  expect(room.join(host, id, "青1", base, "white")).toMatch(/取り消し/);
  expect(room.join(guest, id, "応援", base, "white")).toMatch(/満員/);
  expect(room.practice(id, revision())).toMatch(/そろって/);
  const copy = room.viewer("b2", "new-tab", false);
  expect(room.confirm(copy, id, revision())).toMatch(/タブ/);
  for (const p of players.slice(1)) room.confirm(p.viewer, id, revision());
  expect(lobby().canStart).toBe(false);
  room.confirm(host, id, revision());
  expect(lobby().canStart).toBe(true);
  const original = players[1].viewer;
  const oldVersion = lobby(original).seatVersion;
  const confirmed = revision();
  expect(room.act(copy, id, "leave", base, oldVersion)).toMatch(/タブ/);
  expect(revision()).toBe(confirmed);
  expect(lobby().canStart).toBe(true);
  room.act(copy, id, "transfer", base, oldVersion);
  expect(lobby().canStart).toBe(false);
  expect(room.start(id, base, revision())).toMatch(/準備/);
  expect(room.confirm(original, id, revision())).toMatch(/タブ/);
  room.act(copy, id, "ready", base);
  expect(room.start(id, base)).toMatch(/名簿/);
  expect(room.start(id, base, revision())).toBeUndefined();
  expect(room.join(guest, id, "応援", base, "white")).toMatch(/終了/);
  expect(room.view(original).round).toMatchObject({ canPlay: false });
  expect(submit(room.state, id, original, room.pack, [], base + 64000)).toMatchObject({ status: 403 });
  expect(submit(room.state, id, copy, room.pack, [], base + 64000)).toEqual({ receipt: "empty" });
});

it("draws once per team membership across A → B → A even after reordering, renaming labels and reconnecting", () => {
  const { room, id, players, lobby, join, leave, confirm, revision, host } = setup({ ...small, mode: "wins" });
  const draw = vi.spyOn(exchangeRules, "draw");
  join(base, true);
  confirm();
  const version = room.state.version;
  confirm();
  expect(room.state.version).toBe(version);
  const initial = revision();
  const pairs = draw.mock.results[0].value;
  expect(lobby().roster?.map(p => p.name)).toEqual(["同名（1）", "同名（2）", "同名（3）", "同名（4）"]);
  for (const reset of [false, true]) {
    leave(0);
    leave(2);
    expect(lobby().exchange?.pairs).toBeUndefined();
    expect(lobby().exchange?.hostConfirmed).toBe(false);
    expect(lobby().roster?.every(p => !p.confirmed)).toBe(true);
    for (const p of [players[2], players[0]]) {
      const team = reset ? p.team : p.team === "blue" ? "white" : "blue";
      expect(room.join(p.viewer, id, undefined, base, team)).toBeUndefined();
      room.act(p.viewer, id, "ready", base);
    }
    expect(room.confirm(host, id, initial)).toMatch(/名簿/);
    confirm();
    expect(room.start(id, base, initial)).toMatch(/名簿/);
  }
  room.disconnect(players[0].viewer, base);
  room.connect(players[0].viewer, base + 1);
  room.act(players[0].viewer, id, "ready", base + 1);
  confirm();
  expect(draw).toHaveBeenCalledTimes(2);
  const score = vi.spyOn(exchangeRules, "score");
  const labels = players.map(p => lobby(p.viewer).roster!.find(row => row.me)!.name);
  expect(room.start(id, base + 1, revision())).toBeUndefined();
  room.advance(base + 70000);
  expect(score.mock.calls[0][3]).toEqual(pairs);
  expect(room.view(host).result!.exchange!.outcome).toBe("void");
  for (const [i, player] of players.entries()) {
    expect(room.view(player.viewer).result!.exchange?.unrankedName).toBe(labels[i]);
    expect(room.read(player.viewer).results[0].exchange?.unrankedName).toBe(labels[i]);
  }
  expect(room.view(host).result!.exchange!.unrankedName).toBeUndefined();
});

it("reserves a literal numbered name before assigning labels to namesakes across teams", () => {
  const { room, players, host, id, lobby, confirm, revision } = setup({ ...small, mode: "wins" });
  const raw = ["同名", "同名（1）", "同名", "同名（3）"];
  const labels = ["同名（2）", "同名（1）", "同名（4）", "同名（3）"];
  for (const [i, { viewer, team }] of players.entries()) {
    room.connect(viewer, base);
    expect(room.join(viewer, id, raw[i], base, team)).toBeUndefined();
    expect(room.act(viewer, id, "ready", base)).toBeUndefined();
  }
  confirm();
  const pairs = lobby().exchange!.pairs!;
  expect(lobby().roster!.map(row => row.name)).toEqual(labels);
  expect(room.start(id, base, revision())).toBeUndefined();
  const logsByPlayer = players.map((_, i) => logs(room, i + 1));
  room.advance(base + 64000);
  for (const [i, { viewer }] of players.entries()) {
    expect(submit(room.state, id, viewer, room.pack, logsByPlayer[i], base + 64000)).toEqual({ receipt: "accepted" });
  }
  room.advance(base + 66000);
  const result = room.view(host).result!.exchange!;
  expect(result.pairs).toEqual(pairs.map(pair => ({ ...pair, outcome: "white" })));
  expect(result.players).toEqual(players.map((p, i) => ({ name: labels[i], team: p.team, status: "accepted", score: 10 * (i + 1) })));
  for (const [i, { viewer }] of players.entries()) {
    expect(room.read(viewer).results[0].rows.find(row => row.me)?.name).toBe(labels[i]);
  }
});

it.each(["removed", "disconnected", "expired"])("invalidates a confirmed roster on %s", kind => {
  const { room, id, lobby, players, join, confirm, revision } = setup();
  join();
  confirm();
  const old = revision();
  const absent = players[0].viewer;
  if (kind === "removed") room.remove(id, lobby(absent).seatVersion!);
  else {
    if (kind === "disconnected") room.disconnect(absent, base);
    else room.act(absent, id, "away", base);
    room.advance(base + (kind === "disconnected" ? 10000 : 30000));
  }
  expect(revision()).toBeGreaterThan(old);
  expect(lobby().exchange).toMatchObject({ hostConfirmed: false, counts: { blue: 1, white: 2 } });
  expect(room.start(id, base + 30000, old)).toMatch(/名簿/);
  expect(room.practice(id, old)).toMatch(/変わり/);
  expect(room.practice(id, revision())).toBeUndefined();
  expect(lobby().exchange).toBeUndefined();
  expect(lobby()).toMatchObject({ expiresAt: close, count: 0, seat: null });
  expect(lobby().id).not.toBe(id);
  expect(room.start(id, base + 30000)).toBeTruthy();
});

it.each([1, 60])("accepts the exact %i-minute cutoff and rejects the next millisecond", signupMinutes => {
  const config = { ...small, signupMinutes };
  for (const offset of [-1, 0, 1]) {
    const { room, id, host, lobby, join, confirm, revision } = setup(config);
    const at = base + signupMinutes * 60000 + offset;
    expect(lobby().expiresAt).toBe(at - offset);
    for (let t = base; t < at; t += 60000) {
      expect(room.advance(t)).toBe(true);
      room.ping(host, t);
    }
    join(at - 1);
    confirm();
    expect(room.advance(at)).toBe(offset <= 0);
    if (offset === 1) {
      expect(room.start(id, at, revision())).toMatch(/受付/);
      continue;
    }
    expect(room.start(id, at, revision())).toBeUndefined();
    expect(room.view(host).temporary?.closesAt).toBe(Math.max(close, at + 120000));
    expect(room.advance(at + 69000)).toBe(true);
    expect(room.view(host).result!.exchange!.outcome).toBe("void");
  }
});

it.each([false, true])("waits two minutes from reveal for an absent director (returns %s)", returns => {
  const { room, id, host, join, confirm, revision } = setup();
  join();
  confirm();
  room.start(id, base, revision());
  room.disconnect(host, base + 1);
  expect(room.advance(base + 69000)).toBe(true);
  expect(room.deadline).toBe(base + 189000);
  expect(room.view(host).temporary?.closesAt).toBe(base + 189000);
  expect(room.advance(base + 188999)).toBe(true);
  if (returns) room.connect(host, base + 188999);
  expect(room.advance(base + 189000)).toBe(returns);
  if (returns) expect(room.view(host).temporary?.closesAt).toBe(close);
});

it.each([10000, 72000])("honours a missed heartbeat at %i even if the reveal callback is late", expiry => {
  const { room, id, host, join, confirm, revision } = setup();
  join();
  confirm();
  room.start(id, base, revision());
  room.ping(host, base + expiry - 10000, base + expiry);
  const until = base + Math.max(69000, expiry) + 120000;
  expect(room.advance(until - 1)).toBe(true);
  expect(room.deadline).toBe(until);
  expect(room.advance(until)).toBe(false);
});

it.each(["total", "wins"] as const)("accepts all twenty %s players plus their non-playing director", mode => {
  const { room, id, host, guest, lobby, revision } = setup({ ...small, mode, teamSize: 10 });
  const players = Array.from({ length: 20 }, (_, i) => room.viewer("p" + i, "tab" + i, false));
  for (const [i, viewer] of players.entries()) {
    room.connect(viewer, base);
    expect(room.join(viewer, id, "同名", base, i < 10 ? "blue" : "white")).toBeUndefined();
    expect(room.act(viewer, id, "ready", base)).toBeUndefined();
  }
  expect(room.join(guest, id, "余り", base, "white")).toMatch(/満員/);
  for (const viewer of [...players, host]) expect(room.confirm(viewer, id, revision())).toBeUndefined();
  expect(lobby().roster).toHaveLength(20);
  expect(room.start(id, base, revision())).toBeUndefined();
  room.advance(base + 64000);
  for (const viewer of players) {
    expect(submit(room.state, id, viewer, room.pack, logs(room, 1), base + 64000)).toEqual({ receipt: "accepted" });
  }
  room.advance(base + 66000);
  const result = room.view(host).result!.exchange!;
  const tied = mode === "wins" ? 0 : 100;
  expect(result).toMatchObject({ outcome: "draw", values: { blue: tied, white: tied } });
  expect(new Set(result.players.map(p => p.name)).size).toBe(20);
  expect(result.pairs?.length).toBe(mode === "wins" ? 10 : undefined);
});
