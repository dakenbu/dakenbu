import { EXCHANGE_TEAMS } from "../../../shared/exchange";
import { LIVE_MAX_KEYS } from "../../../shared/room-live";
import { z } from "zod";
import { fixedInquiry, fixedRelayActions } from "../fixed-relay-protocol";
import { liveWordLogs } from "../protocol";
import type { LiveCommand, LiveReply, LiveUp } from "../../../shared/tournament/live";
import { roomPhrase, validLiveName, validPhrase } from "../../../shared/temporary-entry";
import type { Identity } from "../../tournament/ports";

const id = z.uuid();
const positive = z.number().int().positive();
const match = { tournamentId: id, matchId: id };
const scope = { ...match, generation: positive };
const operation = { operationId: id };
const opening = { ...match, ...operation, generation: z.number().int().nonnegative(), controlProof: id };
const phase = z.enum(["lobby", "playing", "break", "published"]);
const screen = { screenProof: id };
const admission = { ...scope, ...screen, receipt: id };
const holder = { ...scope, controlGeneration: positive, controlProof: id };
const director = { ...holder, role: z.literal("director") };
const player = { ...scope, ...screen, role: z.literal("player"), seatNumber: positive, seatVersion: positive,
  returnProof: id, inputProof: id.optional() };
const passcode = z.string().max(256).transform(roomPhrase).refine(validPhrase).optional();
const link = z.string().length(73).refine(value => value.split(".").length === 2 &&
  value.split(".").every(part => id.safeParse(part).success));
const revision = { revision: positive };

// Explicitly list public commands. The caller cannot supply an identity,
// grant, session key, open time, notice, quota state or internal operation.
export const liveCommand = z.union([
  z.strictObject({ action: z.literal("open"), ...opening,
    tournamentVersion: positive, matchVersion: positive, passcode, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal("open-status"), ...opening }),
  z.strictObject({ action: z.enum(["takeover", "takeover-status"]), ...holder, ...operation }),
  z.strictObject({ action: z.literal("invite"), invite: link, ...screen }),
  z.strictObject({ action: z.enum(["exchange", "exchange-status"]), exchange: link, ...screen, ...operation }),
  z.strictObject({ action: z.literal("self"), ...director, ...screen }),
  z.strictObject({ action: z.literal("info"), ...admission }),
  z.strictObject({ action: z.literal("apply"), ...admission, ...operation, returnProof: id,
    noticeVersion: positive, accepted: z.literal(true), name: z.string().trim().refine(value => validLiveName(value) && !/\p{Cc}/u.test(value)),
    team: z.enum(EXCHANGE_TEAMS).optional(), leg: positive.max(10).optional(), passcode,
    affiliation: z.string().trim().refine(value => [...value].length <= 80 &&
      !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)).optional() }),
  z.strictObject({ action: z.literal("apply-status"), ...admission, ...operation, returnProof: id }),
  z.strictObject({ action: z.enum(["return", "return-status"]), ...scope, ...screen, ...operation,
    returnProof: id, nextReturnProof: id, inputProof: id.optional() }),
  z.strictObject({ action: z.literal("ticket"), ...director }),
  z.strictObject({ action: z.literal("ticket"), ...player }),
  z.strictObject({ action: z.literal("confirm"), ...director, ...revision }),
  z.strictObject({ action: z.literal("confirm"), ...player, ...revision, inputProof: id }),
  z.strictObject({ action: z.literal("remove"), ...director, ...revision, seatNumber: positive }),
  z.strictObject({ action: z.literal("start"), ...director, ...revision, ...operation }),
  z.strictObject({ action: z.enum(["abort", "retry"]), ...director, ...operation,
    choice: positive, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal("withdraw"), ...player, roundId: id, inputProof: id }),
  z.strictObject({ action: z.literal("scores"), ...player, ...operation, roundId: id, inputProof: id, wordLogs: liveWordLogs }),
  z.strictObject({ action: z.literal("close"), ...director, ...operation, revision:positive.optional(), phase }),
  z.strictObject({ action: z.literal("operation-status"), ...director, ...operation, operation: z.literal("start") }),
  z.strictObject({ action: z.literal("operation-status"), ...director, ...operation, operation: z.literal("close"), phase }),
  z.strictObject({ action: z.literal("operation-status"), ...director, ...operation,
    operation: z.enum(["abort", "retry"]), choice: positive }),
  z.strictObject({ action: z.literal("decline"), ...player, ...revision, confirmed:z.literal(true) }),
  z.strictObject({ action: z.literal("leave"), ...player }),
]) satisfies z.ZodType<LiveCommand>;

export type Command = z.infer<typeof liveCommand>;
export type Submission = Extract<Command, { action: "scores" | "withdraw" }>;
export const ARRIVAL = "X-Tournament-Arrival";
// This header is created only after Worker validation. The DO pins an
// in-flight request to the current input page before consuming its body.
export function arrivalOf({ action, generation, roundId, seatNumber }: Submission) {
  return { action, generation, roundId, seatNumber };
}
export type Arrival = ReturnType<typeof arrivalOf>;
export type RequestData = {
  command: Command;
  identity: Identity | null;
  bucket?: string;
};
export const liveUp = z.discriminatedUnion("type", [
  ...fixedRelayActions,
  fixedInquiry.extend({ query: z.int().positive().optional() }),
  z.strictObject({ type: z.literal("auth"), ticket: id }),
  z.strictObject({ type: z.literal("ping"), sent: z.number().finite() }),
  z.strictObject({ type: z.literal("sync"), syncId: z.int().positive().optional() }),
  z.strictObject({ type: z.literal("sample"), roundId:id, second:positive.max(59),
    correctKeys:z.int().min(0).max(LIVE_MAX_KEYS), missKeys:z.int().min(0).max(3000) }),
  z.strictObject({ type:z.literal("focus"), team:z.enum(EXCHANGE_TEAMS) }),
]) satisfies z.ZodType<LiveUp>;

export const deny = (reason = "invalid"): LiveReply => ({ status: "denied", reason });
export const pending = (retryMs = 1000): LiveReply => ({ status: "pending", retryMs });
export const closed: LiveReply = { status: "closed" };
export const ok: LiveReply = { status: "ok" };
export function reply(data: LiveReply) {
  return Response.json(data, { status: data.status === "denied" ? (data.reason === "throttled" ? 429 : 403)
    : data.status === "pending" ? 202 : 200, headers: { "Cache-Control": "no-store" } });
}
