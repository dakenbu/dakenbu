import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CupConfig, CupSize } from "../../shared/cup";
import { exchangeTeams, type ExchangeConfig } from "../../shared/exchange";
import { LIVE_BUSY, TEMP_FINISH_WINDOW, TEMP_LIFETIME, TEMP_PACKS, TEMP_START_WINDOW, type LiveServerMessage, type LiveView } from "../../shared/room-live";
import type { PhraseReply } from "../../shared/temporary-entry";
import type { WordPlayLog } from "../../shared/types";
import { wordKeystrokeRanges } from "../../shared/word-typing";
import { dayAt, type LiveMeasure, type ObserveLive } from "./metrics";
import { TemporaryLive } from "./temporary";
import { SCORE_PAGE, scorePage, TEMP_LEASE_TTL, temporaryWithdrawal } from "./protocol";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    constructor(ctx: unknown) { this.ctx = ctx; }
  },
}));

const base = Date.UTC(2026, 11, 21);

class FakeSocket {
  static OPEN = 1;
  peer!: FakeSocket;
  readyState = 1;
  out: (LiveServerMessage | PhraseReply)[] = [];
  code?: number;
  reason?: string;
  events = new Map<string, (event: { data: string; code?: number; wasClean?: boolean }) => void>();
  closeDelay = 0;
  closeEvents = 0;
  send(data: string) { this.peer.out.push(JSON.parse(data)); }
  accept() {}
  addEventListener(type: string, fn: (event: { data: string; code?: number; wasClean?: boolean }) => void) { this.events.set(type, fn); }
  close(code: number, reason: string) {
    if (this.readyState === 3) return;
    const ends = [this, this.peer];
    for (const end of ends) {
      end.code = code;
      end.reason = reason;
      end.readyState = 3;
    }
    const notify = () => {
      for (const end of ends) {
        end.closeEvents++;
        end.events.get("close")?.({ data: "", code, wasClean: code === 1000 || code === 1001 });
      }
    };
    const delay = Math.max(this.closeDelay, this.peer.closeDelay);
    if (delay) setTimeout(notify, delay);
    else queueMicrotask(notify);
  }
  receive(data: object) { this.peer.events.get("message")!({ data: JSON.stringify(data) }); }
  ping() { this.receive({ type: "ping", sent: 0 }); }
  get view() {
    const state = this.out.filter(m => m.type === "state").at(-1);
    if (!state) throw new Error("expected a snapshot");
    return state.view;
  }
}

// Node's Response rejects 101. Drive the server's event listeners from
// the client end returned by an upgrade.
class Upgrade extends Response {
  simulated?: FakeSocket;
  constructor(body?: BodyInit, init?: ResponseInit & { webSocket: FakeSocket }) {
    super(body, init?.status === 101 ? { status: 200 } : init);
    this.simulated = init?.webSocket;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: base });
  vi.stubGlobal("Response", Upgrade);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("WebSocketPair", class {
    0 = new FakeSocket();
    1 = new FakeSocket();
    constructor() {
      this[0].peer = this[1];
      this[1].peer = this[0];
    }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function who(i: number) {
  return { tab: (200 + i).toString(16).padStart(32, "0"), guest: i.toString(16).padStart(32, "0") };
}

async function setup(expiresAt = base + TEMP_LIFETIME, observeLive?: ObserveLive,
  options?: { displayPhrase?: string; leaseLimit?: number }, exchange?: ExchangeConfig, cup?: CupConfig) {
  const release = vi.fn(async () => Response.json({ ok: true, validUntil: options?.leaseLimit ?? Date.now() + TEMP_LEASE_TTL }));
  const exclusive = vi.fn((fn: () => Promise<unknown>) => fn());
  const ctx = {
    blockConcurrencyWhile: exclusive,
    waitUntil: () => {},
    exports: {
      TemporaryQuota: { getByName: () => ({ fetch: release }) },
      TemporaryDirectory: { getByName: () => ({ fetch: async () => Response.json({ ok: true }) }) },
    },
  } as unknown as DurableObjectState;
  const room = new TemporaryLive(ctx, { observeLive } as never);
  const url = "https://temporary.internal/";
  const post = async (data: object) => "op" in data && (data.op === "leave" || data.op === "decline")
    ? room.withdraw(temporaryWithdrawal.parse(data))
    : room.fetch(new Request(url, { method: "POST", body: JSON.stringify(data) }));
  const entry = options ? { code: "k7m", assignment: "assignment", verifier: "test-verifier" } : undefined;
  const create = await post({ op: "create", guest: who(0).guest, packId: TEMP_PACKS[0].id, expiresAt, lease: "local",
    entry, displayPhrase: options?.displayPhrase, exchange, cup });
  expect(create.ok).toBe(true);
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", confirm: true }),
  });
  release.mockClear();
  const { host } = await create.json<{ host: string }>();
  const ticket = async (body: object) => {
    const res = await post({ op: "ticket", ...body });
    expect(res.status).toBe(200);
    return res.json<{ ticket: string; nextHost?: string; usedPending?: boolean; expiresAt: number; now: number }>();
  };
  const waiting = async () => {
    const upgrade = await room.fetch(new Request(url, { headers: { Upgrade: "websocket" } })) as unknown as Upgrade;
    return upgrade.simulated!;
  };
  const auth = async (ticket: string) => {
    const peer = await waiting();
    peer.receive({ type: "auth", ticket });
    return peer;
  };
  const connect = async (body: object) => auth((await ticket(body)).ticket);
  const restart = () => {
    vi.clearAllTimers();
    const fresh = new TemporaryLive(ctx, { observeLive } as never);
    return (body: object) => fresh.fetch(new Request(url, { method: "POST", body: JSON.stringify(body) }));
  };
  const admit = async (n: number) => {
    const response = await post({ op: "admit", ...who(n), verifier: entry?.verifier });
    const { guest } = await response.json<{ guest: string }>();
    return connect({ ...who(n), guest });
  };
  return { host, post, connect, ticket, auth, waiting, release, restart, admit, room, exclusive };
}

async function relaySockets(teamSize = 2, startDelay = 0, manualStart = false, teamCount = 2, ownerIndex = -1) {
  const { post, ticket, host, auth, connect, room, exclusive } = await setup(undefined, undefined, undefined,
    { mode: "relay", teamSize, signupMinutes: 60, ...(teamCount > 2 && { teamCount }) });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const director = { ...who(0), host: key.nextHost };
  while (Date.now() < base + startDelay) {
    await vi.advanceTimersByTimeAsync(Math.min(5000, base + startDelay - Date.now()));
    owner.ping();
  }
  const teams = exchangeTeams(teamCount);
  const players = await Promise.all(Array.from({ length: teamSize * teamCount }, (_, i) =>
    i === ownerIndex ? owner : connect(who(i + 1))));
  const peers = [...new Set([owner, ...players])];
  for (const [i, player] of players.entries()) {
    for (let j = 0; j < 3; j++) player.ping();
    player.receive({ type: "join", id, team: teams[i % teamCount], leg: Math.floor(i / teamCount) + 1, nickname: "選手" + i });
    player.receive({ type: "ready", id });
  }
  const lobby = owner.view.round;
  if (lobby?.kind !== "lobby") throw new Error("missing relay lobby");
  const revision = lobby.exchange!.revision;
  for (const [i, player] of players.entries()) {
    if (player !== owner) expect((await post({ ...who(i + 1), id, op: "confirm", revision })).ok).toBe(true);
  }
  expect((await post({ ...director, id, op: "confirm", revision })).ok).toBe(true);
  const startCommand = { ...director, id, op: "start", revision };
  if (!manualStart) expect((await post(startCommand)).ok).toBe(true);
  const until = async (elapsed: number) => {
    const target = base + startDelay + 10_000 + elapsed;
    while (Date.now() < target) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, target - Date.now()));
      for (const peer of peers) if (peer.readyState === FakeSocket.OPEN) peer.ping();
    }
  };
  const report = (i: number, correct = 1, misses = 0) => {
    const peer = players[i];
    const play = peer.out.find(m => m.type === "order")!;
    const pack = peer.out.find(m => m.type === "pack" && m.id === play.id);
    if (pack?.type !== "pack") throw new Error("missing playing pack");
    const wordLogs: WordPlayLog[] = [];
    for (const index of play.order) {
      if (!correct) break;
      const word = pack.words[index];
      const length = wordKeystrokeRanges(word)[0].min;
      const keys = Math.min(length, correct);
      wordLogs.push({ wordId: word.id, correctKeys: keys, missKeys: wordLogs.length ? 0 : misses,
        completedAtMs: 60000, completed: keys === length });
      correct -= keys;
    }
    return { ...(peer === owner ? director : who(i + 1)), op: "scores", id: play.id, wordLogs };
  };
  const request = (cmd: ReturnType<typeof report>) => new Request("https://temporary.internal/command", {
    method: "POST", body: JSON.stringify(cmd), headers: { [SCORE_PAGE]: scorePage(cmd) },
  });
  const send = (i: number, keys = 1, misses = 0) => room.fetch(request(report(i, keys, misses)));
  const sample = (i: number, keys = 1, second = 1) => players[i].receive({ type: "relay-progress", id: owner.view.round!.id,
    second, correctKeys: keys, missKeys: 0 });
  const history = async (n: number) => (await post({ ...(n ? who(n) : director), op: "history" }))
    .json<{ results: { id: string; rows: { score: number }[] }[] }>();
  return { room, id, owner, director, peers, players, until, request, send, report, sample, post, connect, history, exclusive, startCommand };
}

