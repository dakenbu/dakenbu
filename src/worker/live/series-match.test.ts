import { expect, it } from "vitest";
import { sixPlayers } from "../../shared/exchange.test-helper";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import { wordKeystrokeRanges } from "../../shared/word-typing";
import { submit } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.UTC(2026, 11, 27, 5);
const limit = base + 3_600_000;
const end = base + TEMP_LIFETIME;
const latest = [limit - 738_000, limit - 369_000, limit];
const scores = [
  [900, 800, 500, 850, 750, 1000],
  [1000, 800, 600, 750, 700, 1050],
  [1000, 900, 1100, 750, 700, 950],
];

function setup(playingHost = false, signupMinutes = 60) {
  const config = { mode: "series", teamSize: 3, signupMinutes } as const;
  const room = new TemporaryPractice(TEMP_PACKS[0].id, base, end, undefined, undefined, config);
  const host = room.viewer(playingHost ? "b1" : "director", "director-tab", true);
  const visitor = room.viewer("visitor", "visitor-tab", false);
  const players = sixPlayers.map(({ memberId: id }) => playingHost && id === "b1" ? host : room.viewer(id, id + "-tab", false));
  room.connect(host, base);
  const lobby = (viewer = host) => {
    const l = room.view(viewer).round;
    if (l?.kind !== "lobby") throw new Error("expected lobby");
    return l;
  };
  const game = () => {
    const g = room.state.round;
    if (g?.kind !== "game") throw new Error("expected game");
    return g;
  };
  const board = (viewer = host) => room.view(viewer).series!;
  const signal = (now: number) => room.start(lobby().id, now, lobby().exchange!.revision);
  const fill = (at = base, names = sixPlayers.map(p => p.name)) => {
    for (let t = base; t < at; t += 60_000) {
      expect(room.advance(t)).toBe(true);
      room.ping(host, t);
    }
    room.ping(host, at);
    const id = lobby().id;
    for (const [i, viewer] of players.entries()) {
      room.connect(viewer, at);
      expect(room.join(viewer, id, names[i], at, sixPlayers[i].team)).toBeUndefined();
      expect(room.act(viewer, id, "ready", at)).toBeUndefined();
    }
    for (const viewer of new Set([...players, host])) {
      expect(room.confirm(viewer, id, lobby().exchange!.revision)).toBeUndefined();
    }
  };
  const accept = (at: number, returning = players) => {
    const id = lobby().id;
    for (const viewer of returning) {
      expect(room.join(viewer, id, undefined, at)).toBeUndefined();
      expect(room.act(viewer, id, "ready", at)).toBeUndefined();
    }
  };
  const logs = (points: number) => {
    const logs: WordPlayLog[] = [];
    let remaining = points / 10;
    for (const i of game().order) {
      if (!remaining) break;
      const word = room.pack.words[i];
      const length = wordKeystrokeRanges(word)[0].min;
      const keys = Math.min(length, remaining);
      logs.push({ wordId: word.id, correctKeys: keys, completedAtMs: 60_000, missKeys: 0, completed: keys === length });
      remaining -= keys;
    }
    return logs;
  };
  const reveal = (points: readonly number[] = scores[game().number - 1], delay = 0) => {
    const { id, endsAt } = game();
    room.advance(endsAt);
    for (const [i, value] of points.entries()) {
      expect(submit(room.state, id, players[i], room.pack, logs(value), endsAt))
        .toEqual({ receipt: value ? "accepted" : "empty" });
    }
    const published = endsAt + (points.length === players.length ? 2000 : 5000);
    expect(room.advance(published - 1)).toBe(true);
    expect(room.view(host).result).toBeUndefined();
    expect(room.advance(published + delay)).toBe(true);
    return published + delay;
  };
  return { room, players, host, visitor, fill, lobby, game, board, signal, accept, reveal, logs };
}

