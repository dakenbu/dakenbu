import { z } from "zod";
import { fixedRelayInputs } from "./fixed-relay-protocol";
import { EXCHANGE_TEAMS } from "../../shared/exchange";
import { validLiveName } from "../../shared/temporary-entry";
import { LIVE_BUSY, LIVE_CAPACITY, LIVE_HEARTBEAT, type LivePack, type LiveServerMessage, type LiveView } from "../../shared/room-live";
import type { RoomState, Viewer } from "./round";

const signals = [
  z.object({ type: z.literal("auth"), ticket: z.uuid() }),
  z.object({ type: z.literal("ping"), sent: z.number().nonnegative(), check: z.string().regex(/^[a-f0-9]{32}$/).optional() }),
  z.object({ type: z.literal("progress"), id: z.uuid(), seq: z.number().int(), correctKeys: z.number().int() }),
] as const;
const seating = z.object({ type: z.enum(["join", "transfer", "away", "ready"]), id: z.uuid(),
  team: z.enum(["blue", "white"]).optional(),
  seatVersion: z.number().int().positive().optional(),
  nickname: z.string().trim().refine(validLiveName).optional() });
const leave = z.object({ type: z.literal("leave"), id: z.uuid(), seatVersion: z.number().int().positive() });
export const socketInput = z.discriminatedUnion("type", [
  ...signals, seating.extend({ leg: z.never().optional() }), leave.extend({ missed: z.never().optional() }),
]);
export const temporarySocketInput = z.discriminatedUnion("type", [
  ...signals,
  ...fixedRelayInputs,
  seating.extend({ team: z.enum(EXCHANGE_TEAMS).optional(), leg: z.number().int().optional() }),
  leave.extend({ missed: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("relay-focus"), id: z.uuid(), team: z.enum(EXCHANGE_TEAMS) }),
  z.object({ type: z.literal("relay-progress"), id: z.uuid(), second: z.number().int(),
    correctKeys: z.number().int(), missKeys: z.number().int() }),
]);

export interface Ticket { key: string; viewer: Viewer; expires: number }
export interface Connection {
  viewer?: Viewer;
  expires: number;
  since: number;
  messages: number;
  pings: number;
  checkedAt?: number;
  checking?: { started: number; lastPing: number };
  retryLogin?: boolean;
  pack?: string;
  order?: string;
}

export function attached(ws: WebSocket): Connection {
  return ws.deserializeAttachment();
}

// Independent of the idle timeout. Pings alone cannot renew a login.
export function loginDeadline(data: Connection) {
  return data.viewer?.session
    ? Math.min(data.viewer.session.expires, (data.checkedAt ?? data.since) + LIVE_HEARTBEAT * 5)
    : Infinity;
}

export function send(ws: WebSocket, message: LiveServerMessage, data?: Connection) {
  try {
    if (ws.readyState !== WebSocket.OPEN) return;
    const payload = JSON.stringify(message);
    if (data?.viewer?.session && Date.now() >= Math.min(data.expires, loginDeadline(data))) return;
    ws.send(payload);
  } catch { /* A closing socket must not prevent delivery to the rest of the room. */ }
}

export function sendPack(ws: WebSocket, data: Connection, view: LiveView, state: RoomState, pack?: LivePack) {
  const { round, version, relay } = view;
  let changed = false;
  // A waiting player's pack belongs to the whole relay. Send the shuffled
  // order only to the page selected for the leg currently counting down.
  const waiting = relay?.me?.seat === "here" && relay.me.leg > relay.leg;
  if (pack && round && (round.kind === "lobby" ? round.seat === "here" : round.canPlay || waiting)) {
    const id = waiting ? relay.id : round.id;
    if (data.pack !== id) {
      send(ws, { type: "pack", id, version, words: pack.words }, data);
      data.pack = id;
      changed = true;
    }
    if (round.kind === "game" && round.canPlay && data.order !== round.id && state.round?.kind === "game") {
      send(ws, { type: "order", id: round.id, version, order: state.round.order }, data);
      data.order = round.id;
      changed = true;
    }
  } else if (data.pack || data.order) {
    // Rejoining the same lobby needs a fresh copy even on the same socket.
    delete data.pack;
    delete data.order;
    changed = true;
  }
  return changed;
}

export function close(ws: WebSocket, code: number, reason: string) {
  // Invalidate the attachment even if close delivery is delayed. A subsequent
  // close event for a superseded socket must not mark its replacement away.
  ws.serializeAttachment({ expires: 0, since: 0, messages: 0, pings: 0 } satisfies Connection);
  try { ws.close(code, reason); } catch { /* Already closed. */ }
}

export function makeHandshakeSpace(sockets: WebSocket[], now: number) {
  const waiting = sockets.filter(ws => ws.readyState === WebSocket.OPEN &&
    !attached(ws).viewer && attached(ws).expires > now);
  if (waiting.length >= 32) {
    const oldest = waiting.reduce((a, b) => attached(a).since <= attached(b).since ? a : b);
    close(oldest, LIVE_BUSY, "busy");
    return true;
  }
}

export function samePage(a: Viewer, b: Viewer) {
  return a.tab === b.tab && a.member?.id === b.member?.id && a.owner === b.owner;
}

export function connectionLimit(state: RoomState, viewer: Viewer, others: Viewer[], capacity: number, rosterSeat = false) {
  // Spectators cannot fill the slots needed by a full roster and its host.
  const round = state.round;
  const seats = round?.kind === "lobby" ? round.seats : round?.players;
  const priority = rosterSeat || viewer.owner || seats?.some(s => s.memberId === viewer.member?.id && s.tab === viewer.tab);
  if (others.length >= (priority ? capacity : capacity - LIVE_CAPACITY - 1)) return "busy";
  const same = others.filter(other => viewer.owner ? other.owner : other.member?.id === viewer.member?.id);
  return same.length >= (priority ? 5 : 4) ? "tabs" : null;
}