it.each([[0, "ready"], [3_526_500, "ready"], [3_526_501, "expired"], [0, "lost"]] as const)(
  "checks the relay start 500ms after receiving it at %ims (%s)", async (arrival, state) => {
    const { room, players, owner, startCommand, exclusive } = await relaySockets(2, arrival, true);
    const request = new Request("https://temporary.internal/command", { method: "POST" });
    let release!: () => void;
    vi.spyOn(request, "json").mockReturnValue(new Promise(resolve => { release = () => resolve(startCommand); }));
    exclusive.mockClear();
    const pending = room.fetch(request);
    expect(exclusive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(499);
    if (state === "lost") {
      players[0].closeDelay = 200;
      players[0].close(1006, "lost");
    }
    await vi.advanceTimersByTimeAsync(1);
    release();
    const response = await pending;
    if (state === "expired") {
      expect(response.status).toBe(410);
      expect(owner.out.at(-1)).toMatchObject({ type: "deleted", missedStart: true });
    } else if (state === "lost") {
      expect(response.status).toBe(409);
      expect(players[0].closeEvents).toBe(0);
      expect(owner.view.round?.kind).toBe("lobby");
    } else {
      expect(response.ok).toBe(true);
      const acceptedAt = base + arrival + 500;
      expect(await response.json()).toMatchObject({ now: acceptedAt,
        view: { round: { startsAt: acceptedAt + 10_000 }, relay: { firstStartsAt: acceptedAt + 10_000 } } });
      expect(players[0].view.round).toMatchObject({ kind: "game", canPlay: true, startsAt: acceptedAt + 10_000 });
    }
  });

it.each([2, 10])("rotates 20 relay players in %i teams, with one shared order per leg and one result per seat", async teamCount => {
  const teamSize = 20 / teamCount;
  const { owner, players, peers, until, send, sample, history, director, post } = await relaySockets(teamSize, 0, false, teamCount);
  const games = new Set<string>();
  for (let leg = 1; leg <= teamSize; leg++) {
    const t = (leg - 1) * 63_000;
    const first = teamCount * (leg - 1);
    const batters = players.slice(first, first + teamCount);
    const game = owner.view.round!;
    expect(game).toMatchObject({ kind: "game", count: teamCount, startsAt: base + 10_000 + t, endsAt: base + 70_000 + t, number: leg });
    expect(peers.filter(peer => peer.view.relay?.watch)).toHaveLength(21 - teamCount);
    for (const peer of players) {
      const playing = batters.includes(peer);
      expect(peer.view.round).toMatchObject({ canPlay: playing, participant: playing });
      expect(!peer.view.relay?.watch).toBe(playing);
      expect(peer.out.filter(m => m.type === "order" && m.id === game.id)).toHaveLength(playing ? 1 : 0);
    }
    const orders = batters.map(peer => peer.out.find(m => m.type === "order")!);
    for (const order of orders) expect(order).toEqual(orders[0]);
    games.add(game.id);
    await until(t + 1000);
    const before = peers.map(peer => peer.out.length);
    for (const i of batters.keys()) sample(first + i, i ? 0 : 1);
    for (const [i, peer] of peers.entries()) {
      const active = batters.includes(peer);
      expect(peer.out.length - before[i]).toBe(active ? 0 : 1);
      if (active) continue;
      const board = peer.view.relay!.watch!.board;
      expect(board).toMatchObject({ leg, phase: "live", second: 1 });
      if (teamCount === 2) expect(board.gap).toBe(10);
      else {
        expect(board.multi!.ranks).toMatchObject({ white: { rank: 1, gap: 0 }, black: { rank: 2, gap: 10 } });
        expect(board.focus!.team).toBe(peer.view.relay!.me?.team ?? "white");
        expect(board.focus!.pairs).toHaveLength(9);
      }
    }
    await until(t + 60_600);
    const receipts = await Promise.all([...batters.keys()].flatMap(i => [send(first + i), send(first + i)]));
    for (const receipt of receipts) expect(await receipt.json()).toEqual({ receipt: "accepted" });
    expect(owner.view.relay!.watch!.results).toHaveLength(leg - 1);
    await until(t + 62_000);
    const { board, results } = owner.view.relay!.watch!;
    expect(Object.values(board.values)).toEqual(Array(teamCount).fill(leg * 10));
    expect(results).toHaveLength(leg);
    expect(Object.values(results.at(-1)!.status)).toEqual(Array(teamCount).fill("accepted"));
    expect(results.at(-1)).not.toHaveProperty("values");
  }
  expect(owner.view.round).toBeNull();
  const final = owner.view.relay!.watch!.board;
  expect(final.phase).toBe("final");
  if (teamCount === 2) expect(final.outcome).toBe("draw");
  else expect(final.multi!.leaders).toEqual(exchangeTeams(teamCount));
  expect(games.size).toBe(teamSize);
  expect(owner.out.some(m => m.type === "pack" || m.type === "order")).toBe(false);
  expect((await history(0)).results).toHaveLength(teamSize);
  for (const [i, peer] of players.entries()) {
    const plays = peer.out.filter(m => m.type === "order");
    expect(plays).toHaveLength(1);
    const { results } = await history(i + 1);
    expect(results).toMatchObject([{ id: plays[0].id, rows: Array(teamCount).fill({ score: 10 }) }]);
    for (const m of peer.out) {
      if (m.type === "state" && m.view.round?.kind === "game" && m.view.round.participant && m.now < m.view.round.endsAt) {
        expect(m.view.relay?.watch).toBeUndefined();
      }
    }
  }
  expect((await post({ ...director, op: "close" })).ok).toBe(true);
  for (const peer of peers) expect(peer.out.at(-1)).toEqual({ type: "deleted" });
  expect((await post({ ...director, op: "history" })).status).toBe(410);
});

it("keeps a three-team relay running across a 63.5s retry and the exact 64s cutoff", async () => {
  const { owner, players, id, until, send, sample, post, history } = await relaySockets(2, 0, false, 3);
  const watch = () => owner.view.relay!.watch!;
  await until(59_000);
  sample(0, 11, 59);
  sample(1, 20, 59);
  sample(2, 5, 59);
  expect(watch().board).toMatchObject({ phase: "live", second: 59, values: { white: 110, blue: 200, red: 50 } });
  await until(60_000);
  expect(watch().board).toMatchObject({ phase: "collecting", values: { white: 110, blue: 200, red: 50 } });
  expect(watch().board.multi!.ranks).toBeUndefined();
  expect(watch().board.focus!.pairs).toEqual([]);
  expect(players.slice(0, 3).every(player => player.view.relay?.watch)).toBe(true);
  expect(players.slice(3).every(player => !player.view.relay?.watch)).toBe(true);
  expect((await send(0, 10)).ok).toBe(true);
  await until(63_000);
  for (const player of players.slice(3)) {
    expect(player.view.round).toMatchObject({ canPlay: true, startsAt: Date.now(), count: 3 });
    expect(player.view.round!.id).not.toBe(id);
  }
  await until(63_500);
  expect((await send(1, 20, 1)).ok).toBe(true);
  expect((await send(1, 10)).ok).toBe(true);
  await until(64_000);
  expect((await send(2, 20)).status).toBe(410);
  for (let i = 3; i < 6; ++i) sample(i);
  expect(watch().board).toMatchObject({ phase: "collecting", leg: 1, values: { white: 110, blue: 200, red: 50 } });
  await until(65_000);
  expect(watch().board).toMatchObject({ phase: "live", leg: 2, second: 1, values: { white: 110, blue: 191, red: 10 },
    multi: { leaders: ["blue"], ranks: { blue: { rank: 1 }, white: { rank: 2 }, red: { rank: 3 } } } });
  expect(watch().results).toMatchObject([{ leg: 1, status: { white: "accepted", blue: "accepted", red: "missing" } }]);
  expect((await history(1)).results).toMatchObject([{ id, rows: [{ score: 181 }, { score: 100 }] }]);
  for (let n = 4; n <= 6; ++n) {
    expect((await history(n)).results).toEqual([]);
    const status = await post({ op: "status", ...who(n) });
    expect((await status.json<{ view: LiveView }>()).view.relay!.watch).toBeUndefined();
  }
  await until(123_000);
  expect(watch().board.phase).toBe("finalizing");
  expect(watch().board.multi!.leaders).toBeUndefined();
  for (let i = 3; i < 6; ++i) expect((await send(i)).ok).toBe(true);
  await until(125_000);
  expect(watch().board).toMatchObject({ phase: "final", values: { white: 110, blue: 191, red: 10 } });
});

it.each([37_200, 37_999, 38_000, Infinity])("compares only authorised pairs while green lags until %ims", async recovery => {
  const { owner, players, id, director, until, connect, sample, post } = await relaySockets(2, 0, false, 4);
  const teams = ["white", "blue", "red", "green"] as const;
  const watch = (page = owner) => page.view.relay!.watch!;
  const field = () => watch().board.multi!;
  const focus = (page = owner) => watch(page).board.focus!;
  const pairsByOpponent = (page = owner) => [...focus(page).pairs].sort((a, b) => a.opponent.localeCompare(b.opponent));
  const send = (second: number) => {
    sample(0, 280 + second, second);
    sample(1, 283 + second, second);
    sample(2, 281 + second, second);
  };
  await until(30_100);
  send(30);
  sample(3, 300, 30);
  expect(field().leaders).toEqual(["blue"]);
  for (let second = 31; second <= 36; ++second) {
    if (second === 33) {
      await until(33_000);
      expect(watch().board.phase).toBe("stale");
      expect(field().ranks).toBeUndefined();
    }
    await until(1000 * second + 100);
    send(second);
  }
  expect(field().seconds).toEqual({ white: 36, blue: 36, red: 36, green: 30 });
  expect(focus(players[7]).pairs).toEqual([]);
  await until(36_200);
  sample(3, 302, 35);
  await until(37_100);
  send(37);
  expect(field().seconds).toEqual({ white: 36, blue: 36, red: 36, green: 35 });
  // With no misses, each score is ten times the keys at the pair's shared second.
  expect(focus(players[5]).team).toBe("blue");
  expect(pairsByOpponent(players[5])).toEqual([
    { opponent: "green", second: 35, base: 3180, other: 3020, gap: 160, leader: "blue" },
    { opponent: "red", second: 36, base: 3190, other: 3170, gap: 20, leader: "blue" },
    { opponent: "white", second: 36, base: 3190, other: 3160, gap: 30, leader: "blue" },
  ]);
  await until(Math.min(38_000, recovery));
  if (Number.isFinite(recovery)) sample(3, 304, 36);
  if (recovery < 38_000) {
    const scores = { white: 3160, blue: 3190, red: 3170, green: 3040 };
    expect(watch().board).toMatchObject({ phase: "live", second: 36, values: scores,
      multi: { leaders: ["blue"], seconds: { white: 36, blue: 36, red: 36, green: 36 } } });
    for (const [i, team] of teams.entries()) {
      const page = players[i + 4];
      expect(focus(page).team).toBe(team);
      const expected = teams.filter(opponent => opponent !== team).sort().map(opponent => {
        const base = scores[team], other = scores[opponent];
        return { opponent, second: 36, base, other, gap: Math.abs(base - other), leader: base > other ? team : opponent };
      });
      expect(pairsByOpponent(page)).toEqual(expected);
    }
    expect(focus().team).toBe("white");
    expect(pairsByOpponent()).toEqual(pairsByOpponent(players[4]));
    return;
  }
  expect(watch().board.phase).toBe("stale");
  expect(field().ranks).toBeUndefined();
  expect(field().seconds.blue).toBe(37);
  const pair = { opponent: "red", leader: "blue", second: 37, base: 3200, other: 3180, gap: 20 };
  expect(focus()).toMatchObject({ team: "white", output: "screen" });
  expect(focus(players[5]).pairs).toContainEqual(pair);
  expect(focus(players[6]).pairs).toContainEqual({ ...pair, opponent: "blue", base: 3180, other: 3200 });
  for (const [i, team] of teams.entries()) {
    const player = players[i + 4];
    expect(focus(player).team).toBe(team);
    expect(focus(player).target).toBeUndefined();
    expect(JSON.stringify(watch(player).notice ?? {})).not.toMatch(/leader|gap|pairs|focus/);
    if (i === 0 || i === 3) expect(focus(player).pairs).not.toContainEqual(pair);
  }
  const select = { type: "relay-focus", id, team: "blue" };
  const version = owner.view.version;
  owner.receive({ ...select, team: "black" });
  owner.receive({ ...select, id: crypto.randomUUID() });
  players[4].receive(select);
  expect(focus(players[4]).team).toBe("white");
  expect(focus().team).toBe("white");
  expect(owner.view.version).toBe(version);
  const counts = players.map(p => p.out.length);
  for (const team of ["blue", "red", "green", "blue"]) {
    owner.receive({ ...select, team });
    expect(players.map(p => p.out.length)).toEqual(counts);
    expect(focus().team).toBe(team);
  }
  expect(owner.view.version).toBeGreaterThan(version);
  expect(focus().pairs).toContainEqual(pair);
  const read = async (proof: object) => (await (await post({ op: "status", ...proof })).json<{ view: LiveView }>()).view;
  expect((await read(director)).relay!.watch!.board.focus).toEqual(focus());
  expect((await read(who(5))).relay!.watch!.board.focus).toEqual(focus(players[4]));
  const visitor = await connect(who(10));
  visitor.receive(select);
  expect(visitor.view.relay).toBeUndefined();
  const reconnected = await connect(director);
  expect(focus(reconnected)).toEqual(focus(players[5]));
});

it("publishes and expires a private comparison even if all public rows are unchanged", async () => {
  const { owner, players, sample, until } = await relaySockets(2, 0, false, 3);
  const board = (page = owner) => page.view.relay!.watch!.board;
  // Red stays silent. White's 7th second arrives after the 8th.
  await until(8100);
  sample(0, 8, 8);
  sample(1, 6, 7);
  const previous = board();
  expect(previous.phase).toBe("stale");
  expect(previous.focus!.pairs).toEqual([]);
  const version = owner.view.version;
  sample(0, 7, 7);
  expect(owner.view.version).toBeGreaterThan(version);
  expect(board().values).toEqual(previous.values);
  expect(board().multi).toEqual(previous.multi);
  expect(board().focus!.pairs).toEqual([{ opponent: "blue", second: 7, base: 70, other: 60, gap: 10, leader: "white" }]);
  expect(board(players[5]).focus!.pairs).toEqual([]);
  await until(10_000);
  expect(board().values).toEqual(previous.values);
  expect(board().multi).toEqual(previous.multi);
  expect(board().focus!.pairs).toEqual([]);
  await until(10_001);
  sample(1, 7, 8);
  expect(board().focus!.pairs).toEqual([]);
  sample(1, 8, 9);
  sample(0, 9, 9);
  expect(board().focus!.pairs).toMatchObject([{ second: 9, gap: 10 }]);
});

it("does not roll back rows or announce a pause when a third team completes second 31 at 33.000s", async () => {
  const { owner, sample, until } = await relaySockets(2, 0, false, 3);
  await until(30_000);
  for (const i of [0, 1, 2]) sample(i, 30, 30);
  for (const second of [31, 32]) {
    await until(second * 1000);
    sample(0, second, second);
    sample(1, second, second);
  }
  const from = owner.out.length;
  await until(33_000);
  sample(2, 31, 31);
  const { board } = owner.view.relay!.watch!;
  expect(board).toMatchObject({ phase: "live", second: 31, multi: { leaders: ["white", "blue", "red"] } });
  expect(board.focus!.pairs.map(pair => pair.second)).toEqual([31, 31]);
  for (const frame of owner.out.slice(from)) if (frame.type === "state") {
    const { board: row, notice } = frame.view.relay!.watch!;
    expect(Math.max(...Object.values(row.multi!.seconds))).toBeLessThanOrEqual(31);
    expect(notice).toBeUndefined();
  }
});

it("keeps a playing director on their team and hides every comparison on all tabs during a withdrawal", async () => {
  const { owner, players, peers, id, until, director, post, history, connect, sample, send } = await relaySockets(2, 0, false, 3, 5);
  const secondTab = await connect({ ...who(0), tab: who(50).tab });
  peers.push(secondTab);
  const select = { type: "relay-focus", id, team: "blue" };
  await until(1000);
  for (const i of [0, 1, 2]) sample(i, 2 + i);
  for (const page of [owner, secondTab]) {
    page.receive(select);
    expect(page.view.relay?.watch?.board.focus?.team).toBe("red");
  }
  await until(60_000);
  for (const i of [0, 1, 2]) expect((await send(i)).ok).toBe(true);
  const seatVersion = owner.view.relay!.me!.seatVersion;
  const leave = { op: "leave", ...director, id: owner.view.round!.id, seatVersion };
  expect((await post(leave)).ok).toBe(true);
  await until(64_000);
  sample(3);
  sample(4);
  expect(players[0].view.relay!.watch!.board.multi!.excluded).toEqual({ red: "withdrawn" });
  for (const page of [owner, secondTab]) {
    page.receive(select);
    expect(page.view.relay?.watch).toBeUndefined();
    expect(page.view.temporary?.hasHistory).toBe(false);
  }
  expect((await history(0)).results).toEqual([]);
  expect((await (await post({ ...director, op: "status" })).json<{ view: LiveView }>()).view.relay?.watch).toBeUndefined();
  await until(123_000);
  expect(owner.view.relay?.watch?.board.focus?.team).toBe("red");
  expect((await history(0)).results).toHaveLength(1);
});

it("keeps a valid rounded zero in third behind two winners and omits a team without a record", async () => {
  const { owner, players, until, sample, send } = await relaySockets(2, 0, false, 4);
  await until(1000);
  for (const i of [0, 1, 2, 3]) sample(i, 0);
  expect(owner.view.relay!.watch!.board.multi!.ranks!.green).toEqual({ rank: 1, gap: 0 });
  await until(60_000);
  for (const i of [0, 1]) expect((await send(i, 10)).ok).toBe(true);
  expect(await (await send(2, 1, 4)).json()).toEqual({ receipt: "accepted" });
  expect(await (await send(3, 0)).json()).toEqual({ receipt: "empty" });
  await until(123_000);
  for (const i of [4, 5, 6, 7]) expect((await send(i, 0)).ok).toBe(true);
  await until(125_000);
  const { board } = owner.view.relay!.watch!;
  expect(board.multi!.leaders).toEqual(["white", "blue"]);
  expect(board.multi!.ranks).toEqual({
    white: { rank: 1, gap: 0 }, blue: { rank: 1, gap: 0 }, red: { rank: 3, gap: 100 },
  });
  expect(board.noRecord).toEqual(["green"]);
  expect(board.focus!.pairs.some(pair => pair.opponent === "green")).toBe(false);
  expect(players[3].view.relay!.watch!.board.focus!.pairs).toEqual([]);
});

it.each([[2, 3_527_000], [3, 3_464_000]])("keeps all pages and credentials alive through a last-instant %i-leg start",
  async (size, delay) => {
    const { owner, players, until, peers, post } = await relaySockets(size, delay);
    const anchor = (size - 1) * 63_000;
    const close = base + TEMP_LIFETIME;
    await until(anchor);
    expect(Date.now()).toBe(base + TEMP_START_WINDOW);
    expect(owner.view.round).toMatchObject({ number: size, startsAt: Date.now(), endsAt: Date.now() + 60_000 });
    expect(players.at(-1)!.view.round).toMatchObject({ canPlay: true });
    for (const peer of peers) {
      expect(peer.readyState).toBe(FakeSocket.OPEN);
      expect(peer.view.temporary).toMatchObject({ expiresAt: close, closesAt: close });
    }
    await until(anchor + 64_999);
    expect(owner.view.relay!.watch!.board.phase).toBe("finalizing");
    const ticket = await post({ op: "ticket", ...who(1) });
    expect(await ticket.json()).toMatchObject({ expiresAt: close });
    await until(anchor + 65_000);
    expect(owner.view.relay!.watch!.board).toMatchObject({ phase: "final", outcome: "void" });
    await until(anchor + 119_999);
    for (const peer of peers) expect(peer.readyState).toBe(FakeSocket.OPEN);
    await until(anchor + 120_000);
    for (const peer of peers) expect(peer.out.at(-1)).toEqual({ type: "deleted" });
  });

it("rechecks a delayed status request against the actual handoff before returning a scoreboard", async () => {
  const { room, until } = await relaySockets();
  await until(59_999);
  const req = new Request("https://temporary.internal/command", { method: "POST" });
  vi.spyOn(req, "json").mockImplementation(async () => {
    vi.setSystemTime(base + 70_000);
    return { op: "status", ...who(3) };
  });
  const { view } = await (await room.fetch(req)).json<{ view: LiveView }>();
  expect(view.round).toMatchObject({ number: 2, canPlay: true });
  expect(view.relay!.watch).toBeUndefined();
});

it.each(["status", "history", "ticket"])("runs the countdown and opens leg two while reading a slow %s body", async op => {
  const { room, players, until, exclusive } = await relaySockets();
  await until(59_999);
  const req = new Request("https://temporary.internal/command", { method: "POST" });
  const body = { op, ...who(3) };
  let done!: (value: typeof body) => void;
  vi.spyOn(req, "json").mockReturnValue(new Promise<typeof body>(resolve => { done = resolve; }));
  exclusive.mockClear();
  const pending = room.fetch(req);
  expect(exclusive).not.toHaveBeenCalled();
  await until(60_000);
  const batter = players[2];
  expect(batter.view.round).toMatchObject({ number: 2, startsAt: base + 73_000, canPlay: true });
  expect(batter.view.relay!.watch).toBeUndefined();
  expect(batter.out.filter(m => m.type === "order" && m.id === batter.view.round!.id)).toHaveLength(1);
  await until(63_100);
  done(body);
  const response = await pending;
  if (op === "history") expect(await response.json()).toEqual({ results: [] });
  else if (op === "ticket") expect(await response.json()).toMatchObject({ now: base + 73_100, ticket: expect.any(String) });
  else {
    const { now, view } = await response.json<{ now: number; view: LiveView }>();
    expect(now).toBe(base + 73_100);
    expect(view.round).toMatchObject({ number: 2, canPlay: true });
    expect(view.relay!.watch).toBeUndefined();
  }
});

it("does not accept unreserved scores or replay withdrawals on the deferred relay command path", async () => {
  const { room, players, id } = await relaySockets();
  for (const op of ["scores", "leave"]) {
    const req = new Request("https://temporary.internal/command", {
      method: "POST", body: JSON.stringify({ op, ...who(1), id, wordLogs: [], seatVersion: players[0].view.relay!.me!.seatVersion }),
    });
    expect((await room.fetch(req)).status).toBe(400);
  }
  expect(players[0].view.round).toMatchObject({ canPlay: true });
});

it.each(["packet", "timer"])("does not announce a spurious pause or resumption at exactly 3s of lag (%s first)", async first => {
  const { id, players, owner, until } = await relaySockets();
  const send = (i: number, second: number, keys: number) => players[i].receive({
    type: "relay-progress", id, second, correctKeys: keys, missKeys: 0,
  });
  await until(30_000);
  send(0, 30, 10);
  send(1, 30, 9);
  await until(31_000);
  send(1, 31, 10);
  await until(32_999);
  expect(owner.view.relay!.watch!.board).toMatchObject({ phase: "live", second: 30, gap: 10, leader: "blue" });
  const from = owner.out.length;
  const batting = players[0].out.length;
  if (first === "timer") {
    await until(33_000);
    expect(owner.view.relay!.watch!.board.phase).toBe("stale");
  } else vi.setSystemTime(base + 43_000);
  send(0, 31, 11);
  expect(owner.view.relay!.watch!.board).toMatchObject({ phase: "live", second: 31, gap: 10, leader: "blue" });
  const states = owner.out.slice(from).filter(m => m.type === "state");
  expect(states.map(m => m.view.relay!.watch!.notice?.kind).filter(Boolean)).toEqual([]);
  expect(players[0].out.slice(batting).some(m => m.type === "state")).toBe(false);
  await until(34_000);
  expect(owner.view.relay!.watch!.board.phase).toBe("stale");
  await until(34_001);
  expect(owner.view.relay!.watch!.notice).toMatchObject({ kind: "pause", at: base + 44_000 });
  send(0, 33, 12);
  send(1, 33, 11);
  expect(owner.view.relay!.watch!.notice).toMatchObject({ kind: "resume", second: 33, gap: 10 });
});

it("announces a genuine lead change when the completing sample ties the comparison deadline", async () => {
  const { id, players, owner, until, sample } = await relaySockets();
  await until(1000);
  sample(0, 3);
  sample(1, 2);
  expect(owner.view.relay!.watch!.notice).toMatchObject({ kind: "lead", leader: "blue" });
  await until(2000);
  players[1].receive({ type: "relay-progress", id, second: 2, correctKeys: 5, missKeys: 0 });
  await until(4000);
  players[0].receive({ type: "relay-progress", id, second: 2, correctKeys: 4, missKeys: 0 });
  expect(owner.view.relay!.watch!.notice).toMatchObject({ kind: "lead", second: 2, leader: "white", gap: 10 });
});

it.each([2, 5])("never reissues a cancelled confirmation on same-tick recovery (white %i keys)", async keys => {
  const { owner, players, until, send, sample } = await relaySockets();
  const watch = () => owner.view.relay!.watch!;
  await until(60_600);
  expect((await send(0)).ok).toBe(true);
  await until(64_000);
  sample(2, 2);
  sample(3, 1);
  await until(65_000);
  expect(watch().notice).toMatchObject({ kind: "confirmed", leg: 1, expiresAt: base + 78_000 });
  const progress = { type: "relay-progress", id: owner.view.round!.id, second: 2, missKeys: 0 } as const;
  players[2].receive({ ...progress, correctKeys: 3 });
  await until(67_000);
  expect(watch().board.phase).toBe("stale");
  expect(watch().notice).toBeUndefined();
  players[3].receive({ ...progress, correctKeys: keys });
  expect(watch().board).toMatchObject({ phase: "live", leg: 2, second: 2 });
  if (keys === 2) expect(watch().notice).toBeUndefined();
  else expect(watch().notice).toMatchObject({ kind: "lead", leader: "white", gap: 10 });
  await until(67_001);
  expect(watch().notice?.kind).not.toBe("confirmed");
});

it("applies a last-millisecond withdrawal immediately even if the response is unread through the handoff", async () => {
  const { room, id, players, owner, until, exclusive, send } = await relaySockets();
  await until(59_999);
  exclusive.mockClear();
  const leave = { op: "leave", id, ...who(1), seatVersion: players[0].view.relay!.me!.seatVersion } as const;
  const response = room.withdraw(leave);
  expect(owner.view.relay!.watch!.board.noRecord).toEqual(["blue"]);
  players[0].receive({ ...leave, type: "leave", missed: true });
  const from = players[2].out.length;
  await until(60_000);
  expect(exclusive).not.toHaveBeenCalled();
  expect(players[2].view.round).toMatchObject({ number: 2, canPlay: true });
  expect(players[2].out.slice(from).some(m => m.type === "order")).toBe(true);
  expect(players[2].out.slice(from).some(m => m.type === "state" && m.view.relay?.watch)).toBe(false);
  expect(owner.view.relay!.watch!.board.noRecord).toEqual(["blue"]);
  expect(await (await send(0)).json()).toEqual({ receipt: "withdrawn" });
  expect((await send(1)).ok).toBe(true);
  await until(63_100);
  expect(await response.json()).toMatchObject({ now: base + 69_999, view: { round: { receipt: "withdrawn" } } });
  expect(owner.view.relay!.watch!.results[0].status).toEqual({ blue: "withdrawn", white: "accepted" });
});

it.each([
  ["blue first", 62_000], ["blue last", 62_100], ["blue missing", 65_000], ["invalid first", 65_500],
] as const)("only waits for a slow retry if it could change the result (%s)", async (mode, reveal) => {
  const { room, owner, until, request, report, send } = await relaySockets();
  const white = report(1);
  const delay = (body: typeof white) => {
    const req = request(body);
    let resume!: () => void;
    vi.spyOn(req, "json").mockReturnValue(new Promise(resolve => { resume = () => resolve(body); }));
    return { response: room.fetch(req), resume };
  };
  await until(60_500);
  if (mode === "blue first" || mode === "invalid first") await send(0);
  await until(60_600);
  const invalid = mode === "invalid first";
  const first = delay(invalid ? { ...white, wordLogs: [{ ...white.wordLogs[0], wordId: "wrong" }] } : white);
  await until(61_000);
  const retry = delay(invalid ? white : { ...white, wordLogs: [] });
  await until(61_100);
  const other = mode === "blue last" ? send(0) : undefined;
  await until(61_500);
  first.resume();
  expect((await first.response).status).toBe(invalid ? 400 : 200);
  await until(reveal - 1);
  expect(owner.view.relay!.watch!.results).toEqual([]);
  await until(reveal);
  if (!invalid) expect(owner.view.relay!.watch!.results).toHaveLength(1);
  if (other) expect((await other).ok).toBe(true);
  await until(65_500);
  retry.resume();
  expect(await (await retry.response).json()).toEqual({ receipt: "accepted" });
  expect(owner.view.relay!.watch!.results).toMatchObject([{ revealedAt: base + 10_000 + reveal,
    status: { blue: mode === "blue missing" ? "missing" : "accepted", white: "accepted" } }]);
});

it("keeps the second leg running during a 60.6s to 65.2s submission check, preserving retry order", async () => {
  const { room, owner, players, until, report, request, send, sample, history } = await relaySockets();
  await until(60_600);
  expect((await send(0)).ok).toBe(true);
  const command = report(1);
  const late = request(command);
  let resolve!: (v: typeof command) => void;
  vi.spyOn(late, "json").mockReturnValue(new Promise<typeof command>(done => { resolve = done; }));
  const delayed = room.fetch(late);
  await until(62_000);
  const retry = room.fetch(request({ ...command, wordLogs: [] }));
  expect(owner.view.relay!.watch!.results).toEqual([]);
  await until(63_000);
  expect(players[2].view.round).toMatchObject({ canPlay: true, startsAt: base + 73_000 });
  expect(players[2].view.relay!.watch).toBeUndefined();
  await until(64_000);
  // This request is too late for a new result. It can still retrieve the
  // receipt of an in-window submission from this very same page.
  const receiptCheck = room.fetch(request({ ...command, wordLogs: [] }));
  sample(2, 2);
  sample(3, 1);
  await until(65_200);
  expect(owner.view.relay!.watch!.board).toMatchObject({ phase: "collecting", leg: 1 });
  expect((await history(0)).results).toEqual([]);
  resolve(command);
  for (const response of await Promise.all([delayed, retry, receiptCheck])) {
    expect(await response.json()).toEqual({ receipt: "accepted" });
  }
  expect(owner.view.relay!.watch!.board).toMatchObject({ phase: "live", leg: 2, second: 1, values: { blue: 30, white: 20 } });
  expect(owner.view.relay!.watch!.results).toMatchObject([{ leg: 1, revealedAt: base + 75_200 }]);
  expect((await history(0)).results).toHaveLength(1);
  expect((await history(3)).results).toHaveLength(0);
});

it("dates both tables at actual publication when the first leg finishes review after the second", async () => {
  const { room, owner, players, until, report, request, send, history } = await relaySockets();
  await until(60_600);
  await send(0);
  const body = report(1);
  const req = request(body);
  let release!: () => void;
  vi.spyOn(req, "json").mockReturnValue(new Promise(resolve => { release = () => resolve(body); }));
  const delayed = room.fetch(req);
  await until(63_000);
  expect(players[2].view.round).toMatchObject({ canPlay: true, number: 2 });
  expect(players[2].view.relay!.watch).toBeUndefined();
  await until(123_500);
  await Promise.all([send(2), send(3)]);
  for (const elapsed of [125_000, 129_999]) {
    await until(elapsed);
    expect(owner.view.relay!.watch).toMatchObject({ board: { phase: "finalizing" }, results: [] });
    for (const n of [0, 1, 3]) expect((await history(n)).results).toEqual([]);
  }
  await until(130_000);
  release();
  expect((await delayed).ok).toBe(true);
  const revealedAt = base + 140_000;
  const final = owner.view.relay!.watch!;
  expect(final).toMatchObject({
    results: [{ leg: 1, revealedAt }, { leg: 2, revealedAt }],
    board: { phase: "final", values: { blue: 20, white: 20 } }, notice: { kind: "result", at: revealedAt },
  });
  expect((await history(0)).results).toMatchObject([{ number: 2, revealedAt }, { number: 1, revealedAt }]);
  expect((await history(3)).results).toMatchObject([{ number: 2, revealedAt }]);
  await send(1);
  expect(owner.view.relay!.watch).toEqual(final);
});

it("resends the waiting pack when the next runner moves to a second tab and back", async () => {
  const { players, until, peers, connect, id } = await relaySockets();
  const original = players[2];
  const other = await connect({ ...who(3), tab: who(31).tab });
  peers.push(other);
  for (let i = 0; i < 3; i++) other.ping();
  for (const page of [other, original]) {
    const offset = page.out.length;
    const former = page.view.relay!.me!.seatVersion;
    page.receive({ type: "transfer", id, seatVersion: former });
    const { seatVersion, ready } = page.view.relay!.me!;
    expect(seatVersion).not.toBe(former);
    expect(ready).toBe(false);
    expect(page.out.slice(offset).filter(m => m.type === "pack" && m.id === id)).toHaveLength(1);
    page.receive({ type: "ready", id, seatVersion });
    expect(page.view.relay!.me!.ready).toBe(true);
  }
  await until(60_000);
  expect(original.view.round).toMatchObject({ canPlay: true, participant: true });
  expect(other.view.round).toMatchObject({ canPlay: false, participant: true });
  expect(original.out.filter(m => m.type === "order")).toHaveLength(1);
  expect(other.out.some(m => m.type === "order")).toBe(false);
  for (const page of [original, other]) expect(page.view.relay?.watch).toBeUndefined();
});

it("locks the connected page at the handoff and withholds orders and scores on every other page", async () => {
  const { owner, players, until, peers, connect, id, post, history } = await relaySockets();
  const visitor = await connect(who(50));
  const third = { ...who(3), tab: who(31).tab };
  const replacement = await connect(third);
  const stale = players[2], closed = players[3];
  peers.push(visitor, replacement);
  await until(59_998);
  for (let i = 0; i < 3; i++) replacement.ping();
  const old = stale.view.relay!.me!.seatVersion;
  replacement.receive({ type: "transfer", id, seatVersion: old });
  const seatVersion = replacement.view.relay!.me!.seatVersion;
  expect(seatVersion).not.toBe(old);
  expect(replacement.out.some(m => m.type === "pack" && m.id === id)).toBe(true);
  replacement.receive({ type: "ready", id, seatVersion });
  stale.receive({ type: "away", id, seatVersion: old });
  expect(replacement.view.relay!.me!.ready).toBe(true);
  await until(59_999);
  closed.closeDelay = 200;
  closed.close(1006, "lost");
  await until(60_000);
  expect(closed.closeEvents).toBe(0);
  const leg = owner.view.round!.id;
  expect(replacement.view.round).toMatchObject({ id: leg, canPlay: true, participant: true });
  expect(stale.view.round).toMatchObject({ id: leg, canPlay: false, participant: true });
  for (const peer of [stale, replacement]) expect(peer.view.relay?.watch).toBeUndefined();
  const returning = await connect(who(4));
  peers.push(returning);
  expect(returning.view.relay!.me!.absent).toBe(true);
  returning.receive({ type: "ready", id, seatVersion: returning.view.relay!.me!.seatVersion });
  expect(returning.view.relay!.watch).toBeDefined();
  expect(returning.view.round).toMatchObject({ canPlay: false, participant: false });
  const failed = { op: "leave", id: leg, seatVersion, missed: true };
  expect((await post({ ...who(3), ...failed })).ok).toBe(false);
  expect((await post({ ...third, ...failed })).ok).toBe(true);
  await until(65_000);
  expect(stale.view.relay!.watch).toBeUndefined();
  expect(replacement.view.relay!.watch).toBeUndefined();
  const status = await post({ ...who(3), op: "status" });
  expect((await status.json<{ view: LiveView }>()).view.relay!.watch).toBeUndefined();
  await until(125_000);
  expect(owner.view.relay!.watch!.results[1].status).toEqual({ blue: "failed", white: "absent" });
  expect((await history(4)).results).toEqual([]);
  expect((await history(50)).results).toEqual([]);
  for (const peer of [visitor, stale, closed, returning]) expect(peer.out.some(m => m.type === "order")).toBe(false);
  expect(JSON.stringify(visitor.out)).not.toMatch(/"relay":|選手|correctKeys|leader|"pack"/);
  expect(visitor.view.result).toBeUndefined();
});

it("accepts a missed start only from the selected relay page after typing opens", async () => {
  const { id, owner, players, until, connect, post } = await relaySockets();
  await until(1000);
  const selected = players[0];
  const other = { ...who(1), tab: who(90).tab };
  const reloaded = await connect(other);
  expect(selected.view.round).toMatchObject({ id, participant: true, canPlay: true });
  expect(reloaded.view.round).toMatchObject({ id, participant: true, canPlay: false });
  const report = { op: "leave", id, seatVersion: selected.view.relay!.me!.seatVersion, missed: true };
  expect((await post({ ...other, ...report })).status).toBe(409);
  expect(selected.view.round).toMatchObject({ canPlay: true });
  const accepted = await post({ ...who(1), ...report });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ view: { round: { canPlay: false, receipt: "withdrawn" } } });
  await until(65_000);
  expect(owner.view.relay!.watch!.results[0].status).toEqual({ blue: "failed", white: "missing" });
});