it.each([false, true])("finishes the six-player comeback after two full breaks, playing host %s", playingHost => {
  const { room, players, host, visitor, fill, lobby, game, board, signal, accept, reveal } = setup(playingHost, 1);
  expect(room.lastStart).toBe(base + 60_000);
  fill();
  const viewers = new Set([host, ...players]);
  expect(lobby().canStart).toBe(true);
  expect(lobby(players[1]).canStart).toBe(false);
  expect(room.view(visitor).series).toBeUndefined();
  expect(room.isSeries && room.isExchange && !room.seriesStarted).toBe(true);
  const orders: number[][] = [];
  const totals = [{ blue: 2200, white: 2600 }, { blue: 4600, white: 5100 }, { blue: 7600, white: 7500 }];
  const games = [{ blue: 2200, white: 2600 }, { blue: 2400, white: 2500 }, { blue: 3000, white: 2400 }];
  let at = base;
  for (const i of [0, 1, 2]) {
    expect(lobby().number).toBe(i + 1);
    expect(signal(at)).toBeUndefined();
    expect(room.seriesStarted && room.closedForEntry && room.hasSeriesSeat(players[2])).toBe(true);
    expect(room.hasSeriesSeat(visitor)).toBe(false);
    expect(game().players).toHaveLength(6);
    expect(game().startsAt).toBe(at + 4000);
    expect(game().endsAt).toBe(at + 64_000);
    expect(orders).not.toContainEqual(game().order);
    orders.push(game().order);
    expect(room.view(visitor).round).toBeNull();
    expect(room.view(visitor).series).toBeUndefined();
    for (const viewer of viewers) {
      expect(room.view(viewer).round).toMatchObject({ kind: "game", exchange: { mode: "series" } });
      expect(room.view(viewer).round).not.toHaveProperty("total");
      expect(board(viewer).rounds).toHaveLength(i);
      expect(board(viewer).awards).toBeUndefined();
      expect(board(viewer).resumeAt).toBeUndefined();
    }
    const published = reveal();
    expect(room.view(visitor).round).toBeNull();
    expect(room.view(visitor).series).toBeUndefined();
    expect(room.view(visitor).result).toBeUndefined();
    expect(room.read(visitor).results).toEqual([]);
    for (const viewer of viewers) {
      expect(board(viewer).values).toEqual(totals[i]);
      expect(board(viewer).rounds.map(row => row.values)).toEqual(games.slice(0, i + 1));
      expect(JSON.stringify(board(viewer))).not.toMatch(/memberId|-tab|seatVersion|correctKeys/);
      expect(room.view(viewer).result?.exchange?.values).toEqual(games[i]);
      expect(room.read(viewer).results.map(result => result.exchange?.values)).toEqual(games.slice(0, i + 1).reverse());
      expect(room.read(viewer).results).toHaveLength(i + 1);
      expect(JSON.stringify(room.read(viewer))).not.toContain("awards");
    }
    if (i === 2) break;
    expect(board().outcome).toBeUndefined();
    expect(board().awards).toBeUndefined();
    expect(board().chase).toEqual({ team: "blue", needed: i === 0 ? 401 : 501 });
    expect(board().resumeAt).toBe(published + 300_000);
    expect(board().roster.every(p => p.state === "pending")).toBe(true);
    expect(lobby().count).toBe(0);
    expect(lobby().expiresAt).toBe(latest[i + 1]);
    expect(room.inviteDeadline).toBe(end);
    accept(published, players.slice().reverse());
    expect(board().roster.every(p => p.state === "ready")).toBe(true);
    expect(lobby().canStart).toBe(false);
    at = published + 300_000;
    for (let t = published; t < at; t += 5000) {
      expect(room.advance(t)).toBe(true);
      for (const viewer of viewers) room.ping(viewer, t, t + 10_000);
    }
    expect(room.deadline).toBe(at);
    expect(room.advance(at - 1)).toBe(true);
    expect(signal(at - 1)).toMatch(/休憩/);
    const version = room.state.version;
    expect(room.advance(at)).toBe(true);
    expect(room.state.version).toBe(version + 1);
    expect(lobby().canStart).toBe(true);
    expect(lobby(players[1]).canStart).toBe(false);
    expect(room.advance(at)).toBe(true);
    expect(room.state.version).toBe(version + 1);
  }
  for (const viewer of viewers) {
    expect(room.view(viewer).round).toBeNull();
    expect(board(viewer).outcome).toBe("blue");
    expect(board(viewer).awards).toEqual({
      mvps: [{ name: "白3", team: "white", total: 3000, scores: [1000, 1050, 950] }],
      comebacks: [{ name: "青3", team: "blue", total: 2200, scores: [500, 600, 1100], improvement: 500 }],
    });
  }
  expect(room.advance(at + 66_000 + 110_000)).toBe(true);
  expect(room.read(host).results).toHaveLength(3);
});

