// Internal Worker/DO contract only. Never forward a RoomSnapshot to the client.
import type { MatchInput, MatchOutcome, MatchResult, TournamentInput } from "../../shared/tournament";

export type LiveSession = { key: string; expires: number };
export type Identity = { userId: string; session: LiveSession };
export type Scope = { tournamentId: string; matchId: string; generation: number };
export type Director = Identity & { proofHash: string; controlGeneration: number };
export type Reserve = Omit<Scope, "generation"> & Identity & {
  previousGeneration: number; version: number; matchVersion: number; operationId: string; proofHash: string;
};
export type Opening = Scope & Identity & { operationId: string; proofHash: string };
export type Takeover = Scope & Identity & { operationId: string; proofHash: string; controlGeneration: number };
export type Progress = Scope & { sequence: number; operationId: string }; // previous + 1
type Start = Progress & Director & {
  rosterVersion: number; connectionVersion: number;
  connectedUntil: number; // exclusive D1 bound for the director and selected seats, never stored
};
export type FirstStart = Start & {
  ownerPlays: boolean;
  playerKeys: string[]; // all authenticated players including owner if playing
  closeAfterMs: number; // required time from D1 start, capped at S + 62 minutes
};
export type NextStart = Start & {
  roundNumber: number;
  readyCount: number; ownerPresent: boolean; playerKeys: string[];
};
export type Recipient = {
  id: string; role: "guest" | "player" | "director"; userId?: string; session?: LiveSession;
  proofHash?: string; controlGeneration?: number;
};
export type Authorization = Scope & { arrivalAt?: number; sequence: number; targets: Recipient[] };
// Revoking the director advances controlGeneration too, but leaves no holder.
// heldControlGeneration classifies a rejected connection. Only controlVacant
// confirms a missing or expired login independently of organizer approval.
export type HeldControl = {
  controlGeneration: number; heldControlGeneration: number | null; controlVacant: 0 | 1;
};
export type Snapshot = Scope & HeldControl & {
  now: number; remainingMs: number; tournament: TournamentInput; match: MatchInput; ownerId: string;
  phase: "opening" | "lobby" | "playing" | "break" | "saving" | "failed" | "published" | "closed";
  reservedUntil: number; openedAt: number | null; startDeadline: number | null; startedAt: number | null;
  expiresAt: number; absentAt: number | null; roomDeadline: number | null;
  heartbeatUpdated?: true; // Only the batch that advanced presenceSeq.
  presenceSeq: number; progressSeq: number; progressOperation: string | null;
  roundNumber: number; breakAt: number | null;
  attempt: number; checkAt: number | null; choice: number; publishedAt: number | null; outcome: MatchOutcome | null;
};
export type Reply<T = Snapshot> = ({ status: "ok" } & T) | { status: "denied" | "unknown" };
export type RegistrationReply = Reply | { status: "denied"; loginInvalidAt: number; roomUnavailable?: true }
  | { status: "denied"; roomUnavailable: true };
export type Close = (Progress & Director & { reason: "manual"; phase: "lobby" | "playing" | "break" | "published" })
  | (Progress & Director & { reason: "abort"; choice: number })
  | (Scope & { reason: "lost" | "quota" | "deadline" });
export interface TournamentRecords {
  reserve(request: Reserve): Promise<Reply>;
  // Status checks consume an unreceived operation. They never open or transfer a room.
  fenceOpening(request: Opening): Promise<Reply>;
  confirm(request: Opening & { quotaConfirmed: true }): Promise<Reply>;
  cancel(request: Scope & { operationId: string }): Promise<Reply<{}>>;
  inspect(request: Omit<Scope, "matchId"> & { matchId?: string }): Promise<Reply>;
  register(request: Scope & Identity): Promise<RegistrationReply>;
  authorize(request: Authorization): Promise<Reply<HeldControl & {
    sequence: number; allowed: string[]; now: number; remainingMs: number;
    retired?: true; // Pinned login retired. Never authorizes a delivery.
    expiredAt?: number; // Only for a single pinned input denied solely by expiry at NOW.
  }>>;
  takeover(request: Takeover): Promise<Reply>;
  fenceTakeover(request: Takeover): Promise<Reply>; // original controlGeneration, as for takeover
  disconnected(request: Scope & { connectionVersion: number }): Promise<Reply>;
  heartbeat(request: Scope & Director & { sequence: number; progressSeq: number; choice: number }): Promise<Reply>;
  // Invalidate an unresolved progress request before accepting a competing operation.
  fence(request: Progress & { choice?: number }): Promise<Reply>;
  start(request: FirstStart): Promise<Reply>;
  fixedDeadline(request: Scope & { startedAt: number; closesAt: number }): Promise<Reply>;
  intermission(request: Progress & { roundNumber: number }): Promise<Reply>;
  resume(request: NextStart): Promise<Reply>;
  collecting(request: Progress): Promise<Reply>;
  publish(request: Progress & { attempt: number; result: MatchResult | null; ownerAwards?: boolean }): Promise<Reply>; // null = void
  fail(request: Scope & { attempt: number }): Promise<Reply>; // fence an unacknowledged attempt after checkAt
  retry(request: Progress & Director & { choice: number }): Promise<Reply>;
  close(request: Close): Promise<Reply>;
}
export type RecoveryAnchor = { backupId: string; seq: number; capturedAt: number; gap: number; gapRevision: number };
export type RecoveryEntry = { seq: number; kind: "open" | "delete" | "withdraw"; recoveryKey: string; at: number; expiresAt: number }
  | { seq: number; kind: "gap"; at: number };
export type TournamentNotice = { tournamentId: string; generation: number } & (
  { kind: "erase"; eraseBy: number } | { kind: "revoke"; loginKey: string; expiresAt: number }
);
