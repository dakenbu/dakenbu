import {
  LIVE_AFTER_COLLECTION, LIVE_CAPACITY, LIVE_DURATION, LIVE_GRACE, LIVE_HEARTBEAT, LIVE_LEAD, LIVE_RETENTION,
  type LiveAction, type LivePack, type LiveReceipt, type LiveResult, type LiveView,
} from "../../shared/room-live";
import type { Series } from "./metrics";
import type { WordPlayLog } from "../../shared/types";
import { drawOrder, scoreRound, type LiveScore } from "./scoring";

export interface Viewer {
  owner: boolean;
  session?: { key: string; expires: number };
  member?: { id: string; nickname: string };
  tab: string;
}

interface Seat {
  memberId: string;
  seatVersion: number;
  name: string;
  tab: string;
  owner: boolean;
  lastSeen: number;
  unreadySince: number | null;
}

interface Player {
  memberId: string;
  seatVersion: number;
  name: string;
  tab: string;
  receipt?: LiveReceipt;
  score?: LiveScore;
}

interface Round {
  id: string;
  number: number;
  packId: string;
  title: string;
  saveHistory?: boolean;
}

interface Lobby extends Round {
  kind: "lobby";
  expiresAt: number;
  ownerUntil: number;
  seats: Seat[];
}

export interface Game extends Round {
  kind: "game";
  measuredStart?: true;
  startsAt: number;
  endsAt: number;
  order: number[];
  players: Player[];
  collecting: boolean;
  revealAt?: number;
}

export interface FinishedRound extends Round {
  revealedAt: number;
  players: Pick<Player, "memberId" | "name" | "receipt" | "score">[];
}

interface Result extends FinishedRound {
  ownerSeen?: number;
  players: Player[];
  reopen: boolean;
  retry?: { at: number; attempts: number };
}

export interface RoomState {
  version: number;
  series?: Series;
  // A known interruption is not an unplayed recruitment. No previous
  // timestamps or player details are needed to flag the unmeasured end.
  interruptedSeries?: "waiting" | "played";
  round?: Lobby | Game;
  result?: Result;
}

const OWNER_TIMEOUT = 120_000;
const SEAT_TIMEOUT = 30_000;
const LOST_AFTER = LIVE_HEARTBEAT * 2;
export const MIN_REVEAL_DELAY = 2000;
export const AFTER_COLLECTION = LIVE_AFTER_COLLECTION;
export const FULL = "今回は満員です。";
const OLD_ROUND = "受付状況が変わりました。最新の画面をご確認ください。";
const WRONG_TAB = "参加したタブに戻ってください。";
const ready = (seat: Seat) => seat.unreadySince === null;

export function canStart(lobby: Lobby) {
  return lobby.seats.filter(ready).length >= 2 && !lobby.seats.some(s => s.owner && !ready(s));
}

export function openLobby(state: RoomState, pack: LivePack, now: number, {
  ownerSeen = now, saveHistory = false, expiresAt = now + LIVE_RETENTION,
}: { ownerSeen?: number; saveHistory?: boolean; expiresAt?: number } = {}) {
  if (state.round || pack.words.length < 2) return OLD_ROUND;
  const number = state.result?.packId === pack.id ? state.result.number + 1 : 1;
  state.round = {
    kind: "lobby", id: crypto.randomUUID(), number, packId: pack.id, title: pack.title,
    seats: [], expiresAt, ownerUntil: ownerSeen + OWNER_TIMEOUT, saveHistory,
  };
  if (state.result) {
    state.result.reopen = false;
    delete state.result.retry;
  }
  state.version++;
}

export function closeLobby(state: RoomState, id: string) {
  if (state.round?.kind !== "lobby" || id !== state.round.id) return OLD_ROUND;
  delete state.round;
  delete state.result;
  state.version++;
}