it("treats a missed-start report after a sample as a withdrawal and refuses the reloaded page", async () => {
  const { id, owner, players, sample, until, connect, post } = await relaySockets();
  await until(1000);
  sample(0); // Blue began typing, even though white has not sent a common point.
  const replacement = { ...who(1), tab: who(90).tab };
  const reloaded = await connect(replacement);
  expect(reloaded.view.round).toMatchObject({ participant: true, canPlay: false });
  expect(reloaded.view.relay!.watch).toBeUndefined();
  expect(reloaded.out.some(m => m.type === "order")).toBe(false);
  const report = { id, seatVersion: players[0].view.relay!.me!.seatVersion, missed: true };
  reloaded.receive({ type: "leave", ...report });
  expect(reloaded.out.some(m => m.type === "error" && m.op === "leave")).toBe(true);
  expect((await post({ op: "leave", ...replacement, ...report })).status).toBe(409);
  expect(players[0].view.round).toMatchObject({ canPlay: true });
  players[0].receive({ type: "leave", ...report });
  expect(owner.view.relay!.watch!.board.noRecord).toEqual(["blue"]);
  expect((await post({ op: "leave", ...who(2), id, seatVersion: players[1].view.relay!.me!.seatVersion, missed: true })).ok).toBe(true);
  for (const player of players.slice(0, 2)) expect(player.view.relay!.watch).toBeUndefined();
  await until(62_000);
  expect(owner.view.relay!.watch!.results[0].status).toEqual({ blue: "withdrawn", white: "failed" });
});

