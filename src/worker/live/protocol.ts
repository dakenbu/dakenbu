import { z } from "zod";
import type { CupConfig } from "../../shared/cup";
import type { ExchangeConfig } from "../../shared/exchange";
import { LIVE_DURATION, LIVE_MAX_KEYS, TEMP_PACKS } from "../../shared/room-live";

export const liveWordLogs = z.array(z.object({
  wordId: z.string().min(1).max(128),
  completedAtMs: z.number().int().min(0).max(LIVE_DURATION),
  correctKeys: z.number().int().min(0).max(LIVE_MAX_KEYS),
  missKeys: z.number().int().min(0).max(3000),
  completed: z.boolean(),
})).max(LIVE_MAX_KEYS + 1);

// Lost in-memory rooms stop renewing. Never let a stale lease tie up a
// creation slot for the entire lifetime of the invitation.
export const TEMP_LEASE_TTL = 5 * 60_000;
export type TournamentQuotaCommand =
  | { tournament: "reserve"; bucket: string }
  | { tournament: "confirm" | "status" | "renew" }
  | { tournament: "release"; pendingReservation?: boolean }
  | { tournament: "cap"; remainingMs: number };

export function quotaRequest(exports: Cloudflare.Exports, id: string, action?:
  { bucket: string; resolve?: true } | { confirm: true } | { renew: true } | { cancel: true } | TournamentQuotaCommand) {
  return exports.TemporaryQuota.getByName("global").fetch("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id, ...action }),
  });
}

export type DirectoryCommand =
  | { op: "assign"; id: string; assignment: string; expiresAt: number }
  | { op: "release"; assignment: string }
  | { op: "lookup"; code?: string; bucket: string; device: string }
  | { op: "accepted"; bucket: string; device: string; window: number };

export function directoryRequest(exports: Cloudflare.Exports, command: DirectoryCommand) {
  return exports.TemporaryDirectory.getByName("numbers").fetch("https://directory.internal/", {
    method: "POST", body: JSON.stringify(command),
  });
}

// Only for internal acknowledgements. The status is authoritative even if
// releasing the unused body fails. Never discard responses sent to browsers.
export async function statusOnly({ ok, status, body }: Response) {
  await body?.cancel().catch(() => undefined);
  return { ok, status };
}

export const presetChoice = z.object({
  packId: z.string().refine(id => TEMP_PACKS.some(pack => pack.id === id)),
});

export const temporarySecret = z.string().regex(/^[0-9a-f]{32}$/);
const guest = z.object({
  tab: temporarySecret,
  guest: temporarySecret,
  host: z.uuid().optional(),
  pending: z.uuid().optional(),
});
const round = guest.extend({ id: z.uuid() });
const revision = z.number().int().positive();
const temporaryLeave = round.extend({
  op: z.literal("leave"), seatVersion: z.number().int().positive(), missed: z.literal(true).optional(),
});
const temporaryDecline = round.extend({
  op: z.literal("decline"), revision, seatVersion: z.number().int().positive().optional(),
});
export const temporaryWithdrawal = z.discriminatedUnion("op", [temporaryLeave, temporaryDecline]);
export type TempWithdrawal = z.infer<typeof temporaryWithdrawal>;
export const temporaryCommand = z.discriminatedUnion("op", [
  guest.extend({ op: z.enum(["ticket", "status", "history"]) }),
  guest.extend({ op: z.literal("close"), id: z.uuid().optional() }),
  round.extend({ op: z.literal("start"), revision: revision.optional() }),
  round.extend({ op: z.enum(["confirm", "practice"]), revision }),
  temporaryDecline,
  round.extend({ op: z.literal("pack"), ...presetChoice.shape }),
  temporaryLeave,
  round.extend({ op: z.literal("remove"), seatVersion: z.number().int().positive() }),
  round.extend({ op: z.literal("scores"), wordLogs: liveWordLogs }),
]);
export type TempCommand = z.infer<typeof temporaryCommand>;
// Only the Worker sets this on the DO request, after validating the body.
// The room can pin a pending leg before reading the rest of a score submission.
export const SCORE_PAGE = "X-Temporary-Score-Page";
export function scorePage({ id, tab }: { id: string; tab: string }) {
  return id + "/" + tab;
}
export type NumberedEntry = { code: string; assignment: string; verifier: string };
// Keep the one-time handoff separate from the retained entry/verifier.
export type TempCreate = {
  op: "create"; lease: string; packId: string; expiresAt: number; guest: string;
  entry?: NumberedEntry; displayPhrase?: string; exchange?: ExchangeConfig; cup?: CupConfig;
};
export type TempAdmit = { op: "admit"; verifier: string; assignment?: string; guest: string };
export type TempRecover = { op: "recover"; lease: string };
export type TempCancel = { op: "cancel"; lease: string };
// Internal acknowledgement only. Never accepted by temporaryCommand.
export type TempConfirmed = { op: "confirmed"; lease: string; openedAt?: number };