it("retains original team, disambiguated names and confirmation across different seat orders and tab transfers", () => {
  const { room, players, visitor, host, fill, lobby, board, signal, accept, reveal } = setup(true);
  fill(base, ["同名", "同名", "同名（1）", "白1", "白2", "白3"]);
  const first = lobby();
  const names = first.roster!.map(p => p.name);
  signal(base);
  const at = reveal() + 300_000;
  const { id, exchange } = lobby();
  expect(room.practice(id, exchange!.revision)).toMatch(/募集/);
  expect(room.confirm(host, id, exchange!.revision)).toMatch(/終了/);
  expect(room.changePack(id, TEMP_PACKS[1].id)).toMatch(/変更/);
  expect(room.join(visitor, id, "別人", at, "blue")).toMatch(/初戦/);
  expect(room.join(players[0], id, undefined, at, "white")).toMatch(/所属/);
  expect(room.join(players[0], id, undefined, at, "blue", 1)).toMatch(/打順/);
  expect(room.join(players[0], id, "変更", at)).toMatch(/名前/);
  expect(room.join(players[1], first.id, undefined, at)).toMatch(/終了/);
  expect(room.advance(at)).toBe(true);
  accept(at, players.slice(1).reverse());
  expect(lobby().canStart).toBe(false);
  expect(signal(at)).toMatch(/全員/);
  expect(room.join(host, id, undefined, at, "blue")).toBeUndefined();
  room.act(host, id, "ready", at);
  expect(lobby().canStart).toBe(true);
  const old = lobby(players[1]).seatVersion;
  expect(room.remove(id, old!)).toMatch(/外せません/);
  room.act(players[1], id, "leave", at, old);
  expect(board().roster[1].state).toBe("pending");
  accept(at, [players[1]]);
  room.act(players[1], id, "leave", at, old);
  expect(board().roster[1].state).toBe("ready");
  expect(lobby().canStart).toBe(true);
  const next = room.viewer(players[1].member!.id, "new-page", false);
  room.connect(next, at);
  const current = lobby(next).seatVersion;
  expect(room.act(next, id, "transfer", at, old)).toMatch(/席/);
  expect(room.act(next, id, "transfer", at, current)).toBeUndefined();
  expect(lobby().canStart).toBe(false);
  room.act(next, id, "ready", at);
  expect(lobby().canStart).toBe(true);
  expect(room.advance(at, (_id, tab) => tab !== next.tab)).toBe(true);
  expect(lobby().canStart).toBe(false);
  expect(board().roster[1].state).toBe("preparing");
  room.act(next, id, "ready", at);
  players[1] = next;
  expect(signal(at)).toBeUndefined();
  reveal();
  expect(board().roster.map(row => row.name)).toEqual(names);
  for (const [i, viewer] of players.entries()) {
    expect(board(viewer).me).toBe(names[i]);
    expect(room.read(viewer).results.map(result => result.rows.find(row => row.me)?.name)).toEqual([names[i], names[i]]);
  }
});

it("reserves time through the last possible collection and accepts all three exact start cutoffs", () => {
  const { room, host, players, fill, lobby, signal, board, game, accept, reveal } = setup();
  fill(latest[0]);
  for (const [i, at] of latest.entries()) {
    expect(lobby().expiresAt).toBe(at);
    if (i) {
      expect(board().resumeAt).toBe(at);
      expect(room.advance(at - 1)).toBe(true);
      accept(at - 1);
      expect(signal(at - 1)).toMatch(/休憩/);
    }
    expect(room.advance(at)).toBe(true);
    expect(lobby().canStart).toBe(true);
    expect(signal(at)).toBeUndefined();
    expect(room.inviteDeadline).toBe(end);
    expect(game().number).toBe(i + 1);
    expect(reveal([])).toBe(at + 69_000);
  }
  expect(board().outcome).toBe("void");
  expect(board().rounds.every(r => r.outcome === "void")).toBe(true);
  expect(board().awards).toEqual({ mvps: [], comebacks: [] });
  expect(room.view(host).temporary?.closesAt).toBe(end);
  expect(room.read(players[0]).results.map(r => r.rows)).toEqual([[], [], []]);
  expect(room.advance(end - 1)).toBe(true);
  expect(room.advance(end)).toBe(false);
});