export function heartbeat(state: RoomState, viewer: Viewer, now: number) {
  const lobby = state.round;
  // Remember contact during the gap between reveal and rematch. The socket
  // may be gone by the time the next pack has finished loading.
  if (viewer.owner && !lobby && state.result?.reopen) state.result.ownerSeen = now;
  if (lobby?.kind !== "lobby") return;
  if (viewer.owner) lobby.ownerUntil = now + OWNER_TIMEOUT;
  const seat = lobby.seats.find(s => s.memberId === viewer.member?.id && s.tab === viewer.tab);
  if (seat) seat.lastSeen = now;
  return viewer.owner || !!seat;
}

function markAway(state: RoomState, seat: Seat, now: number) {
  if (ready(seat)) {
    seat.unreadySince = now;
    state.version++;
  }
}

export function disconnected(state: RoomState, viewer: Viewer, now: number, lastOwner: boolean) {
  const lobby = state.round;
  if (lobby?.kind !== "lobby") return;
  if (viewer.owner && lastOwner) lobby.ownerUntil = now + OWNER_TIMEOUT;
  const seat = lobby.seats.find(s => s.memberId === viewer.member?.id && s.tab === viewer.tab);
  if (seat) markAway(state, seat, now);
}

export function action(state: RoomState, id: string, viewer: Viewer, op: LiveAction, now: number, seatVersion?: number) {
  const round = state.round;
  if (!round || id !== round.id || !viewer.member) return OLD_ROUND;
  if (round.kind === "game") {
    if (op !== "leave") return OLD_ROUND;
    // A delayed cancellation is harmless once the keyboard has closed.
    // Never change a receipt or shorten the collection window after E.
    if (now >= round.endsAt) return;
    const player = round.players.find(p => p.memberId === viewer.member?.id);
    if (!player) return;
    if (player.tab !== viewer.tab) return WRONG_TAB;
    if (player.seatVersion !== seatVersion) return;
    if (!player.receipt) {
      player.receipt = "withdrawn";
      state.version++;
    }
    return;
  }

  const seat = round.seats.find(s => s.memberId === viewer.member?.id);
  if (op === "join" || op === "transfer") {
    if (seat?.tab === viewer.tab) return;
    if (seat) {
      if (op !== "transfer") return WRONG_TAB;
      seat.tab = viewer.tab;
      seat.owner = viewer.owner;
      seat.seatVersion = state.version + 1;
      seat.unreadySince = seat.lastSeen = now;
    } else {
      if (op === "transfer") return OLD_ROUND;
      if (round.seats.length >= LIVE_CAPACITY) return FULL;
      round.seats.push({
        memberId: viewer.member.id, name: viewer.member.nickname, owner: viewer.owner,
        tab: viewer.tab, seatVersion: state.version + 1, lastSeen: now, unreadySince: now,
      });
    }
    state.version++;
    return;
  }
  if (!seat && op === "leave") return;
  if (!seat || seat.tab !== viewer.tab) return WRONG_TAB;
  if (op === "leave") {
    // A previous HTTP cancellation can arrive after this tab has rejoined.
    if (seat.seatVersion !== seatVersion) return;
    round.seats.splice(round.seats.indexOf(seat), 1);
    state.version++;
  } else if (op === "away") {
    markAway(state, seat, now);
  } else if (op === "ready" && !ready(seat)) {
    seat.unreadySince = null;
    seat.lastSeen = now;
    state.version++;
  }
}

export function labels(seats: { name: string }[]) {
  // Reserve literal nicknames first. Keep the final waiting-list labels even
  // when someone with the same name misses the ready cut-off.
  const reserved = new Set(seats.map(s => s.name));
  return seats.map(({ name }) => {
    if (seats.filter(s => s.name === name).length === 1) return name;
    let suffix = 1;
    while (reserved.has(`${name}（${suffix}）`)) suffix++;
    const label = `${name}（${suffix}）`;
    reserved.add(label);
    return label;
  });
}

function info(round: Round) {
  const { id, number, packId, title, saveHistory } = round;
  return { id, number, packId, title, saveHistory };
}

// A performance and the right to read a round outlive the playing tab.
// Keep neither the page's submission secret nor the lobby connection data.
export function finishedRound(result: FinishedRound): FinishedRound {
  return {
    ...info(result), revealedAt: result.revealedAt,
    players: result.players.map(({ memberId, name, score, receipt }) => ({
      memberId, name: score ? name : "", score, receipt,
    })),
  };
}