it("keeps three games private, times full rests, then publishes awards to all and only score readers", async () => {
  const events: LiveMeasure[] = [];
  const { room, post, ticket, host, auth, connect, exclusive } = await setup(undefined,
    async (_, batch) => { events.push(...batch); }, undefined, { mode: "series", teamSize: 2, signupMinutes: 60 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const director = { ...who(0), host: key.nextHost };
  const visitor = await connect(who(7));
  const players = await Promise.all([1, 2, 3, 4].map(async i => ({
    peer: await connect(who(i)), proof: who(i), name: "選手" + i, team: i <= 2 ? "blue" : "white",
  })));
  const everyone = [owner, visitor, ...players.map(p => p.peer)];
  const until = async (at: number) => {
    while (Date.now() < at) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, at - Date.now()));
      everyone.forEach(peer => peer.ping());
    }
  };
  const status = async (proof: object) => (await (await post({ ...proof, op: "status" })).json<{ view: LiveView }>()).view;
  const first = owner.view.round!.id;
  let firstPost: object | undefined;
  for (let n = 1; n <= 3; n++) {
    const id = owner.view.round!.id;
    for (const { peer, name, team } of players) {
      if (n === 1) {
        for (let i = 0; i < 3; i++) peer.ping();
        peer.receive({ type: "join", id, team, nickname: name });
      } else peer.receive({ type: "join", id });
      peer.receive({ type: "ready", id });
    }
    const lobby = owner.view.round;
    if (lobby?.kind !== "lobby" || !lobby.exchange) throw new Error("missing series lobby");
    const { revision } = lobby.exchange;
    const start = () => post({ ...director, op: "start", id, revision });
    expect(lobby).toMatchObject({ number: n, readyCount: 4, canStart: false });
    if (n === 1) {
      for (const proof of [director, ...players.map(p => p.proof)]) {
        expect((await post({ ...proof, op: "confirm", id, revision })).ok).toBe(true);
      }
    } else {
      expect(id).not.toBe(first);
      expect((await post({ ...director, op: "start", id: first, revision })).ok).toBe(false);
      expect((await post({ ...director, op: "practice", id, revision })).ok).toBe(false);
      expect((await post({ ...director, op: "remove", id, seatVersion: lobby.roster![0].seatVersion })).ok).toBe(false);
      visitor.receive({ type: "join", id, team: "blue", nickname: "部外者" });
      expect(visitor.view.round).toBeNull();
      const untilSignal = owner.view.result!.revealedAt + 300_000;
      expect(owner.view.series?.resumeAt).toBe(untilSignal);
      await until(untilSignal - 1);
      expect((await start()).ok).toBe(false);
      await until(untilSignal);
      expect(owner.view.round).toMatchObject({ canStart: true, kind: "lobby" });
      expect(players[0].peer.view.round).toMatchObject({ canStart: false });
      expect((await post({ ...players[0].proof, op: "start", id, revision })).status).toBe(403);
    }
    expect((await start()).ok).toBe(true);
    const game = owner.view.round;
    if (game?.kind !== "game") throw new Error("expected a series game");
    expect(game).toMatchObject({ number: n, count: 4, endsAt: Date.now() + 64000 });
    expect(owner.view.result).toBeUndefined();
    await until(game.endsAt);
    for (const [index, { peer, proof }] of players.entries()) {
      const order = peer.out.find(m => m.type === "order" && m.id === id);
      const pack = peer.out.find(m => m.type === "pack" && m.id === id);
      if (order?.type !== "order" || pack?.type !== "pack") throw new Error("missing prompt");
      // The last player has no valid score in game two, but still played it.
      const correctKeys = n === 2 && index === 3 ? 0 : 1;
      const wordLogs = correctKeys ? [{ wordId: pack.words[order.order[0]].id,
        correctKeys, missKeys: 4, completed: false, completedAtMs: 60000 }] : [];
      const command = { ...proof, op: "scores", id, wordLogs };
      if (!firstPost) firstPost = command;
      if (n === 1 && index === 3) {
        await until(game.endsAt + 3999);
        // The DO must serialize the body read with timers and the other clients.
        exclusive.mockClear();
        expect((await delayedBody(room, command, 1251)).ok).toBe(true);
        expect(exclusive).toHaveBeenCalledOnce();
      } else {
        expect((await post(command)).ok).toBe(true);
      }
    }
    if (n === 1) {
      const current = await status(director);
      expect(current.result?.revealedAt).toBe(game.endsAt + 5250);
    } else await until(game.endsAt + 2000);
    expect(owner.view.series!.rounds).toHaveLength(n);
    expect(owner.view.result!.number).toBe(n);
    expect(owner.view.result!.exchange?.outcome).toBe("draw");
    if (n < 3) expect(owner.view.series).not.toHaveProperty("awards");
    expect((await status(who(7))).series).toBeUndefined();
  }
  expect(visitor.out.filter(m => m.type === "pack" || m.type === "order" || m.type === "total" ||
      m.type === "state" && (m.view.result || m.view.series || m.view.round?.kind === "lobby" && m.view.round.roster))).toEqual([]);
  for (const proof of [director, ...players.map(p => p.proof)]) {
    const view = await status(proof);
    expect(view.series?.outcome).toBe("draw");
    expect(view.series?.awards?.mvps.map(p => p.name).sort()).toEqual(["選手1", "選手2", "選手3"]);
    expect(view.series?.awards?.comebacks).toEqual([]);
    const history = await (await post({ ...proof, op: "history" })).json<{ results: { number: number }[] }>();
    expect(history.results.map(r => r.number)).toEqual([3, 2, 1]);
    expect(JSON.stringify(history)).not.toMatch(/awards|memberId|seatVersion/);
  }
  expect(await (await post({ ...who(7), op: "history" })).json()).toEqual({ results: [] });
  const starts = events.filter(event => event.type === "start");
  expect(starts).toHaveLength(3);
  expect(starts[0]).toMatchObject({ first: true, readyWait: 0 });
  for (const event of starts.slice(1)) expect(event).not.toHaveProperty("readyWait");
  expect(await (await post(firstPost!)).json()).toEqual({ receipt: "accepted" });
  expect((await post({ ...firstPost, tab: who(60).tab })).ok).toBe(false);
  expect((await post({ ...director, op: "close" })).ok).toBe(true);
  for (const peer of everyone) expect(peer.out.at(-1)).toEqual({ type: "deleted" });
});


it("rejects invalid or overlapping cup settings inside the room before confirming the lease", async () => {
  const { restart, release } = await setup();
  const post = restart();
  const cup = { size: 4, signupMinutes: 5, replySeconds: 60 };
  for (const options of [{ cup: { ...cup, size: 6 } }, { cup: { ...cup, replySeconds: 0 } },
    { cup, exchange: { mode: "total", teamSize: 2, signupMinutes: 5 } }]) {
    const response = await post({ op: "create", guest: who(0).guest, packId: TEMP_PACKS[0].id, lease: "invalid",
      expiresAt: base + TEMP_LIFETIME, ...options });
    expect(response.status).toBe(503);
  }
  expect(release).not.toHaveBeenCalled();
});

async function cupSockets(size: CupSize, delay?: "publication" | "score") {
  const { room, post, ticket, host, auth, connect } = await setup(undefined, undefined, undefined, undefined,
    { size, signupMinutes: 5, replySeconds: 30 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const director = { ...who(0), host: key.nextHost };
  const visitor = await connect(who(20));
  const players = await Promise.all(Array.from({ length: size }, async (_, i) => ({
    name: "選手" + i, proof: who(i + 1), socket: await connect(who(i + 1)),
  })));
  const until = async (at: number) => {
    while (Date.now() < at) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, at - Date.now()));
      for (const peer of [owner, visitor, ...players.map(p => p.socket)]) if (peer.readyState === FakeSocket.OPEN) peer.ping();
    }
  };
  const lobby = () => {
    const round = owner.view.round;
    if (round?.kind !== "lobby" || !round.cup) throw new Error("missing cup lobby");
    return { id: round.id, revision: round.cup.revision };
  };
  const start = () => post({ ...director, op: "start", ...lobby() });
  const join = ({ socket }: typeof players[number]) => {
    const { id } = lobby();
    socket.receive({ type: "join", id });
    socket.receive({ type: "ready", id });
  };
  const { id } = lobby();
  for (const player of players) {
    for (let i = 0; i < 3; i++) player.socket.ping();
    player.socket.receive({ type: "join", id, nickname: player.name });
    player.socket.receive({ type: "ready", id });
  }
  const first = lobby();
  const confirm = { op: "confirm", ...first };
  expect((await post({ ...who(20), ...confirm })).ok).toBe(false);
  expect((await post({ ...players[0].proof, ...confirm, revision: first.revision - 1 })).ok).toBe(false);
  for (const player of players) expect((await post({ ...player.proof, ...confirm })).ok).toBe(true);
  expect((await start()).ok).toBe(false);
  expect(owner.view.round?.cup).not.toHaveProperty("slots");
  expect((await post({ ...director, ...confirm })).ok).toBe(true);
  const draw = owner.view.round;
  if (draw?.kind !== "lobby" || !draw.cup?.slots) throw new Error("missing cup draw");
  expect([...draw.cup.slots].sort()).toEqual(players.map(p => p.name).sort());
  expect(visitor.view.round?.cup).not.toHaveProperty("slots");
  expect((await start()).ok).toBe(true);
  expect(owner.view.cup?.current?.slots).toEqual(draw.cup.slots);
  const entrants = () => owner.view.cup!.current!.slots.map(name => {
    const player = players.find(p => p.name === name);
    if (!player) throw new Error("expected a full draw");
    return player;
  });
  const status = async (proof: object) => (await (await post({ ...proof, op: "status" })).json<{ view: LiveView }>()).view;
  const history = async (proof: object) => (await (await post({ ...proof, op: "history" }))
    .json<{ results: { id: string }[] }>()).results.map(r => r.id);
  // One correct key and four misses give a valid (rounded) zero and force an actual draw.
  const submitTies = async (playing: typeof players) => {
    const round = owner.view.round;
    if (round?.kind !== "game") throw new Error("missing cup game");
    await until(round.startsAt + 1500);
    for (const { socket } of playing) socket.receive({ type: "progress", id: round.id, seq: 1, correctKeys: 1 });
    await until(round.endsAt);
    const orders = playing.map(({ socket }) => socket.out.find(m => m.type === "order" && m.id === round.id));
    const first = orders[0];
    if (first?.type !== "order") throw new Error("missing cup order");
    for (const order of orders) expect(order).toMatchObject({ order: first.order });
    const pack = playing[0].socket.out.find(m => m.type === "pack" && m.id === round.id);
    if (pack?.type !== "pack") throw new Error("missing cup pack");
    const wordLogs = [{ wordId: pack.words[first.order[0]].id, correctKeys: 1, missKeys: 4, completed: false, completedAtMs: 60000 }];
    for (const p of playing) {
      const command = { ...p.proof, op: "scores", id: round.id, wordLogs };
      const slow = delay === "score" && p === playing.at(-1);
      if (slow) await until(round.endsAt + 3999);
      const response = slow ? await delayedBody(room, command, 1251) : await post(command);
      expect(await response.json()).toEqual({ receipt: "accepted" });
    }
    for (const peer of [owner, visitor, ...players.map(p => p.socket)]) {
      for (const msg of peer.out) {
        expect(msg.type).not.toBe("total");
        if (msg.type === "state" && msg.view.round?.kind === "game") {
          expect(msg.view.round).not.toHaveProperty("received");
          expect(msg.view.round).not.toHaveProperty("total");
        }
      }
    }
    if (delay === "score") return;
    expect((await status(director)).result).toBeUndefined();
    if (delay === "publication") return;
    await until(round.endsAt + 2000);
  };
  await submitTies(players);
  return { room, owner, director, players, visitor, first, until, post, join, start, lobby, entrants, connect, status, history, submitTies };
}

function delayedBody(room: TemporaryLive, body: object, milliseconds: number) {
  const request = new Request("https://temporary.internal/command", { method: "POST" });
  vi.spyOn(request, "json").mockImplementation(async () => {
    vi.setSystemTime(Date.now() + milliseconds);
    return body;
  });
  return room.fetch(request);
}

it.each([-1, 0])("uses the synchronous withdrawal path for a cup at the typing cutoff (%i ms)", async offset => {
  const { room, owner, players, entrants, join, start, post, until } = await cupSockets(4);
  entrants().forEach(join);
  expect((await start()).ok).toBe(true);
  const game = owner.view.round;
  if (game?.kind !== "game") throw new Error("expected final");
  const requests = players.map(({ proof, socket }) => ({
    ...proof, id: game.id, seatVersion: socket.view.round!.seatVersion, op: "leave",
  }));
  // Only the RPC used by routes/temporary.ts may withdraw over HTTP.
  expect((await delayedBody(room, requests[3], 1)).status).toBe(400);
  expect(players[3].socket.view.round).not.toHaveProperty("receipt", "withdrawn");
  await until(game.endsAt - 2);
  for (const body of requests.slice(0, 3)) expect((await post(body)).ok).toBe(true);
  await until(game.endsAt + offset);
  expect((await post(requests[3])).ok).toBe(true);
  const published = game.endsAt + (offset < 0 ? 2000 : 5000);
  await until(published - 1);
  expect(owner.view.cup?.ranks).toBeUndefined();
  await until(published);
  expect(owner.view.cup?.ranks).toEqual([[], [], [], []]);
  expect(owner.view.cup?.notice?.at).toBe(published);
  expect(players[3].socket.view.result?.receipt).toBe(offset < 0 ? "withdrawn" : undefined);
});

it.each([-1, 0])("decides a cup decline before the socket expires (reply cutoff %+i ms)", async offset => {
  const { room, owner, entrants, until, join, lobby, connect, status, post } = await cupSockets(4);
  const [player] = entrants();
  join(player);
  const by = owner.view.cup!.current!.replyBy!;
  const command = { ...player.proof, ...lobby(), op: "decline", seatVersion: player.socket.view.round!.seatVersion };
  await until(by - 4900);
  vi.setSystemTime(by + offset);
  const reply = post(command);
  // The command must take effect at arrival, before response delivery or
  // the next heartbeat. The socket expires 5.1 s after the deadline.
  expect(owner.view.cup?.current?.answers?.[0]).toBe(offset < 0 ? "declined" : "ready");
  vi.setSystemTime(by + offset + 5200);
  expect((await reply).status).toBe(offset < 0 ? 200 : 409);
  await status(player.proof);
  player.socket = await connect(player.proof);
  for (let i = 0; i < 3; ++i) player.socket.ping();
  player.socket.receive({ type: "ready", id: command.id });
  const view = await status(player.proof);
  expect(view.cup?.current?.answers?.[0]).toBe(offset < 0 ? "declined" : "ready");
  // A second request through the internal stream cannot bypass the RPC.
  expect((await delayedBody(room, command, 10)).status).toBe(400);
});

it.each([-1, 0, 1])("distinguishes explicit declines from a timeout without a ready seat (%i ms)", async offset => {
  const { owner, entrants, until, lobby, post } = await cupSockets(4);
  const [pending, preparing] = entrants();
  const current = lobby();
  preparing.socket.receive({ type: "join", id: current.id });
  const by = owner.view.cup!.current!.replyBy!;
  await until(by - 5);
  expect(owner.view.cup?.current?.answers?.slice(0, 2)).toEqual(["pending", "preparing"]);
  const requests = [pending, preparing].map(p => ({
    ...p.proof, ...current, op: "decline", seatVersion: p.socket.view.round!.seatVersion,
  }));
  vi.setSystemTime(by + offset);
  for (const request of requests) expect((await post(request)).status).toBe(offset < 0 ? 200 : 409);
  vi.setSystemTime(by + 2);
  // A retry only acknowledges a decline made before the cutoff.
  for (const request of requests) expect((await post(request)).status).toBe(offset < 0 ? 200 : 409);
  expect(owner.view.cup?.current?.answers?.slice(0, 2)).toEqual(["declined", "declined"]);
});

it("does not let a delayed cup opt-out cancel a new seat", async () => {
  const { owner, entrants, join, lobby, post } = await cupSockets(4);
  const [player] = entrants();
  const decline = { ...player.proof, ...lobby(), op: "decline" };
  join(player);
  expect((await post(decline)).ok).toBe(false);
  expect(owner.view.cup?.current?.answers?.[0]).toBe("ready");
  const seatVersion = player.socket.view.round!.seatVersion;
  expect((await post({ ...decline, seatVersion })).ok).toBe(true);
  expect(owner.view.cup?.current?.answers?.[0]).toBe("declined");
});

it("counts cup reply and host absence windows from publication after reading a status request", async () => {
  const { room, owner, players, post } = await cupSockets(4, "publication");
  owner.close(1000, "closed");
  await Promise.resolve();
  vi.setSystemTime(base + 66000);
  const response = await delayedBody(room, { ...players[0].proof, op: "status" }, 250);
  const at = base + 66250;
  expect(await response.json()).toMatchObject({ now: at, view: {
    cup: { notice: { at }, current: { replyBy: at + 30000 } },
    result: { revealedAt: at }, temporary: { hostAway: true, closesAt: at + 120000 },
  } });
  const history = await post({ ...players[0].proof, op: "history" });
  expect(await history.json()).toMatchObject({ results: [{ revealedAt: at }] });
});

it("keeps a timely last cup submission even if its body finishes after the planned reveal", async () => {
  const { status, director } = await cupSockets(4, "score");
  const view = await status(director);
  expect(view.result?.rows).toHaveLength(4);
  expect(view.result?.revealedAt).toBe(base + 69250);
  expect(view.cup?.current?.replyBy).toBe(base + 99250);
});

it.each([-1, 1])("uses the server's observed disconnect time, not a later timer, at reply deadline %+i", async offset => {
  const { owner, entrants, until, join, status, director, connect, lobby, start } = await cupSockets(4);
  const [player, rival] = entrants();
  [player, rival].forEach(join);
  const by = owner.view.cup!.current!.replyBy!;
  await until(by - 2);
  vi.setSystemTime(by + offset);
  player.socket.close(1000, "closed");
  await Promise.resolve();
  vi.setSystemTime(by + 50);
  const view = await status(director);
  expect(view.cup?.current?.answers?.[0]).toBe(offset < 0 ? "declined" : "preparing");
  player.socket = await connect(player.proof);
  for (let i = 0; i < 3; ++i) player.socket.ping();
  player.socket.receive({ type: "ready", id: lobby().id });
  expect(owner.view.cup?.current?.answers?.[0]).toBe(offset < 0 ? "declined" : "ready");
  expect((await start()).ok).toBe(true);
  if (offset < 0) expect(owner.view.cup?.ranks?.[0]).toEqual([rival.name]);
  else expect(owner.view.round).toMatchObject({ kind: "game", number: 2, count: 2 });
});