it.each([0, 1, 2])("does not start game %i (zero-based) a millisecond past its cutoff", index => {
  const { room, host, fill, lobby, signal, board, accept, reveal } = setup();
  fill(latest[0]);
  for (let i = 0; i < index; i++) {
    expect(signal(latest[i])).toBeUndefined();
    reveal([]);
    const at = latest[i + 1];
    expect(room.advance(at)).toBe(true);
    accept(at);
  }
  const missed = latest[index] + 1;
  expect(signal(missed)).toMatch(/受付/);
  expect(lobby().number).toBe(index + 1);
  expect(room.advance(missed)).toBe(index === 1);
  if (index === 1) {
    expect(room.view(host).round).toBeNull();
    expect(board().cancelled).toBe(true);
    expect(room.advance(limit)).toBe(false);
  }
});

it("keeps the first result if someone does not return, without publishing a match verdict or awards", () => {
  const { room, players, host, visitor, fill, lobby, signal, board, accept, reveal } = setup();
  fill();
  signal(base);
  reveal();
  expect(room.advance(latest[1])).toBe(true);
  accept(latest[1], players.slice(0, -1));
  const { id, exchange } = lobby();
  expect(lobby().canStart).toBe(false);
  expect(signal(latest[1])).toMatch(/全員/);
  expect(room.advance(latest[1] + 1)).toBe(true);
  expect(board().cancelled).toBe(true);
  expect(board().chase).toBeUndefined();
  expect(board().outcome).toBeUndefined();
  expect(board().awards).toBeUndefined();
  expect(room.view(host).round).toBeNull();
  expect(room.view(host).result?.exchange?.values).toEqual({ blue: 2200, white: 2600 });
  expect(room.read(players[5]).results).toHaveLength(1);
  expect(board(visitor)).toBeUndefined();
  expect(room.inviteDeadline).toBe(limit);
  expect(room.start(id, latest[1] + 1, exchange!.revision)).toBeTruthy();
});

it("cancels an incomplete match when even the minimum rest can no longer fit", () => {
  const { room, host, fill, signal, board, reveal } = setup();
  fill(latest[0]);
  signal(latest[0]);
  reveal([], 1);
  expect(board().cancelled).toBe(true);
  expect(board().resumeAt).toBeUndefined();
  expect(board().rounds).toHaveLength(1);
  expect(room.view(host).round).toBeNull();
});

it("starts the break and host recovery window at actual publication, not the scheduled reveal", () => {
  const { room, host, players, fill, signal, reveal, board } = setup();
  fill();
  signal(base);
  room.disconnect(host, base + 1);
  const at = reveal(scores[0], 700);
  expect(at).toBe(base + 66_700);
  expect(room.view(players[1]).result?.revealedAt).toBe(at);
  expect(board().resumeAt).toBe(at + 300_000);
  expect(room.view(players[1]).temporary?.closesAt).toBe(at + 120_000);
  expect(room.deadline).toBe(at + 120_000);
  expect(room.advance(at + 119_999)).toBe(true);
  expect(room.advance(at + 120_000)).toBe(false);
});

it("allows a new directing page to return without inheriting a player's ready state", () => {
  const { room, host, players, fill, lobby, signal, board, accept, reveal } = setup(true);
  fill();
  signal(base);
  const at = reveal();
  room.ping(host, at + 1000, at + 11_000);
  room.disconnect(host, at + 1001);
  expect(room.advance(at + 120_999)).toBe(true);
  const next = room.viewer("b1", "new-host", true);
  room.connect(next, at + 120_999);
  expect(room.advance(at + 300_000)).toBe(true);
  const id = lobby(next).id;
  expect(room.join(host, id, undefined, at + 300_000)).toMatch(/別のタブ/);
  accept(at + 300_000, [next, ...players.slice(1)]);
  expect(lobby(next).canStart).toBe(true);
  expect(lobby(host).canStart).toBe(false);
  room.disconnect(next, at + 300_001);
  expect(signal(at + 300_001)).toMatch(/主催者/);
  room.connect(host, at + 300_002);
  expect(lobby().seat).toBe("elsewhere");
  expect(board().roster[0].state).toBe("preparing");
  expect(lobby().canStart).toBe(false);
  expect(room.act(host, id, "transfer", at + 300_002, lobby().seatVersion)).toBeUndefined();
  expect(lobby().canStart).toBe(false);
  expect(room.act(host, id, "ready", at + 300_003)).toBeUndefined();
  expect(signal(at + 300_003)).toBeUndefined();
});