export function startRound(state: RoomState, id: string, pack: LivePack, now: number, lead = LIVE_LEAD) {
  const lobby = state.round;
  if (lobby?.kind !== "lobby" || id !== lobby.id) return OLD_ROUND;
  if (!canStart(lobby)) return "準備状況が変わりました。一覧を確認してからスタートしてください。";
  const names = labels(lobby.seats);
  const players = lobby.seats.flatMap((seat, i) => ready(seat)
    ? [{ memberId: seat.memberId, seatVersion: seat.seatVersion, tab: seat.tab, name: names[i] }] : []);
  const startsAt = now + lead;
  state.round = {
    ...info(lobby), kind: "game", startsAt, endsAt: startsAt + LIVE_DURATION,
    order: drawOrder(pack), players, collecting: false,
  };
  delete state.result;
  state.version++;
}

// Shared by ordinary rounds and tournament games. An unresolved
// authorization must be settled before the tournament calls this function.
export function roundRevealAt(endsAt: number, receipts: (LiveReceipt | undefined)[], now: number) {
  if (now < endsAt) return;
  const deadline = endsAt + LIVE_GRACE;
  if (receipts.every(Boolean) || now >= deadline) {
    // A full roster of withdrawals can settle before the keyboard closes.
    const end = receipts.every(receipt => receipt === "withdrawn") ? endsAt : Math.min(now, deadline);
    return Math.max(endsAt + MIN_REVEAL_DELAY, end + AFTER_COLLECTION);
  }
}

function settle(game: Game, now: number) {
  if (game.revealAt || now < game.endsAt) return;
  game.revealAt = roundRevealAt(game.endsAt, game.players.map(p => p.receipt), now);
}

export function scoreSubmission(pack: LivePack, order: number[], logs: WordPlayLog[]) {
  const score = scoreRound(pack, order, logs);
  if (!score) return null;
  return score.correctKeys > 0 ? { receipt: "accepted" as const, score } : { receipt: "empty" as const };
}

export function submit(state: RoomState, id: string, viewer: Viewer, pack: LivePack | undefined,
  logs: WordPlayLog[], now: number): { receipt: LiveReceipt } | { error: string; status: number } {
  const game = state.round?.kind === "game" && state.round.id === id ? state.round : undefined;
  const round = game ?? (state.result?.id === id ? state.result : undefined);
  const player = round?.players.find(p => p.memberId === viewer.member?.id);
  if (!player || player.tab !== viewer.tab) return { error: WRONG_TAB, status: 403 };
  if (player.receipt) return { receipt: player.receipt };
  if (!game || !pack || now >= game.endsAt + LIVE_GRACE) return { error: "集計を締め切りました。", status: 410 };
  if (now < game.endsAt) return { error: "まだ練習中です。", status: 425 };
  const validated = scoreSubmission(pack, game.order, logs);
  if (!validated) return { error: "お題と打鍵の記録が一致しません。", status: 400 };
  player.receipt = validated.receipt;
  if (validated.score) player.score = validated.score;
  settle(game, now);
  state.version++;
  return { receipt: player.receipt };
}

// All entry points advance the same absolute deadlines before handling an event.
// Replaying a late alarm cannot extend a seat, reopen the cutoff or move a result.
export function advance(state: RoomState, now: number, onReveal?: (result: FinishedRound, game: Game) => void) {
  const round = state.round;
  if (round?.kind === "lobby") {
    if (now >= Math.min(round.expiresAt, round.ownerUntil)) {
      closeLobby(state, round.id);
      return;
    }
    for (const seat of round.seats) {
      if (now >= seat.lastSeen + LOST_AFTER) markAway(state, seat, seat.lastSeen + LOST_AFTER);
    }
    const kept = round.seats.filter(s => s.unreadySince === null || now < s.unreadySince + SEAT_TIMEOUT);
    if (kept.length !== round.seats.length) {
      round.seats = kept;
      state.version++;
    }
  } else if (round && now >= round.endsAt) {
    const wasSettled = round.revealAt;
    settle(round, now);
    if (!round.collecting || wasSettled !== round.revealAt) {
      round.collecting = true;
      state.version++;
    }
    if (round.revealAt && now >= round.revealAt) {
      const result = { ...info(round), players: round.players, revealedAt: round.revealAt, reopen: true };
      // A delayed alarm can cross both deadlines. Archive before expiring the live view.
      onReveal?.(result, round);
      state.result = result;
      delete state.round;
      state.version++;
    }
  }
  if (state.result && now >= state.result.revealedAt + LIVE_RETENTION) {
    delete state.result;
    state.version++;
  }
}