it("keeps the cup draw on reconnect but does not give bye, declined or visiting pages a private final table", async () => {
  const { owner, director, players, visitor, first, post, join, start, lobby, entrants, connect, status, history, submitTies } =
    await cupSockets(4);
  const second = lobby();
  const draw = owner.view.cup!;
  expect(draw.rounds[0].outcomes).toEqual(Array(2).fill(expect.stringMatching(/^draw-(left|right)$/)));
  const [left, right, bye, out] = entrants();
  left.socket = await connect(left.proof);
  for (let i = 0; i < 3; i++) left.socket.ping();
  const retry = { ...left.proof, op: "scores", id: first.id, wordLogs: [] };
  expect(await (await post(retry)).json()).toEqual({ receipt: "accepted" });
  expect(left.socket.view.cup?.rounds).toEqual(draw.rounds);
  expect((await status(left.proof)).cup?.current).toEqual(draw.current);
  expect((await post({ ...director, ...first, op: "start" })).ok).toBe(false);
  const decline = { ...out.proof, ...second, op: "decline" };
  expect((await post({ ...decline, revision: first.revision })).ok).toBe(false);
  expect((await post({ ...decline, tab: who(19).tab })).status).toBe(403);
  expect((await post(decline)).ok).toBe(true);
  expect((await post(decline)).ok).toBe(true);
  out.socket.receive({ type: "join", id: second.id });
  visitor.receive({ type: "join", id: second.id, nickname: "外部" });
  for (const peer of [out.socket, visitor]) expect(peer.out.some(m => m.type === "error" && m.op === "join")).toBe(true);
  [left, right, bye].forEach(join);
  expect((await start()).ok).toBe(true);
  expect(owner.view.round).toMatchObject({ kind: "game", count: 2, number: 2 });
  for (const peer of [owner, visitor, out.socket, bye.socket]) {
    expect(peer.out.some(m => m.type === "order" && m.id === second.id)).toBe(false);
  }
  expect((await post({ ...bye.proof, op: "scores", id: second.id, wordLogs: [] })).status).toBe(403);
  await submitTies([left, right]);
  const ranks = [[left.name, right.name], [], [bye.name], []];
  expect(owner.view.cup?.notice).toMatchObject({ output: "common", text: "決勝と順位決定戦が終了しました。" });
  expect(owner.view.cup?.rounds[1].outcomes).toEqual(["draw", "bye"]);
  for (const { socket, proof } of players) {
    expect(socket.view.cup?.ranks).toEqual(ranks);
    expect((await status(proof)).cup?.ranks).toEqual(ranks);
    expect(JSON.stringify(socket.view.cup)).not.toMatch(/"score"|"memberId"|"correctKeys"|"tab"/);
  }
  for (const proof of [left.proof, right.proof, director]) {
    expect(await history(proof)).toEqual([second.id, first.id]);
    expect((await status(proof)).result?.rows.map(row => row.rank)).toEqual([1, 1]);
  }
  for (const { proof, socket } of [out, bye]) {
    expect(await history(proof)).toEqual([first.id]);
    expect(socket.out.some(m => m.type === "state" && m.view.result?.id === second.id)).toBe(false);
    expect((await status(proof)).result).toBeUndefined();
    const copy = await connect(proof);
    expect(copy.view).toMatchObject({ cup: { ranks } });
    expect(copy.view.result).toBeUndefined();
    expect(await history(proof)).toEqual([first.id]);
  }
  expect(await history(who(20))).toEqual([]);
  expect(JSON.stringify([visitor.out, await status(who(20))])).not.toMatch(/選手\d|slots|notice|"ranks"|roster|"result"|"order"|"pack"/);
  expect((await post({ ...director, op: "close" })).ok).toBe(true);
  expect((await post({ ...left.proof, op: "history" })).status).toBe(410);
});

it("rechecks ready pages after the reply cutoff and announces a bye-only cup round at the host signal", async () => {
  const { room, owner, director, first, until, post, join, start, lobby, entrants, history, submitTies } = await cupSockets(8);
  const [left, lost, right] = entrants();
  const second = lobby();
  [left, lost, right].forEach(join);
  const replyBy = owner.view.cup!.current!.replyBy!;
  expect(replyBy).toBe(base + 96_000);
  await until(replyBy - 1);
  expect((await start()).ok).toBe(false);
  await until(replyBy + 100);
  expect(owner.view.cup!.current!.answers).toEqual(["ready", "ready", "ready", ...Array(5).fill("declined")]);
  // This socket closes after the start request arrives but before the room can commit it.
  const request = new Request("https://temporary.internal/command", { method: "POST" });
  const signal = Date.now() + 100;
  vi.spyOn(request, "json").mockImplementation(async () => {
    vi.setSystemTime(signal);
    lost.socket.closeDelay = 250;
    lost.socket.close(1000, "closed");
    return { ...director, ...second, op: "start" };
  });
  expect((await room.fetch(request)).ok).toBe(true);
  expect(lost.socket.closeEvents).toBe(0);
  expect(owner.view.cup?.rounds[1].outcomes).toEqual(["bye", "bye", "empty", "empty"]);
  expect(owner.view.cup!.current).toMatchObject({
    number: 3, replyBy: signal + 30_000, slots: [left.name, right.name, ...Array(6).fill(null)],
  });
  expect(owner.view.cup?.notice?.at).toBe(signal);
  expect(left.socket.out.some(m => m.type === "order" && m.id === second.id)).toBe(false);
  expect((await post({ ...director, ...second, op: "start" })).ok).toBe(false);
  const third = lobby();
  [left, right].forEach(join);
  expect((await start()).ok).toBe(true);
  await submitTies([left, right]);
  expect(owner.view.cup!.ranks).toEqual([[left.name, right.name], ...Array(7).fill([])]);
  expect(await history(director)).toEqual([third.id, first.id]);
  expect(await history(lost.proof)).toEqual([first.id]);
});

it("rejects invalid exchange settings even at the room boundary, before claiming a slot", async () => {
  const { restart, release } = await setup();
  const post = restart();
  for (const exchange of [
    ...[1, 11, 3.5].map(teamSize => ({ mode: "wins", teamSize })),
    { mode: "wins", teamSize: 2, teamCount: 3 }, { mode: "total", teamSize: 2, teamCount: 4 },
    { mode: "relay", teamSize: 3, teamCount: 7 }, { mode: "relay", teamSize: 2, teamCount: 3.5 },
  ]) {
    const response = await post({ op: "create", guest: who(0).guest, packId: TEMP_PACKS[0].id, lease: "invalid",
      expiresAt: base + TEMP_LIFETIME, exchange: { ...exchange, signupMinutes: 5 } });
    expect(response.status).toBe(503);
  }
  expect(release).not.toHaveBeenCalled();
});

it.each(["total", "wins"] as const)("restricts %s rosters, starts and results to the entitled sockets and HTTP views", async mode => {
  const exchange = { mode, teamSize: 2, signupMinutes: 5 };
  const { post, ticket, host, auth, connect } = await setup(undefined, undefined, undefined, exchange);
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const visitor = await connect(who(5));
  const players = await Promise.all([1, 2, 3, 4].map(n => connect(who(n))));
  const director = { ...who(0), host: key.nextHost, id };
  const peers = [owner, visitor, ...players];
  const until = async (offset: number) => {
    while (Date.now() < base + offset) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, base + offset - Date.now()));
      for (const peer of peers) peer.ping();
    }
  };
  visitor.receive({ type: "join", id, nickname: "組なし" });
  expect(visitor.out.some(m => m.type === "error" && m.op === "join")).toBe(true);
  expect(owner.view.round?.count).toBe(0);
  for (const [i, player] of players.entries()) {
    for (let j = 0; j < 3; j++) player.ping();
    player.receive({ type: "join", id, team: i < 2 ? "blue" : "white", nickname: "選手" + i });
    player.receive({ type: "ready", id });
  }
  const lobby = owner.view.round;
  if (lobby?.kind !== "lobby") throw new Error("missing exchange lobby");
  const revision = lobby.exchange!.revision;
  expect(lobby).toMatchObject({ count: 4, readyCount: 4, canStart: false });
  expect((await post({ ...who(5), id, op: "confirm", revision })).ok).toBe(false);
  expect((await post({ ...who(1), id, op: "confirm", revision, tab: who(7).tab })).status).toBe(403);
  expect((await post({ ...director, op: "start", revision })).ok).toBe(false);
  for (let i = 1; i <= 4; i++) expect((await post({ ...who(i), id, op: "confirm", revision })).ok).toBe(true);
  expect(owner.view.round).toMatchObject({ canStart: false });
  expect((await post({ ...director, op: "confirm", revision })).ok).toBe(true);
  expect(owner.view.round).toMatchObject({ canStart: true });
  for (const player of players) {
    const round = player.view.round;
    if (round?.kind !== "lobby") throw new Error("missing lobby");
    expect(round.exchange!.pairs?.length).toBe(mode === "wins" ? 2 : undefined);
    expect(JSON.stringify(round.roster)).not.toMatch(/seatVersion|memberId|tab/);
  }
  expect((await post({ ...director, op: "start" })).ok).toBe(false);
  expect((await post({ ...director, op: "start", revision, tab: who(7).tab })).status).toBe(403);
  expect((await post({ ...director, op: "start", revision })).ok).toBe(true);
  for (const op of ["confirm", "practice", "start", "close"]) expect((await post({ ...director, op, revision })).ok).toBe(false);
  expect(owner.view.round).toMatchObject({ exchange: { notice: { kind: "start", at: base + 4000 } } });
  await until(5500);
  players[0].receive({ type: "progress", id, seq: 1, correctKeys: 2 });
  expect(peers.some(peer => peer.out.some(m => m.type === "total"))).toBe(false);
  for (const peer of peers) expect(peer.view.round).not.toHaveProperty("total");
  const first = players[0].out.find(m => m.type === "pack")!;
  const { order } = players[0].out.find(m => m.type === "order")!;
  const wordLogs = [{ wordId: first.words[order[0]].id, correctKeys: 1, missKeys: 4, completed: false, completedAtMs: 60000 }];
  const send = (i: number, logs: object[] = wordLogs) => post({ ...who(i), op: "scores", id, wordLogs: logs });
  players[1].receive({ type: "leave", id, seatVersion: players[1].view.round!.seatVersion });
  await until(63999);
  expect((await send(1)).status).toBe(425);
  await until(64000);
  expect((await send(1, [{ ...wordLogs[0], wordId: "wrong" }])).status).toBe(400);
  expect(await (await send(2)).json()).toEqual({ receipt: "withdrawn" });
  expect(await (await send(3, [])).json()).toEqual({ receipt: "empty" });
  expect((await send(5)).status).toBe(403);
  await until(67500);
  expect(await (await send(1)).json()).toEqual({ receipt: "accepted" });
  // No intermediate counts even while one submission is outstanding.
  for (const peer of peers) {
    expect(peer.view.round).not.toHaveProperty("total");
    expect(peer.view.round).not.toHaveProperty("received");
    if (peer !== visitor) expect(peer.view.round).toMatchObject({ exchange: { collecting: true } });
  }
  for (const proof of [director, who(1), who(4), who(5)]) {
    const status = await (await post({ ...proof, op: "status" })).json() as { view: LiveView };
    expect(status.view.round).toMatchObject({ kind: "game" });
    expect(status.view.round).not.toHaveProperty("total");
    expect(status.view.round).not.toHaveProperty("received");
    expect(status.view.result).toBeUndefined();
  }
  await until(67999);
  expect(await (await send(1, [])).json()).toEqual({ receipt: "accepted" });
  await until(68000);
  expect((await send(4)).status).toBe(410);
  await until(68999);
  expect(await (await post({ ...director, op: "history" })).json()).toEqual({ results: [] });
  expect(players[0].view.result).toBeUndefined();
  await until(69000);
  expect(owner.view.round).toBeNull();
  const result = owner.view.result!.exchange!;
  expect(result).toMatchObject({
    mode, outcome: "blue", values: { blue: mode === "wins" ? 1 : 0, white: 0 },
    notice: { kind: "result", at: base + 69000, output: "screen" },
    players: [{ status: "accepted", score: 0 }, { status: "withdrawn" }, { status: "empty" }, { status: "missing" }],
  });
  for (const [i, player] of players.entries()) {
    expect(player.view.result!.exchange).toEqual(i === 0 ? result : { ...result, unrankedName: "選手" + i });
  }
  const history = async (i: number) => (await post({ ...who(i), op: "history" })).json();
  expect(await history(4)).toMatchObject({ results: [{ exchange: { ...result, unrankedName: "選手3" } }] });
  expect(await history(5)).toEqual({ results: [] });
  const status = await (await post({ ...who(5), op: "status" })).json();
  expect(JSON.stringify([visitor.out, status])).not.toMatch(/選手|notice|pairs|roster|wordId|"result"|exchange\.result/);
  expect((await post({ ...director, op: "close", id: undefined })).ok).toBe(true);
  expect((await post({ ...who(1), op: "history" })).status).toBe(410);
});