it("remembers each game's receipt only on its original page and retains unranked labels in the right game", () => {
  const { room, players, fill, game, signal, accept, reveal } = setup();
  fill();
  signal(base);
  const first = game().id;
  const at = reveal() + 300_000;
  expect(room.advance(at)).toBe(true);
  accept(at);
  signal(at);
  const newPage = room.viewer("b1", "reload", false);
  const { id, endsAt } = game();
  expect(room.seriesReceipt(players[0], first)).toEqual({ receipt: "accepted" });
  expect(room.seriesReceipt(newPage, first)).toBeUndefined();
  expect(room.seriesReceipt(players[0], id)).toBeUndefined();
  expect(room.act(players[0], first, "leave", at, game().players[0].seatVersion)).toBeTruthy();
  expect(room.act(players[0], id, "leave", endsAt - 1, game().players[0].seatVersion)).toBeUndefined();
  expect(room.advance(endsAt)).toBe(true);
  expect(submit(room.state, id, players[1], room.pack, [], endsAt)).toEqual({ receipt: "empty" });
  const logs = [{ wordId: room.pack.words[0].id, correctKeys: 1, missKeys: 20, completedAtMs: 60_000, completed: false }];
  expect(submit(room.state, id, players[2], room.pack, logs, endsAt + 3999)).toEqual({ receipt: "accepted" });
  expect(submit(room.state, id, players[3], room.pack, logs, endsAt + 4000)).toMatchObject({ status: 410 });
  const published = endsAt + 5000;
  expect(room.advance(published)).toBe(true);
  expect(room.seriesReceipt(players[0], id)).toEqual({ receipt: "withdrawn" });
  expect(room.seriesReceipt(players[1], id)).toEqual({ receipt: "empty" });
  expect(room.seriesReceipt(players[2], id)).toEqual({ receipt: "accepted" });
  expect(room.seriesReceipt(players[3], id)).toBeUndefined();
  const second = room.view(players[1]).result?.exchange;
  expect(second?.unrankedName).toBe("青2");
  expect(second?.outcome).toBe("blue");
  expect(second?.players.map(p => p.status)).toEqual(["withdrawn", "empty", "accepted", "missing", "missing", "missing"]);
  expect(second?.values).toEqual({ blue: 0, white: 0 });
  const third = published + 300_000;
  room.advance(third);
  accept(third);
  signal(third);
  reveal();
  expect(room.view(players[0]).result?.exchange?.unrankedName).toBeUndefined();
  expect(room.read(players[0]).results.map(r => r.exchange?.unrankedName)).toEqual([undefined, "青1", undefined]);
  expect(room.view(newPage).series?.awards?.mvps.map(m => m.name)).toEqual(["青3"]);
});

it("protects a timely submission checked after all collection and reveal timers", () => {
  const { room, players, fill, game, signal, board, logs } = setup();
  fill();
  signal(base);
  const { id, endsAt } = game();
  const arrived = endsAt + 3999;
  const processed = endsAt + 6000;
  expect(room.advance(processed, undefined, arrived)).toBe(true);
  expect(board().rounds).toHaveLength(0);
  expect(submit(room.state, id, players[0], room.pack, logs(500), arrived)).toEqual({ receipt: "accepted" });
  expect(room.advance(processed)).toBe(true);
  expect(board().rounds).toHaveLength(1);
  expect(board().resumeAt).toBe(processed + 300_000);
  expect(board().values).toEqual({ blue: 500, white: 0 });
});

it("permits a switch back to practice only during initial recruitment", () => {
  const { room, players, lobby } = setup();
  const first = lobby().id;
  expect(room.join(players[0], first, "青1", base, "blue")).toBeUndefined();
  expect(room.practice(first, lobby().exchange!.revision)).toBeUndefined();
  expect(lobby().id).not.toBe(first);
  expect(lobby().count).toBe(0);
  expect(lobby().exchange).toBeUndefined();
  expect(room.isSeries).toBe(false);
  expect(room.lastStart).toBe(limit);
});
