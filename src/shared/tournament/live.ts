// POST /api/tournaments/live with JSON body only. All proofs + operationId:
// crypto.randomUUID(). invite and exchange are opaque to the browser. The
// room routes them by a tournamentId prefix, never put them in an API URL.
import type { FixedRelayInput, FixedRelayView, FixedReply, FixedResult } from "../fixed-relay-live";
import type { MatchInput, MatchResult, TournamentInput } from "./index";
import type { SeriesProgress } from "./series";
import type { CupProgress } from "./cup";
import type { RaceView, RelayMessage } from "./relay";
import type { ExchangePair, ExchangeTeam } from "../exchange";
import type { LiveReceipt } from "../room-live";
import type { WordItem, WordPlayLog } from "../types";

export type LiveScope = { tournamentId: string; matchId: string; generation: number };
export type Control = LiveScope & { role: "director"; controlGeneration: number; controlProof: string };
// Keep scope, seatVersion, seatNumber, returnProof, loginRequired, expiresAt
// only in this tab's sessionStorage. screenProof + inputProof stay in memory.
export type Seat = LiveScope & { role: "player"; seatNumber: number; seatVersion: number;
  returnProof: string; screenProof: string; inputProof?: string };
export type Reception = LiveScope & { receipt: string; screenProof: string };
export type RoomInfo = LiveScope & {
  tournament: TournamentInput; match: MatchInput;
  noticeVersion: number; startBy: number; viewUntil: number; eraseBy: number;
};
export type LiveCommand =
  | { action: "open"; tournamentId: string; matchId: string; tournamentVersion: number; generation: number;
      matchVersion: number; operationId: string; controlProof: string; passcode?: string; confirmed: true }
  | (LiveScope & { action: "open-status"; operationId: string; controlProof: string })
  | (LiveScope & { action: "takeover" | "takeover-status"; operationId: string; controlGeneration: number; controlProof: string })
  | { action: "invite"; invite: string; screenProof: string }
  | { action: "exchange" | "exchange-status"; exchange: string; screenProof: string; operationId: string }
  | (Control & { action: "self"; screenProof: string })
  | (Reception & { action: "info" })
  | (Reception & { action: "apply"; operationId: string; returnProof: string; noticeVersion: number;
      accepted: true; name: string; team?: ExchangeTeam; leg?: number; affiliation?: string; passcode?: string })
  | (Reception & { action: "apply-status"; operationId: string; returnProof: string })
  | (LiveScope & { action: "return" | "return-status"; operationId: string; returnProof: string;
      nextReturnProof: string; screenProof: string; inputProof?: string })
  | ((Control | Seat) & { action: "ticket" })
  | ((Control | Seat) & { action: "confirm"; revision: number })
  | (Control & { action: "remove"; revision: number; seatNumber: number })
  | (Control & { action: "start"; revision: number; operationId: string })
  | (Control & { action: "close"; operationId: string; revision?: number; phase: "lobby" | "playing" | "break" | "published" })
  | (Control & { action: "abort" | "retry"; operationId: string; choice: number; confirmed: true })
  | (Control & { action: "operation-status"; operationId: string; operation: "start" | "close" | "retry" | "abort";
      choice?: number; phase?: "lobby" | "playing" | "break" | "published" })
  | (Seat & { action: "decline"; revision: number; confirmed: true })
  | (Seat & { action: "leave" })
  | (Seat & { action: "withdraw"; roundId: string; inputProof: string })
  | (Seat & { action: "scores"; roundId: string; inputProof: string; operationId: string; wordLogs: WordPlayLog[] });

// Denial reasons include invalid, wrong-user, login-required, replaced, owner, wrong-passcode.
// A competing connection gets pending until the old socket is gone or silent for 10s.
export type LiveReply =
  | { status: "denied"; reason: string; error?: string }
  | { status: "pending"; retryMs: number }
  | (LiveScope & { status: "opened"; controlGeneration: number })
  | { status: "login"; exchange: string }
  | (LiveScope & { status: "admitted"; receipt: string })
  | { status: "info"; info: RoomInfo }
  | (LiveScope & { status: "seated"; seatNumber: number; seatVersion: number; loginRequired: boolean; expiresAt: number; checkedAt?: number })
  | { status: "ticket"; ticket: string }
  | { status: "scores"; receipt: LiveReceipt }
  | { status: "ok" | "closed" };

export interface TournamentView extends RoomInfo {
  role: "director" | "player";
  phase: "lobby" | "playing" | "break" | "saving" | "checking" | "failed" | "published";
  revision: number;
  closesAt: number;
  breakTransition?: number; // replyBy or resumeAt on the continuous browser clock
  hostConfirmed: boolean;
  canStart: boolean;
  roster: Array<{ seatNumber: number; name: string; team?: ExchangeTeam; leg?: number;
    connected: boolean; confirmed: boolean; self: boolean; organizer: boolean;
    affiliation?: string }>; // Only director sees the declaration.
  pairs?: ExchangePair[]; // The confirmed draw. Never include input or account identifiers.
  invite?: string; // director only, during signup
  choice?: number; // director only, when failed
  game?: { roundId: string; startsAt: number; endsAt: number; receipt?: LiveReceipt;
    words?: WordItem[]; order?: number[] }; // only on authenticated original input page
  race?: RaceView;
  fixedRelay?: FixedRelayView;
  fixedVoid?: FixedResult; // All absent: no cue or race clock exists.
  cup?: CupProgress;
  series?: SeriesProgress;
  result?: MatchResult | { outcome: "void" }; // only after publication
}

// GET /api/tournaments/live/:tournamentId/socket, then auth within 5s.
// One socket per role. Confirming a player binds a fresh memory-only
// inputProof. Pings continue every 5s, resync emits current state only.
export type LiveUp = { type: "fixed-echo"; probe: string } | FixedRelayInput | RelayMessage
  | { type: "auth"; ticket: string }
  | { type: "ping"; sent: number }
  | { type: "sync"; syncId?: number };
export type LiveDown =
  | FixedReply
  | { type: "fixed-pending"; id: string; leg: number; submission: string; query?: number }
  | { type: "state"; sequence: number; now: number; view: TournamentView; syncId?: number }
  | { type: "pong"; sent: number; now: number; fixedProbe?: string }
  | { type: "signed-out" | "replaced" | "closed" };