it("shows the draw only to the confirmed lobby and hides it again on a change of players", async () => {
  const { post, ticket, host, auth, connect } = await setup(undefined, undefined, undefined,
    { mode: "wins", teamSize: 2, signupMinutes: 5 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const players = await Promise.all([1, 2, 3, 4, 5].map(n => connect(who(n))));
  const join = (n: number) => players[n - 1].receive({
    type: "join", id, team: n <= 2 ? "blue" : "white", nickname: "選手" + n,
  });
  const confirm = async (members: number[]) => {
    const lobby = owner.view.round;
    if (lobby?.kind !== "lobby") throw new Error("missing exchange lobby");
    const cmd = { op: "confirm", id, revision: lobby.exchange!.revision };
    for (const n of members) expect((await post({ ...who(n), ...cmd })).ok).toBe(true);
    for (const peer of [owner, ...players]) expect(peer.view.round?.exchange).not.toHaveProperty("pairs");
    expect((await post({ ...who(0), host: key.nextHost, ...cmd })).ok).toBe(true);
    const next = owner.view.round;
    if (next?.kind !== "lobby") throw new Error("missing draw");
    const pairs = next.exchange!.pairs;
    expect(pairs).toHaveLength(2);
    for (const n of members) expect(players[n - 1].view.round?.exchange).toMatchObject({ pairs });
  };
  [1, 2, 3, 4].forEach(join);
  await confirm([1, 2, 3, 4]);
  expect(players[4].view.round?.exchange).not.toHaveProperty("pairs");
  players[3].receive({ type: "leave", id, seatVersion: players[3].view.round!.seatVersion });
  for (const peer of [owner, ...players]) expect(peer.view.round?.exchange).not.toHaveProperty("pairs");
  join(5);
  await confirm([1, 2, 3, 5]);
  const status = await (await post({ ...who(4), op: "status" })).json() as { view: LiveView };
  for (const view of [players[3].view, status.view]) {
    expect(view.round).not.toHaveProperty("roster");
    expect(view.round?.exchange).not.toHaveProperty("pairs");
  }
});

async function confirmedTeams(mode: "total" | "wins" | "relay") {
  const { post, ticket, host, auth, connect, room } = await setup(undefined, undefined, undefined,
    { mode, teamSize: 2, signupMinutes: 1 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const players = await Promise.all([1, 2, 3, 4].map(n => connect(who(n))));
  const ready = (peer: FakeSocket) => {
    for (let j = 0; j < 3; j++) peer.ping();
    peer.receive({ type: "ready", id });
  };
  for (const [i, player] of players.entries()) {
    player.receive({ type: "join", id, nickname: "同名", team: i < 2 ? "blue" : "white",
      leg: mode === "relay" ? i % 2 + 1 : undefined });
    ready(player);
  }
  const current = () => {
    const lobby = owner.view.round;
    if (lobby?.kind !== "lobby") throw new Error("expected lobby");
    return lobby;
  };
  const revision = current().exchange!.revision;
  const director = { ...who(0), host: key.nextHost, id, revision };
  for (let i = 1; i <= 4; i++) expect((await post({ ...who(i), id, op: "confirm", revision })).ok).toBe(true);
  expect((await post({ ...director, op: "confirm" })).ok).toBe(true);
  const until = async (offset: number) => {
    while (Date.now() < base + offset) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, base + offset - Date.now()));
      for (const peer of [owner, ...players]) peer.ping();
    }
  };
  return { room, post, connect, owner, players, director, ready, current, until, id };
}

describe.each(["total", "wins"] as const)("%s command times", mode => {
  it.each([0, 1])("checks start after reading the signal at deadline + %i ms", async offset => {
    const { room, owner, until, director } = await confirmedTeams(mode);
    await until(59_999);
    const response = await delayedBody(room, { ...director, op: "start" }, offset + 1);
    if (offset) expect(response.status).toBe(410);
    else {
      expect(response.status).toBe(200);
      expect(owner.view.round).toMatchObject({ kind: "game", startsAt: base + 64_000 });
    }
  });

  it("keeps a score received just before cutoff while reading its body", async () => {
    const { room, post, players, until, director, id } = await confirmedTeams(mode);
    expect((await post({ ...director, op: "start" })).ok).toBe(true);
    const pack = players[0].out.find(m => m.type === "pack")!;
    const { order } = players[0].out.find(m => m.type === "order")!;
    const wordLogs = [{ wordId: pack.words[order[0]].id, correctKeys: 1, missKeys: 0, completed: false, completedAtMs: 60_000 }];
    await until(67_999);
    const response = await delayedBody(room, { ...who(1), op: "scores", wordLogs, id }, 1100);
    expect(await response.json()).toEqual({ receipt: "accepted" });
  });
});

it.each(["total", "wins", "relay"] as const)("keeps the %s lobby open when a playing page closes just before start", async mode => {
  const { post, connect, players, director, current, ready, id } = await confirmedTeams(mode);
  const pairs = current().exchange!.pairs;
  const names = current().roster!.map(row => row.name);
  const copy = await connect({ ...who(1), tab: who(7).tab });
  expect(copy.view.round).toMatchObject({ kind: "lobby", seat: "elsewhere" });
  expect(current().canStart).toBe(true);
  players[0].closeDelay = 100;
  players[0].close(1000, "closed");
  const start = () => post({ ...director, op: "start" });
  expect((await start()).status).toBe(409);
  expect(players[0].closeEvents).toBe(0);
  expect(current().id).toBe(id);
  const back = await connect(who(1));
  expect((await start()).status).toBe(409);
  ready(back);
  await vi.advanceTimersByTimeAsync(101);
  expect(current().roster!.map(row => row.name)).toEqual(names);
  expect(current().exchange!.pairs).toEqual(pairs);
  expect((await start()).ok).toBe(true);
  expect(back.view.round).toMatchObject({ kind: "game", canPlay: true });
  expect(copy.view.round).toMatchObject({ kind: "game", canPlay: false });
});

it.each(["practice", "confirm", "start"] as const)("rejects %s as soon as the director socket closes, before close delivery", async op => {
  const { post, ticket, host, auth, connect } = await setup(undefined, undefined, undefined,
    { mode: "total", teamSize: 2, signupMinutes: 5 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const director = { ...who(0), host: key.nextHost, id };
  const n = op === "practice" ? 3 : 4;
  for (let i = 1; i <= n; i++) {
    const player = await connect(who(i));
    for (let j = 0; j < 3; j++) player.ping();
    player.receive({ type: "join", id, nickname: "選手" + i, team: i <= 2 ? "blue" : "white" });
    player.receive({ type: "ready", id });
  }
  const lobby = owner.view.round;
  if (lobby?.kind !== "lobby") throw new Error("expected lobby");
  const revision = lobby.exchange!.revision;
  if (op === "start") {
    for (let i = 1; i <= n; i++) expect((await post({ ...who(i), op: "confirm", id, revision })).ok).toBe(true);
    expect((await post({ ...director, op: "confirm", revision })).ok).toBe(true);
    expect(owner.view.round).toMatchObject({ canStart: true });
  }
  owner.closeDelay = 100;
  owner.close(1000, "leaving");
  expect(owner.closeEvents).toBe(0);
  expect((await post({ ...director, op, revision })).status).toBe(403);
  await vi.advanceTimersByTimeAsync(101);
  const next = await ticket({ ...who(0), tab: who(7).tab, host: key.nextHost });
  const returning = await auth(next.ticket);
  expect(returning.view.round).toMatchObject({ id, kind: "lobby", count: n, exchange: { revision } });
  expect((await post({ ...director, op, revision })).status).toBe(403);
});

it("allows only the director to abandon an undersubscribed exchange and collect fresh practice opt-ins", async () => {
  const { post, ticket, host, auth, connect } = await setup(undefined, undefined, undefined,
    { mode: "wins", teamSize: 3, signupMinutes: 5 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const guest = await connect(who(1));
  guest.receive({ type: "join", id, nickname: "選手", team: "blue" });
  const lobby = owner.view.round;
  if (lobby?.kind !== "lobby") throw new Error("missing exchange lobby");
  const req = { op: "practice", id, revision: lobby.exchange!.revision };
  expect((await post({ ...who(1), ...req })).status).toBe(403);
  expect((await post({ ...who(0), host: key.nextHost, tab: who(7).tab, ...req })).status).toBe(403);
  expect(owner.view.round?.id).toBe(id);
  expect((await post({ ...who(0), host: key.nextHost, ...req })).ok).toBe(true);
  expect(guest.view.round).toMatchObject({ kind: "lobby", count: 0, seat: null });
  expect(guest.view.round).not.toHaveProperty("exchange");
  expect(guest.view.round!.id).not.toBe(id);
  guest.receive({ type: "join", id, team: "blue" });
  expect(owner.view.round!.count).toBe(0);
  guest.receive({ type: "join", id: guest.view.round!.id });
  expect(owner.view.round!.count).toBe(1);
});

it("closes at the first millisecond after signup and never counts two ready athletes as a ready exchange", async () => {
  const events: LiveMeasure[] = [];
  const { post, ticket, host, auth, connect } = await setup(undefined, async (_, batch) => { events.push(...batch); }, undefined,
    { mode: "total", teamSize: 2, signupMinutes: 1 });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const id = owner.view.round!.id;
  const players = await Promise.all([1, 2].map(n => connect(who(n))));
  for (const player of players) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "選手", team: "white" });
    player.receive({ type: "ready", id });
  }
  for (let i = 0; i < 12; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    for (const peer of [owner, ...players]) peer.ping();
  }
  expect(owner.view.round).toMatchObject({ count: 2, readyCount: 2, canStart: false, expiresAt: base + 60000 });
  expect((await post({ op: "status", ...who(1) })).status).toBe(200);
  await vi.advanceTimersByTimeAsync(1);
  for (const peer of [owner, ...players]) expect(peer.out.at(-1)).toEqual({ type: "deleted", missedStart: true });
  expect((await post({ op: "status", ...who(1) })).status).toBe(410);
  expect(events.filter(e => e.type === "close")).toMatchObject([{ games: 0, ready: false }]);
});

const displayPhrase = "がっこう  LabＡ🐾";
function requestPhrase(peer: FakeSocket, id = peer.view.round!.id) {
  const requestId = crypto.randomUUID().replaceAll("-", "");
  const before = peer.out.length;
  peer.receive({ type: "revealPhrase", id, requestId });
  const replies = peer.out.slice(before).filter(m => m.type === "phraseRevealed" || m.type === "phraseUnavailable");
  expect(replies.length).toBeLessThanOrEqual(1);
  const reply = replies.at(0);
  if (reply) {
    expect(reply.id === id && reply.requestId === requestId).toBe(true);
    if (reply.type === "phraseRevealed") {
      expect(reply.phrase === displayPhrase).toBe(true);
      return reply.remainingMs;
    }
    expect(Object.keys(reply).sort()).toEqual(["id", "requestId", "type"]);
    return "unavailable";
  }
}

function watchBuffer() {
  let retained: Uint8Array | undefined;
  const encode = TextEncoder.prototype.encode;
  vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, input) {
    const bytes = encode.call(this, input);
    if (input === displayPhrase) retained = bytes;
    return bytes;
  });
  return () => retained?.every(value => value === 0);
}