export function nextDeadline(state: RoomState) {
  const round = state.round;
  let at = state.result ? state.result.revealedAt + LIVE_RETENTION : Infinity;
  if (state.result?.reopen && state.result.retry) at = Math.min(at, state.result.retry.at);
  if (round?.kind === "lobby") {
    at = Math.min(at, round.expiresAt, round.ownerUntil);
    for (const seat of round.seats) {
      at = Math.min(at, seat.unreadySince === null ? seat.lastSeen + LOST_AFTER : seat.unreadySince + SEAT_TIMEOUT);
    }
  } else if (round) {
    at = !round.collecting ? round.endsAt : round.revealAt ?? round.endsAt + LIVE_GRACE;
  }
  return at;
}

export function standings(result: FinishedRound, viewer: Viewer): LiveResult | undefined {
  const memberId = viewer.member?.id;
  const me = result.players.find(p => p.memberId === memberId);
  if (!me && !viewer.owner) return;
  const ranked = result.players.flatMap(p => p.score ? [{ ...p.score, name: p.name, me: p === me }] : [])
    .sort((a, b) => b.score - a.score);
  let rank = 0;
  const rows = ranked.map((row, i) => {
    if (row.score !== ranked[i - 1]?.score) rank = i + 1;
    return { ...row, rank };
  });
  return {
    ...info(result), count: result.players.length, rows, total: rows.reduce((sum, p) => sum + p.correctKeys, 0),
    participant: !!me, receipt: me?.receipt, revealedAt: result.revealedAt,
  };
}

// Construct an explicit per-viewer projection. No member IDs, tab secrets,
// individual progress or unpublished scores may escape through a broadcast.
export function viewFor(state: RoomState, viewer: Viewer, total = 0): LiveView {
  const { round, result } = state;
  const view: LiveView = {
    version: state.version, owner: viewer.owner, signedIn: !!viewer.session, nickname: viewer.member?.nickname,
    result: result && standings(result, viewer), reopening: result?.reopen, round: null,
  };
  if (round?.kind === "lobby") {
    const me = round.seats.find(s => s.memberId === viewer.member?.id);
    const names = labels(round.seats);
    view.round = {
      ...info(round), kind: "lobby", expiresAt: round.expiresAt, count: round.seats.length,
      readyCount: round.seats.filter(ready).length, ready: !!me && ready(me),
      canStart: viewer.owner && canStart(round), seat: me ? me.tab === viewer.tab ? "here" : "elsewhere" : null,
      seatVersion: me?.tab === viewer.tab ? me.seatVersion : undefined,
      roster: viewer.owner || me ? round.seats.map((s, i) => ({ name: names[i], ready: ready(s), me: s === me })) : undefined,
    };
  } else if (round) {
    const me = round.players.find(p => p.memberId === viewer.member?.id);
    const involved = !!me || viewer.owner;
    view.round = {
      ...info(round), kind: "game", count: round.players.length, startsAt: round.startsAt, endsAt: round.endsAt,
      participant: !!me, canPlay: me?.tab === viewer.tab && !me.receipt, receipt: me?.receipt,
      seatVersion: me?.tab === viewer.tab ? me.seatVersion : undefined,
      received: involved && round.collecting ? round.players.filter(p => p.receipt).length : undefined,
      revealAt: involved ? round.revealAt : undefined,
      total: involved && round.players.length >= 3 && !round.collecting ? total : undefined,
    };
  }
  return view;
}
