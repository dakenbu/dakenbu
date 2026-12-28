/** One individual cup, played entirely inside the temporary room. */
export const CUP_SIZES = [4, 8, 16] as const;
export type CupSize = typeof CUP_SIZES[number];
export interface CupConfig {
  size: CupSize;
  /** First start, in minutes from room creation. */
  signupMinutes: number;
  /** From the preceding announcement, not from the last submission. */
  replySeconds: number;
}
export type CupCommand = { op: "confirm" | "start" | "practice" | "decline"; id: string; revision: number; seatVersion?: number };

/** Consecutive slots form a pair. Positions never close up around a vacancy.
 * Rules use guest IDs. The wire format only uses unique display names. */
export type CupSlots = (string | null)[];
export type CupOutcome =
  | "left" | "right" // both valid
  | "left-only" | "right-only" // one valid record
  | "draw-left" | "draw-right" // drawn into the upper half
  | "draw" // shared final rank
  | "bye" | "void" | "empty"; // one present, neither valid, neither present
export interface CupResult {
  outcomes: CupOutcome[];
  next?: CupSlots;
  /** One array per place, including vacant places and joint winners. */
  ranks?: string[][];
}

export interface CupLobby extends CupConfig {
  revision: number;
  hostConfirmed: boolean;
  /** Initial draw only, after everyone has confirmed. */
  slots?: CupSlots;
}

export type CupAnswer = "pending" | "preparing" | "ready" | "declined";
export interface CupRound {
  number: number;
  slots: CupSlots;
  outcomes: CupOutcome[];
}
/** Restricted to the host and the original competitors, including those who
 * have left the draw. Individual scores use the narrower LiveResult checks. */
export interface CupView extends CupConfig {
  me?: string;
  rounds: CupRound[];
  /** Current or proposed round. Absent after the last announcement. */
  current?: {
    number: number;
    slots: CupSlots;
    /** In slot order. null denotes a vacancy. Omitted during play. */
    answers?: (CupAnswer | null)[];
    replyBy?: number;
    replyClosed?: true;
  };
  /** Present on completion. An all-vacant table means nobody ranked. */
  ranks?: string[][];
  /** The remaining rounds cannot start within the life of the invitation. */
  cancelled?: true;
  /** Only progress may become common commentary. Names and results stay on screen. */
  notice?: { id: string; at: number; expiresAt: number; text: string; output: "common" };
}