it("answers only the current director, without refreshing the seat, clock or socket", async () => {
  const events: LiveMeasure[] = [];
  const { host, connect, admit, post, ticket, auth } = await setup(undefined, async (_, batch) => { events.push(...batch); }, { displayPhrase });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const sameGuest = await connect({ ...who(0), tab: who(3).tab });
  const guest = await admit(1);
  const id = owner.view.round!.id;
  const before = owner.view;
  const status = () => post({ ...who(0), host: key.nextHost, op: "status" }).then(r => r.json<{ view: unknown }>());
  expect(owner.out.some(m => m.type === "state" && m.supportsPhraseReveal)).toBe(true);
  expect(JSON.stringify([owner.out, sameGuest.out, guest.out, await status()]).includes(displayPhrase)).toBe(false);
  for (const viewer of [guest, sameGuest]) expect(requestPhrase(viewer)).toBe("unavailable");
  expect(requestPhrase(owner, crypto.randomUUID())).toBe("unavailable");
  expect(requestPhrase(owner)).toBe(10_000);
  await vi.advanceTimersByTimeAsync(999);
  expect(requestPhrase(owner)).toBe("unavailable");
  await vi.advanceTimersByTimeAsync(1);
  expect(requestPhrase(owner)).toBe(9000);
  await vi.advanceTimersByTimeAsync(8999);
  expect(requestPhrase(owner)).toBe(1);
  expect((await status()).view).toEqual(before);
  expect(JSON.stringify([events, guest.out, sameGuest.out]).includes("supportsPhraseReveal")).toBe(false);
  expect(JSON.stringify([events, guest.out, sameGuest.out, owner.out.filter(m => m.type !== "phraseRevealed")])
    .includes(displayPhrase)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(owner.readyState).toBe(3);
  expect(requestPhrase(owner, id)).toBeUndefined();
  const next = await connect({ ...who(0), tab: who(4).tab, host: key.nextHost });
  expect(requestPhrase(next)).toBe("unavailable");
  await vi.advanceTimersByTimeAsync(999);
  expect(requestPhrase(next)).toBe(9001);
  next.close(1000, "done");
  // With no heartbeat from a director after the takeover, a request cannot extend the lobby.
  vi.setSystemTime(base + 130000);
  expect((await post({ op: "status", ...who(0) })).status).toBe(410);
});

it.each(["link", "legacy"])("keeps %s rooms verifier-only even for their host", async method => {
  const { host, connect } = await setup(undefined, undefined, method === "link" ? undefined : {});
  const owner = await connect({ ...who(0), host });
  expect(requestPhrase(owner)).toBe("unavailable");
  expect(JSON.stringify(owner.out)).not.toContain("supportsPhraseReveal");
});

it("rejects an unauthenticated or malformed request without sending any phrase", async () => {
  const { host, connect, waiting, admit } = await setup(undefined, undefined, { displayPhrase });
  const owner = await connect({ ...who(0), host });
  const req = { type: "revealPhrase", id: owner.view.round!.id, requestId: "f".repeat(32) };
  const anonymous = await waiting();
  anonymous.receive(req);
  expect(anonymous.code).toBe(1008);
  for (const invalid of [{ ...req, extra: 1 }, { ...req, requestId: "a" }, { ...req, id: "1" }]) {
    const guest = await admit(2);
    guest.receive(invalid);
    expect(guest.code).toBe(1008);
  }
  owner.receive({ ...req, owner: true });
  expect(owner.code).toBe(1008);
  expect(JSON.stringify([owner.out, anonymous.out]).includes(displayPhrase)).toBe(false);
});

it("never sends a phrase to a replaced socket, even when both tabs share a guest ID", async () => {
  const { host, ticket, auth, post } = await setup(undefined, undefined, { displayPhrase });
  const first = await ticket({ ...who(0), host });
  const old = await auth(first.ticket);
  const other = { ...who(0), tab: who(3).tab, host: first.nextHost };
  expect((await post({ op: "ticket", ...other })).status).toBe(429);
  old.closeDelay = 300;
  const next = await ticket({ ...who(0), host: first.nextHost });
  const fresh = await auth(next.ticket);
  expect(requestPhrase(old)).toBeUndefined();
  expect(requestPhrase(fresh)).toBe(10_000);
  expect(JSON.stringify(old.out).includes(displayPhrase)).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(requestPhrase(fresh)).toBe(9000);
});

it.each(["error", "close"])("wipes before ignoring a replaced socket's delayed %s", async type => {
  const wiped = watchBuffer();
  const { host, ticket, auth } = await setup(base + 2000 + TEMP_FINISH_WINDOW, undefined, { displayPhrase });
  const first = await ticket({ ...who(0), host });
  const old = await auth(first.ticket);
  old.closeDelay = 10000;
  const next = await ticket({ ...who(0), host: first.nextHost });
  const current = await auth(next.ticket);
  expect(wiped()).toBe(false);
  vi.setSystemTime(base + 2000);
  old.peer.events.get(type)!({ data: "" });
  expect(wiped()).toBe(true);
  expect(requestPhrase(current)).toBe("unavailable");
});

it.each(["timer", "request", "late", "lease", "cancel", "close", "abandoned"] as const)(
  "zeroes the retained bytes at the first terminal event (%s)", async mode => {
    const wiped = watchBuffer();
    const short = ["timer", "request", "late"].includes(mode);
    const { host, ticket, auth, post } = await setup(short ? base + 2000 + TEMP_FINISH_WINDOW : undefined,
      undefined, { displayPhrase, leaseLimit: mode === "lease" ? base + 2000 : undefined });
    expect(wiped()).toBe(false);
    if (mode === "cancel") {
      expect((await post({ op: "cancel", lease: "local" })).ok).toBe(true);
    } else if (mode === "abandoned") {
      await vi.advanceTimersByTimeAsync(119999);
      expect(wiped()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
    } else {
      const key = await ticket({ ...who(0), host });
      const owner = await auth(key.ticket);
      const id = owner.view.round!.id;
      if (mode === "close") {
        expect((await post({ ...who(0), host: key.nextHost, op: "close", id })).ok).toBe(true);
      } else {
        await vi.advanceTimersByTimeAsync(1999);
        expect(requestPhrase(owner)).toBe(1);
        expect(wiped()).toBe(false);
        if (mode === "timer") await vi.advanceTimersByTimeAsync(1);
        else vi.setSystemTime(base + (mode === "late" ? 7000 : 2000));
        if (mode === "timer") expect(wiped()).toBe(true);
        expect(requestPhrase(owner, id)).toBe(short && mode !== "late" ? "unavailable" : undefined);
        if (short && mode !== "late") {
          owner.receive({ type: "ping", sent: 0, check: "a".repeat(32) });
          const last = owner.out.at(-1);
          expect(last?.type === "state" && last.supportsPhraseReveal).toBe(true);
        }
      }
    }
    expect(wiped()).toBe(true);
  });

it.each(["request", "timer"])("wipes at the first %s after a delayed 60-minute cutoff", async first => {
  const wiped = watchBuffer();
  const { host, ticket, auth } = await setup(undefined, undefined, { displayPhrase });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const cutoff = base + TEMP_START_WINDOW;
  const id = owner.view.round!.id;
  while (Date.now() < cutoff - 5000) {
    await vi.advanceTimersByTimeAsync(5000);
    owner.ping();
  }
  await vi.advanceTimersByTimeAsync(4000);
  owner.ping();
  expect(requestPhrase(owner)).toBe(1000);
  expect(wiped()).toBe(false);
  // Moving the wall clock keeps the time until the next fake timer intact.
  // The connection, host presence and lease still extend past 60:05.
  vi.setSystemTime(cutoff + (first === "timer" ? 4000 : 5000));
  expect(wiped()).toBe(false);
  if (first === "timer") await vi.advanceTimersByTimeAsync(1000);
  else expect(requestPhrase(owner, id)).toBeUndefined();
  expect(Date.now()).toBe(cutoff + 5000);
  expect(wiped()).toBe(true);
  expect(requestPhrase(owner, id)).toBeUndefined();
  expect(owner.out.filter(m => m.type === "phraseRevealed")).toHaveLength(1);
});

it.each(["rematch", "final", "exact"])("ends display on start and handles the next lobby (%s)", async mode => {
  const wiped = watchBuffer();
  const cutoff = mode === "rematch" ? undefined : base + TEMP_FINISH_WINDOW + 2000;
  const { host, ticket, auth, admit, post } = await setup(cutoff, undefined, { displayPhrase });
  const key = await ticket({ ...who(0), host });
  const owner = await auth(key.ticket);
  const manage = (op: string, id: string, other = {}) => post({ ...who(0), op, id, host: key.nextHost, ...other });
  const oldId = owner.view.round!.id;
  expect((await manage("pack", oldId, { packId: TEMP_PACKS[1].id })).ok).toBe(true);
  const id = owner.view.round!.id;
  expect(requestPhrase(owner, oldId)).toBe("unavailable");
  const guests = await Promise.all(Array.from({ length: mode === "rematch" ? 20 : 2 }, (_, n) => admit(n + 1)));
  for (const guest of guests) {
    for (let i = 0; i < 3; i++) guest.ping();
    guest.receive({ type: "join", id, nickname: "参加者" });
    guest.receive({ type: "ready", id });
  }
  expect(owner.view.round?.count).toBe(guests.length);
  expect(requestPhrase(owner)).toBe(mode === "rematch" ? 10000 : 2000);
  await vi.advanceTimersByTimeAsync(mode === "exact" ? 2000 : 1000);
  expect(wiped()).toBe(mode === "exact");
  expect((await manage("start", id)).ok).toBe(true);
  expect(requestPhrase(owner, id)).toBe("unavailable");
  expect(wiped()).toBe(mode !== "rematch");
  expect(guests.some(g => JSON.stringify(g.out).includes(displayPhrase))).toBe(false);
  for (let i = 0; i < 15; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    owner.ping();
  }
  if (mode === "rematch") {
    expect(owner.view.round?.kind).toBe("lobby");
    expect(owner.view.round?.id).not.toBe(id);
    expect(requestPhrase(owner, id)).toBe("unavailable");
    expect(requestPhrase(owner)).toBe(10000);
  } else {
    expect(owner.view.temporary?.closed).toBe(true);
    expect(owner.view.temporary?.hasHistory).toBe(true);
    expect(requestPhrase(owner, id)).toBe("unavailable");
  }
});

it.each(["lost", "wrong", "acknowledged", "host"])("counts only publicly confirmed rooms as unplayed (%s)", async mode => {
  const events: LiveMeasure[] = [];
  const { post, connect, host } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  if (mode === "acknowledged") {
    for (let i = 0; i < 2; i++) expect((await post({ op: "confirmed", lease: "local" })).status).toBe(200);
  } else if (mode === "wrong") {
    expect((await post({ op: "confirmed", lease: "unknown" })).status).toBe(410);
  } else if (mode === "host") {
    await connect({ ...who(0), host });
  }
  await vi.advanceTimersByTimeAsync(TEMP_LIFETIME);
  expect((await post({ op: "confirmed", lease: "local" })).status).toBe(410);
  const closed = events.filter(e => e.type === "close");
  if (mode === "acknowledged" || mode === "host") expect(closed).toMatchObject([{ games: 0, ready: false }]);
  else expect(events).toEqual([]);
});

it("does not turn a lost invitation into a confirmed unplayed recruitment after restart", async () => {
  const events: LiveMeasure[] = [];
  const { connect, host, restart } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const peer = await connect(who(1));
  peer.receive({ type: "join", id: peer.view.round!.id, nickname: "部員" });
  const fresh = restart();
  for (const op of ["status", "history", "ticket"]) expect((await fresh({ ...who(0), host, op })).status).toBe(410);
  await vi.advanceTimersByTimeAsync(TEMP_LIFETIME);
  expect(events.map(e => e.type)).toEqual(["invite"]);
});

it("closes a ready but unstarted series once after two minutes without the host", async () => {
  const events: LiveMeasure[] = [];
  const { connect, host, post } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const owner = await connect({ ...who(0), host });
  const id = owner.view.round!.id;
  const guests = [await connect(who(1)), await connect(who(2))];
  for (const guest of guests) {
    for (let i = 0; i < 3; i++) guest.ping();
    guest.receive({ type: "join", id, nickname: "部員" });
    guest.receive({ type: "ready", id });
  }
  expect(owner.view.round).toMatchObject({ canStart: true, readyCount: 2 });
  owner.close(1000, "left");
  await vi.advanceTimersByTimeAsync(119_999);
  expect(events.some(e => e.type === "close")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect((await post({ op: "status", ...who(1) })).status).toBe(410);
  await vi.advanceTimersByTimeAsync(TEMP_LIFETIME);
  expect(events.filter(e => e.type === "close")).toMatchObject([{ games: 0, ready: true }]);
  expect(events.some(e => e.type === "start")).toBe(false);
});

it("observes one series across a pack change and two rematches, counting each guest once", async () => {
  const events: LiveMeasure[] = [];
  const { post, host, ticket, auth, connect } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const manage = (op: string, id: string, other = {}) => post({ ...who(0), host: key.nextHost, op, id, ...other });
  await manage("pack", director.view.round!.id, { packId: TEMP_PACKS[1].id });
  const guests = [await connect(who(1)), await connect(who(2))];
  for (let n = 0; n < 3; n++) {
    const id = director.view.round!.id;
    for (const guest of guests) {
      for (let i = 0; i < 3; i++) guest.ping();
      guest.receive({ type: "join", id, nickname: "同じ名前" });
      guest.receive({ type: "ready", id });
    }
    expect((await manage("start", id)).ok).toBe(true);
    expect((await manage("start", id)).status).toBe(409);
    for (const guest of guests) guest.receive({ type: "leave", id, seatVersion: guest.view.round!.seatVersion });
    for (let i = 0; i < 14; i++) {
      await vi.advanceTimersByTimeAsync(5000);
      for (const socket of [director, ...guests]) socket.ping();
    }
  }
  await manage("close", director.view.round!.id);
  await vi.advanceTimersByTimeAsync(100000);
  expect(events.filter(e => e.type === "invite")).toHaveLength(2);
  expect(events.filter(e => e.type === "start")).toHaveLength(3);
  expect(events.filter(e => e.type === "reveal")).toMatchObject(Array(3).fill({ seats: 2, withdrawn: 2 }));
  expect(events.filter(e => e.type === "close")).toMatchObject([{ games: 2, ready: true }]);
  expect(events.filter(e => e.type === "quality")).toHaveLength(0);
  expect(JSON.stringify(events)).not.toMatch(/同じ名前|member|guest|lease|pack|token|tab/);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the observed 35-second wait after readiness even if the creation confirmation never arrives", async () => {
  const events: LiveMeasure[] = [];
  const { host, ticket, auth, connect, post } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const id = director.view.round!.id;
  const guests = [await connect(who(1)), await connect(who(2))];
  for (const guest of guests) {
    for (let i = 0; i < 3; i++) guest.ping();
    guest.receive({ type: "join", id, nickname: "部員" });
    guest.receive({ type: "ready", id });
  }
  for (let i = 0; i < 7; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    for (const peer of [director, ...guests]) peer.ping();
  }
  expect((await post({ ...who(0), host: key.nextHost, id, op: "start" })).status).toBe(200);
  const start = events.find(e => e.type === "start");
  expect(start).toMatchObject({ first: true, readyWait: 1 });
  expect(start).not.toHaveProperty("wait");
});

it.each(["announced", "expired", "restarted", "empty", "absent"])("distinguishes reveal and closure on a delayed final turn (%s)", async mode => {
  const events: LiveMeasure[] = [];
  const accepted = base + 5000;
  const deadline = mode === "absent" ? base + TEMP_LIFETIME : accepted + TEMP_FINISH_WINDOW;
  const { host, ticket, auth, connect, post, restart } = await setup(deadline, async (_, batch) => { events.push(...batch); });
  if (mode === "announced") expect((await post({ op: "confirmed", lease: "local", openedAt: base + 1000 })).ok).toBe(true);
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const id = director.view.round!.id;
  const guests = [await connect(who(1)), await connect(who(2))];
  for (const guest of guests) {
    for (let i = 0; i < 3; i++) guest.ping();
    guest.receive({ type: "join", id, nickname: "部員" });
    guest.receive({ type: "ready", id });
  }
  await vi.advanceTimersByTimeAsync(5000);
  for (const peer of [director, ...guests]) peer.ping();
  const owner = { ...who(0), host: key.nextHost };
  expect((await post({ ...owner, id, op: "start" })).status).toBe(200);
  for (let tick = 0; tick < 13; tick++) {
    await vi.advanceTimersByTimeAsync(5000);
    for (const peer of [director, ...guests]) peer.ping();
  }
  expect(events.some(e => e.type === "reveal")).toBe(false);
  const start = events.find(e => e.type === "start")!;
  if (mode === "announced") expect(start.wait).toBe(0);
  else expect(start.wait).toBeUndefined();
  if (mode === "empty") {
    // A valid zero-key submission is a receipt. A retransmission is the same receipt.
    for (let n = 0; n < 2; n++) {
      const res = await post({ ...who(1), op: "scores", id, wordLogs: [] });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ receipt: "empty" });
    }
  }
  // Simulate a suspended isolate. Do not run the reveal timer before
  // handling the first incoming request after the suspension.
  if (mode === "absent") director.close(1000, "left");
  vi.setSystemTime(mode === "expired" ? deadline : accepted + (mode === "absent" ? 200_000 : 70_000));
  if (mode === "restarted") {
    expect(await (await post({ ...who(1), op: "history" })).json()).toMatchObject({ results: [{ id }] });
    const fresh = restart();
    expect((await fresh({ ...who(1), op: "history" })).status).toBe(410);
  } else {
    expect((await post({ ...owner, op: "close" })).status).toBe(mode === "expired" || mode === "absent" ? 410 : 200);
    expect((await post({ ...who(1), op: "history" })).status).toBe(410);
  }
  await vi.advanceTimersByTimeAsync(TEMP_FINISH_WINDOW);
  expect(events.filter(e => e.type === "reveal")).toMatchObject(mode === "expired" ? [] :
    [{ missing: mode === "empty" ? 1 : 2, empty: mode === "empty" ? 1 : 0, accepted: 0, seats: 2 }]);
  expect(events.filter(e => e.type === "close")).toMatchObject(mode === "restarted" ? [] : [{ games: 1 }]);
  if (mode === "absent") expect(events.filter(e => e.type === "reveal" || e.type === "close").map(e => e.type))
    .toEqual(["reveal", "close"]);
});

it("responds to a marked ping on the requesting socket only, with the guest's own view", async () => {
  const { host, connect } = await setup();
  const director = await connect({ ...who(0), host });
  const guest = await connect(who(1));
  const check = "e".repeat(32);
  guest.receive({ type: "ping", sent: 3, check });
  expect(guest.out.at(-1)).toMatchObject({ type: "state", check, view: { owner: false } });
  expect(guest.view.round).not.toHaveProperty("roster");
  expect(director.out.some(msg => msg.type === "state" && msg.check)).toBe(false);
  guest.ping();
  expect(guest.out.at(-1)?.type).toBe("pong");
});

it("keeps the deadline notice long enough for a concurrent HTTP check in either order", async () => {
  const { post, connect, host } = await setup(base + TEMP_FINISH_WINDOW + 1000);
  const director = await connect({ ...who(0), host });
  const guest = await connect(who(1));
  // Advance the clock without running the scheduled close first.
  vi.setSystemTime(base + 1001);
  const status = () => post({ ...who(1), op: "status" });
  const first = await status();
  expect(first.status).toBe(410);
  expect(await first.json()).toMatchObject({ code: "missed-start" });
  for (const peer of [director, guest]) expect(peer.out.at(-1)).toEqual({ type: "deleted", missedStart: true });
  expect(await (await status()).json()).toMatchObject({ code: "missed-start" });
  vi.setSystemTime(base + 30000);
  expect(await (await status()).json()).not.toHaveProperty("code");
});

it.each([-1000, 0, 1])("measures only a confirmed last start and closes once (offset %i ms)", async offset => {
  const events: LiveMeasure[] = [];
  const { post, host, ticket, auth, connect } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const id = director.view.round!.id;
  const cutoff = base + TEMP_START_WINDOW;
  const credentials = { ...who(0), host: key.nextHost };
  while (Date.now() < cutoff - 5000) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  const guests = [await connect(who(1)), await connect(who(2))];
  for (const guest of guests) {
    for (let i = 0; i < 3; i++) guest.ping();
    guest.receive({ type: "join", id, nickname: "部員" });
    guest.receive({ type: "ready", id });
  }
  await vi.advanceTimersByTimeAsync(5000 + offset);
  const started = await post({ ...credentials, id, op: "start" });
  expect(started.status).toBe(offset > 0 ? 410 : 200);
  if (offset > 0) {
    for (const peer of [director, ...guests]) expect(peer.out.at(-1)).toEqual({ type: "deleted", missedStart: true });
    expect(await started.json()).toMatchObject({ code: "missed-start" });
    expect(await (await post({ ...who(1), op: "status" })).json()).toMatchObject({ code: "missed-start" });
  }
  if (offset <= 0) {
    const deadline = cutoff + offset + TEMP_FINISH_WINDOW;
    while (Date.now() + 5000 < deadline) {
      for (const peer of [director, ...guests]) peer.ping();
      await vi.advanceTimersByTimeAsync(5000);
    }
    await vi.advanceTimersByTimeAsync(deadline - Date.now() - 1);
    expect((await post({ ...credentials, op: "history" })).status).toBe(200);
    expect(events.some(e => e.type === "close")).toBe(false);
    expect(events.filter(e => e.type === "reveal")).toMatchObject([{ seats: 2, missing: 2 }]);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect((await post({ ...credentials, op: "history" })).status).toBe(410);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(events.filter(e => e.type === "start")).toHaveLength(offset <= 0 ? 1 : 0);
  expect(events.filter(e => e.type === "reveal")).toHaveLength(offset <= 0 ? 1 : 0);
  expect(events.filter(e => e.type === "close")).toMatchObject([{ games: offset <= 0 ? 1 : 0, ready: true }]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["unclean", "expired", "expired-unclean", "duplicate", "clean"])("counts an authenticated temporary disconnect once (%s)", async mode => {
  const events: LiveMeasure[] = [];
  const { connect } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const peer = await connect(who(1));
  if (mode.startsWith("expired")) vi.setSystemTime(base + 11_000);
  if (mode === "duplicate") peer.peer.events.get("error")?.({ data: "" });
  peer.close(mode.endsWith("unclean") ? 1005 : 1000, "test");
  await Promise.resolve();
  await connect(who(1));
  await Promise.resolve();
  expect(events.filter(e => e.type === "quality")).toMatchObject(mode === "clean" ? [] :
    [{ reason: "cut", count: 1 }, { reason: "back", count: 1 }]);
});

it.each([30_000, 30_001])("matches temporary reconnection %i ms after the original expiry across midnight", async delta => {
  const expiry = Date.parse("2026-12-21T23:59:59.900+09:00");
  vi.setSystemTime(expiry - 10_000);
  const events: LiveMeasure[] = [];
  const { post, connect } = await setup(expiry + TEMP_LIFETIME, async (_, batch) => { events.push(...batch); });
  await connect(who(1));
  vi.setSystemTime(expiry + 200);
  await post({ ...who(1), op: "status" });
  vi.setSystemTime(expiry + delta);
  await connect(who(1));
  await Promise.resolve();
  expect(events.filter(e => e.type === "quality")).toMatchObject([
    { day: dayAt(expiry), reason: "cut", count: 1 },
    ...(delta <= 30_000 ? [{ day: dayAt(expiry + delta), reason: "back", count: 1 }] : []),
  ]);
});

it("excludes a cancelled reservation and unauthenticated disconnects, including at an observation boundary", async () => {
  const events: LiveMeasure[] = [];
  const { post, auth } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  await vi.advanceTimersByTimeAsync(30_001);
  const socket = await auth(crypto.randomUUID());
  expect(socket.code).toBe(4001);
  await post({ op: "cancel", lease: "local" });
  await vi.advanceTimersByTimeAsync(TEMP_LIFETIME);
  expect(events).toEqual([]);
});

it("counts a refused team place only once, with no name or team in the metric", async () => {
  const events: LiveMeasure[] = [];
  const { connect } = await setup(undefined, async (_, batch) => { events.push(...batch); }, undefined,
    { mode: "wins", teamSize: 2, signupMinutes: 5 });
  const members = await Promise.all([1, 2, 3].map(i => connect(who(i))));
  const id = members[0].view.round!.id;
  members[0].receive({ type: "join", id, nickname: "選手1" });
  for (const [i, member] of members.entries()) member.receive({ type: "join", id, team: "blue", nickname: "選手" + i });
  members[2].receive({ type: "join", id, team: "white", nickname: "選手2" });
  await vi.advanceTimersByTimeAsync(0);
  const quality = events.filter(e => e.type === "quality");
  expect(quality).toMatchObject([{ reason: "full", count: 1 }]);
  expect(JSON.stringify(quality)).not.toMatch(/選手|blue|white/);
  expect(members[2].view.round?.count).toBe(3);
});

it("counts full only when an authenticated manual join is refused", async () => {
  const events: LiveMeasure[] = [];
  const { connect } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  for (let i = 0; i <= 20; i++) {
    const guest = await connect(who(i));
    guest.receive({ type: "join", id: guest.view.round!.id, nickname: "参加" + i });
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(events.filter(e => e.type === "invite")).toHaveLength(20);
  expect(events.filter(e => e.type === "quality")).toMatchObject([{ reason: "full", count: 1 }]);
});

it("reports the guest tab limit for unclaimed tickets without counting a same-page retry twice", async () => {
  const events: LiveMeasure[] = [];
  const { post, ticket } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  for (let i = 1; i <= 4; i++) await ticket({ ...who(1), tab: who(i).tab });
  await ticket(who(1));
  const fifth = await post({ op: "ticket", ...who(1), tab: who(5).tab });
  expect(fifth.status).toBe(429);
  expect(await fifth.json()).toMatchObject({ code: "tabs" });
  await ticket(who(2));
  await vi.advanceTimersByTimeAsync(0);
  expect(events.filter(e => e.type === "quality")).toMatchObject([{ reason: "tabs", count: 1 }]);
});

it("distinguishes excess handshakes from ticket congestion without counting either as a lost player", async () => {
  const events: LiveMeasure[] = [];
  const { waiting, ticket, post } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const oldest = await waiting();
  for (let i = 1; i <= 32; i++) await waiting();
  expect(oldest.code).toBe(LIVE_BUSY);
  for (let i = 1; i <= 79; i++) await ticket(who(i));
  const denied = await post({ op: "ticket", ...who(80) });
  expect(denied.status).toBe(429);
  expect(await denied.json()).toMatchObject({ code: "busy" });
  await vi.advanceTimersByTimeAsync(0);
  expect(events.filter(e => e.type === "quality")).toMatchObject([
    { reason: "socket", count: 1 }, { reason: "ticket", count: 1 },
  ]);
});

it("reports a stale join against the new lobby without applying the draft name", async () => {
  const { post, host, connect, ticket, auth } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const player = await connect(who(1));
  const old = player.view.round!.id;
  expect((await post({ ...who(0), host: key.nextHost, op: "pack", id: old, packId: TEMP_PACKS[1].id })).ok).toBe(true);
  const id = director.view.round!.id;
  expect(id).not.toBe(old);
  player.receive({ type: "join", id: old, nickname: "部員" });
  expect(player.out.at(-2)).toMatchObject({ type: "state", view: { round: { id, count: 0 } } });
  expect(player.view.nickname).toBeUndefined();
  expect(player.out.at(-1)).toMatchObject({ type: "error", id, requestedId: old, version: player.view.version,
    op: "join", phase: "lobby", message: expect.stringContaining("回と問題集を確認") });
  player.receive({ type: "join", id, nickname: "部員" });
  expect(player.view.round).toMatchObject({ id, seat: "here" });
});

it("does not transfer a replacement seat with an old or missing seat version", async () => {
  const { connect } = await setup();
  const player = await connect(who(1));
  const other = await connect({ ...who(1), tab: who(3).tab });
  const id = player.view.round!.id;
  player.receive({ type: "join", id, nickname: "🦀".repeat(24) });
  const first = other.view.round!.seatVersion;
  expect(first).toBeGreaterThan(0);
  player.receive({ type: "leave", id, seatVersion: first });
  player.receive({ type: "join", id });
  const second = other.view.round!.seatVersion;
  expect(first).not.toBe(second);
  for (let i = 0; i < 3; i++) player.ping();
  player.receive({ type: "ready", id });
  for (const seatVersion of [first, undefined]) {
    other.receive({ type: "transfer", id, seatVersion });
    expect(player.view.round).toMatchObject({ seat: "here", seatVersion: second, ready: true });
    expect(other.view.round).toMatchObject({ seat: "elsewhere", seatVersion: second, count: 1 });
  }
  other.receive({ type: "transfer", id, seatVersion: second });
  expect(other.view.round).toMatchObject({ seat: "here", ready: false, count: 1 });
});

it("renews only a live room, retries a transient failure and stops on close", async () => {
  const { post, host, ticket, auth, release } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  release.mockRejectedValueOnce(new Error("offline"));
  for (let i = 1; i <= 65; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    if (i === 23) expect(release).not.toHaveBeenCalled();
    if (i === 24) expect(release).toHaveBeenCalledOnce();
    if (i === 27) expect(release).toHaveBeenCalledTimes(2);
  }
  expect(director.readyState).toBe(1);
  expect(release).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", renew: true }),
  });
  expect((await post({ ...who(0), host: key.nextHost, op: "close", id: director.view.round!.id })).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(300000);
  expect(release).toHaveBeenCalledTimes(4);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("uses the shorter quota deadline and consumes renewal and release bodies", async () => {
  const { host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  const grant = Response.json({ ok: true, validUntil: base + 170000 });
  const returned = Response.json({ ok: true });
  release.mockResolvedValueOnce(grant).mockResolvedValueOnce(returned);
  for (let i = 1; i < 34; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  expect(grant.bodyUsed).toBe(true);
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.code).toBe(4004);
  expect(release).toHaveBeenCalledTimes(2);
  expect(returned.bodyUsed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("ignores an older, delayed grant and retries malformed or incomplete renewal replies", async () => {
  const { host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  let deliver!: (result: Response) => void;
  release.mockImplementationOnce(() => new Promise<Response>(resolve => { deliver = resolve; }))
    .mockResolvedValueOnce(new Response("not json"))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false, validUntil: base + 240000 }))
    .mockResolvedValueOnce(Response.json({ ok: true, validUntil: base + 285000 }));
  const delayed = Response.json({ ok: true, validUntil: base + 230000 });
  for (let i = 1; i < 57; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    if (i === 37) deliver(delayed);
  }
  expect(delayed.bodyUsed).toBe(true);
  expect(release).toHaveBeenCalledTimes(5);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(director.code).toBe(4004);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([409, 503])("never serves a room after its slot is lost (renewal %i)", async status => {
  const { post, host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  const replies: Response[] = [];
  release.mockImplementation(async () => {
    const response = Response.json({ ok: false }, { status });
    replies.push(response);
    return response;
  });
  const stop = status === 409 ? 120000 : 300000;
  for (let t = 5000; t < stop; t += 5000) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.code).toBe(4004);
  expect((await post({ op: "status", ...who(1) })).status).toBe(410);
  if (status === 409) expect(release).toHaveBeenCalledOnce();
  expect(replies.length).toBeGreaterThan(0);
  expect(replies.every(response => response.bodyUsed)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("replaces the same spectator at capacity without admitting an extra spectator", async () => {
  const events: LiveMeasure[] = [];
  const { host, connect } = await setup(undefined, async (_, batch) => { events.push(...batch); });
  const first = await connect(who(1));
  for (let i = 2; i <= 59; i++) expect((await connect(who(i))).readyState).toBe(1);
  const director = await connect({ ...who(0), host });
  expect(director.view.owner).toBe(true);
  expect((await connect(who(60))).code).toBe(LIVE_BUSY);
  expect(first.readyState).toBe(1);
  const replacement = await connect(who(1));
  expect(first.code).toBe(4002);
  expect(replacement.view.owner).toBe(false);
  expect(replacement.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(events.filter(e => e.type === "quality")).toMatchObject([{ reason: "socket", count: 1 }]);
  expect((await connect(who(60))).reason).toBe("busy");
  expect(director.readyState).toBe(1);
});

it("rotates on authentication, rejects stale and copied host tickets and recovers pending credentials", async () => {
  const { host, auth, ticket, post } = await setup();
  const token = await ticket({ ...who(0), host });
  const stranger = await ticket({ ...who(1), host });
  expect(stranger.nextHost).toBeUndefined();
  const other = await ticket({ ...who(0), tab: who(1).tab, host });
  const director = await auth(token.ticket);
  expect(director.view.owner).toBe(true);
  expect((await auth(token.ticket)).code).toBe(4001);
  expect((await auth(other.ticket)).code).toBe(4001);
  const credentials = { ...who(0), host: token.nextHost };
  const copy = await post({ op: "ticket", ...credentials, tab: who(3).tab });
  expect(copy.status).toBe(429);
  expect(await copy.json()).toMatchObject({ code: "tabs" });
  expect(director.readyState).toBe(1);
  expect(await (await post({ op: "history", ...credentials })).json()).toEqual({ results: [] });
  expect((await post({ op: "history", ...credentials, tab: who(3).tab })).status).toBe(403);
  await vi.advanceTimersByTimeAsync(10000);
  expect(director.code).toBe(4001);
  expect(await (await post({ op: "status", ...credentials })).json()).toMatchObject({ view: { owner: false } });
  const expired = await post({ op: "history", ...credentials });
  expect(expired.status).toBe(403);
  expect(await expired.json()).toMatchObject({ code: "host-recheck" });
  expect(await (await post({ op: "history", ...who(0) })).json()).toEqual({ results: [] });
  expect((await post({ op: "close", ...credentials, id: director.view.round!.id })).status).toBe(403);
  const retry = await ticket({ ...who(0), host, pending: token.nextHost });
  expect(retry.usedPending).toBe(true);
  expect((await auth(retry.ticket)).view.owner).toBe(true);
  expect((await post({ op: "history", ...credentials })).status).toBe(403);
  expect((await post({ op: "history", ...credentials, pending: retry.nextHost })).status).toBe(200);
});

it.each(["direct", "remove", "transfer", "transfer back"] as const)("separates hosting and playing after a tab takeover (%s)", async mode => {
  const { host, connect, ticket, auth, post } = await setup();
  const first = await ticket({ ...who(0), host });
  const director = await auth(first.ticket);
  const id = director.view.round!.id;
  const players = [director, await connect(who(1)), await connect(who(2))];
  for (const [index, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + index });
    player.receive({ type: "ready", id });
  }
  expect(director.view.round).toMatchObject({ canStart: true, readyCount: 3 });
  const next = { ...who(0), tab: who(3).tab };
  expect((await post({ ...next, op: "ticket", host: first.nextHost })).status).toBe(429);
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    for (const player of players.slice(1)) player.ping();
  }
  expect(director.code).toBe(4001);
  const second = await ticket({ ...next, host: first.nextHost });
  const replacement = await auth(second.ticket);
  const start = () => post({ ...next, op: "start", host: second.nextHost, id });
  expect(replacement.view).toMatchObject({ owner: true, nickname: "部員0", round: {
    count: 3, readyCount: 2, seat: "elsewhere", canStart: false,
  } });
  const former = await connect({ ...who(0), host: first.nextHost });
  former.ping();
  expect(former.view).toMatchObject({ owner: false, round: { seat: "here", ready: false } });
  expect(former.view.temporary?.hostingElsewhere).toBe(true);
  expect(replacement.view.round).toMatchObject({ readyCount: 2, canStart: false });
  expect((await start()).status).toBe(409);
  if (mode === "direct") {
    for (let i = 0; i < 2; i++) {
      for (const player of [replacement, former, ...players.slice(1)]) player.ping();
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(replacement.view.round).toMatchObject({ count: 2, seat: null, canStart: true });
  }
  if (mode === "remove") {
    const seatVersion = former.view.round!.seatVersion;
    expect((await post({ ...next, op: "remove", host: second.nextHost, id, seatVersion })).status).toBe(200);
    expect(replacement.view.round).toMatchObject({ seat: null, count: 2, canStart: true });
  }
  if (mode === "direct" || mode === "remove") {
    expect((await start()).status).toBe(200);
    expect(replacement.view.round).toMatchObject({ kind: "game", canPlay: false, participant: false, count: 2 });
    return;
  }
  replacement.receive({ type: "transfer", id, seatVersion: replacement.view.round!.seatVersion });
  expect(replacement.view.round).toMatchObject({ seat: "here", ready: false, canStart: false });
  expect((await start()).status).toBe(409);
  if (mode === "transfer back") {
    former.receive({ type: "transfer", id, seatVersion: former.view.round!.seatVersion });
    expect(replacement.view.round).toMatchObject({ seat: "here", ready: false, canStart: false });
    expect(former.out.some(m => m.type === "error" && m.op === "transfer")).toBe(true);
    expect((await start()).status).toBe(409);
  }
  for (let i = 0; i < 3; i++) replacement.ping();
  replacement.receive({ type: "ready", id });
  expect(replacement.view.round).toMatchObject({ count: 3, readyCount: 3, canStart: true });
  expect((await start()).status).toBe(200);
  expect(replacement.view.round).toMatchObject({ kind: "game", canPlay: true, count: 3 });
});

it("counts host absence from the last ping when the client closes before the heartbeat timeout", async () => {
  const { host, ticket, auth, post, release } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  await vi.advanceTimersByTimeAsync(4000);
  director.ping();
  await vi.advanceTimersByTimeAsync(3000);
  director.close(1000, "left");
  expect(director.peer.closeEvents).toBe(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(director.peer.closeEvents).toBe(1);
  const status = () => post({ op: "status", ...who(0), host: key.nextHost });
  expect(await (await status()).json()).toMatchObject({ view: { owner: false } });
  await vi.advanceTimersByTimeAsync(116999);
  expect((await status()).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect((await status()).status).toBe(410);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("updates an already connected copy, replaces a seat without a delayed eviction and releases it after silence", async () => {
  const { host, connect } = await setup();
  const director = await connect({ ...who(0), host });
  const player = await connect(who(1));
  const copy = await connect({ ...who(1), tab: who(2).tab });
  const id = director.view.round!.id;
  player.receive({ type: "join", id, nickname: "太郎" });
  expect(copy.view).toMatchObject({ nickname: "太郎", round: { seat: "elsewhere" } });
  player.closeDelay = 100;
  const replacement = await connect(who(1));
  expect(player.code).toBe(4002);
  for (let i = 0; i < 3; i++) replacement.ping();
  replacement.receive({ type: "ready", id });
  expect(director.view.round).toMatchObject({ readyCount: 1 });
  expect(player.peer.closeEvents).toBe(0);
  await vi.advanceTimersByTimeAsync(100);
  expect(player.peer.closeEvents).toBe(1);
  expect(director.view.round).toMatchObject({ count: 1, readyCount: 1 });
  expect(replacement.view.round).toMatchObject({ seat: "here", ready: true });
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    replacement.ping();
  }
  expect(replacement.view.round).toMatchObject({ count: 1, seat: "here", ready: true });
  replacement.receive({ type: "leave", id, seatVersion: replacement.view.round!.seatVersion });
  expect(director.view.round?.count).toBe(0);
  replacement.receive({ type: "join", id });
  replacement.receive({ type: "ready", id });
  expect(director.view.round).toMatchObject({ readyCount: 1 });
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  expect(replacement.code).toBe(4001);
  expect(director.view.round).toMatchObject({ count: 1, readyCount: 0 });
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.view.round?.count).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.view.round?.count).toBe(0);
});

it.each([2, 3])("shows progress only to the host and roster at three or more players (count %i)", async count => {
  const { host, connect, auth, ticket, post } = await setup();
  const key = await ticket({ ...who(0), host });
  const admin = await auth(key.ticket);
  const viewer = await connect(who(10));
  const id = admin.view.round!.id;
  const players = await Promise.all(Array.from({ length: count }, (_, n) => connect(who(n + 1))));
  for (const [n, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + n });
    player.receive({ type: "ready", id });
  }
  expect((await post({ op: "start", id, ...who(0), host: key.nextHost })).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  players[0].receive({ type: "progress", id, seq: 1, correctKeys: 15 });
  for (const peer of [admin, ...players]) {
    expect(peer.out.filter(m => m.type === "total").map(m => m.total)).toEqual(count === 3 ? [10] : []);
  }
  expect(viewer.out.some(m => m.type === "total")).toBe(false);
});

it.each(["manual", "expiry", "shortened", "after reveal"] as const)("keeps the last reveal and closes all sockets on time (%s)", async mode => {
  const expiresAt = base + 360000;
  const cutoff = expiresAt - 120000;
  const closesAt = mode === "after reveal" ? cutoff + 5000 : mode === "shortened" ? cutoff + 60000 : expiresAt;
  const { host, connect, auth, ticket, post, release } = await setup(expiresAt);
  const key = await ticket({ ...who(0), host });
  const admin = await auth(key.ticket);
  const id = admin.view.round!.id;
  expect(admin.view.temporary).toMatchObject({ expiresAt, closesAt: cutoff });
  while (Date.now() < closesAt - 120000) {
    await vi.advanceTimersByTimeAsync(5000);
    admin.ping();
  }
  // One renewal now covers the remainder of the invite.
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", renew: true }),
  });
  release.mockClear();
  const players = await Promise.all([1, 2].map(n => connect(who(n))));
  const waiting = await connect(who(3));
  waiting.receive({ type: "join", id, nickname: "準備中" });
  const everyone = [admin, ...players, waiting];
  for (const [n, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + n });
    player.receive({ type: "ready", id });
  }
  const credentials = { ...who(0), host: key.nextHost };
  expect(Date.now()).toBe(closesAt - 120000);
  expect((await post({ op: "start", id, ...credentials })).status).toBe(200);
  const credentialLimit = mode === "after reveal" ? expiresAt : closesAt;
  for (const peer of everyone) expect(peer.view.temporary).toMatchObject({ expiresAt: credentialLimit, closesAt });
  expect((await post({ op: "close", id, ...credentials })).status).toBe(409);
  const waitUntil = async (at: number) => {
    while (Date.now() < at) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, at - Date.now()));
      for (const peer of everyone) peer.ping();
    }
  };
  await waitUntil(Date.now() + 70000);
  if (mode === "after reveal") {
    // A rematch could still change the close time until this exact tick.
    await waitUntil(cutoff);
    expect(admin.view.round).toMatchObject({ kind: "lobby", expiresAt: cutoff });
    expect(admin.view.temporary).toMatchObject({ expiresAt, closesAt });
    await vi.advanceTimersByTimeAsync(1);
  }
  for (const peer of everyone) expect(peer.view.temporary).toMatchObject({ expiresAt: closesAt, closesAt });
  expect(admin.view.round).toBeNull();
  expect(admin.view.result?.id).toBe(id);
  expect(admin.view.temporary?.hasHistory).toBe(true);
  for (const player of players) {
    expect(player.view.temporary?.hasHistory).toBe(true);
    expect(player.view.temporary?.best).toBeUndefined();
  }
  expect(waiting.view).toMatchObject({ nickname: "準備中", round: null, temporary: { hasHistory: false } });
  expect(await (await post({ op: "history", ...who(3) })).json()).toEqual({ results: [] });
  expect(await (await post({ op: "history", ...who(1) })).json()).toMatchObject({ results: [{ id }] });
  expect(await ticket(who(5))).toMatchObject({ now: Date.now(), expiresAt: closesAt });
  if (mode === "manual") {
    expect((await post({ op: "close", ...credentials })).status).toBe(200);
  } else {
    await waitUntil(closesAt - 1);
    expect(Date.now()).toBe(closesAt - 1);
    expect(await (await post({ op: "history", ...who(1) })).json()).toMatchObject({ results: [{ id }] });
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  }
  for (const peer of everyone) {
    expect(peer.out.at(-1)).toEqual({ type: "deleted" });
    expect(peer.code).toBe(4004);
  }
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
  expect((await post({ op: "history", ...credentials })).status).toBe(410);
  expect((await post({ op: "history", ...who(1) })).status).toBe(410);
});
