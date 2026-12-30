import type { CupConfig, CupLobby, CupView } from "./cup";
import type { ExchangeGame, ExchangeLobby, ExchangeResult, ExchangeTeam } from "./exchange";
import type { FixedRelayInput, FixedRelayView, FixedPersonal, FixedReply } from "./fixed-relay-live";
import type { RelayView } from "./relay";
import type { SeriesView } from "./series";
import { GAME_DURATION_SEC, MAX_PLAUSIBLE_KEYS_PER_SEC } from "./scoring";
import type { WordItem } from "./types";

export const LIVE_CAPACITY = 20;
export const LIVE_DURATION = GAME_DURATION_SEC * 1000;
export const LIVE_LEAD = 4000;
export const LIVE_GRACE = 4000;
export const LIVE_AFTER_COLLECTION = 1000;
export const LIVE_RETENTION = 600_000;
export const TEMP_START_WINDOW = 60 * 60_000;
export const TEMP_FINISH_WINDOW = 2 * 60_000;
// The hard limit is also the maximum lifetime of a slot and its credentials.
export const TEMP_LIFETIME = TEMP_START_WINDOW + TEMP_FINISH_WINDOW;
// Keep the chooser lightweight. Only the worker needs the full set of prompts.
export const TEMP_PACKS = [
  { id: "preset-ja-daily", title: "日常", examples: ["コーヒーを一杯飲む", "進捗どうですか", "一駅乗り過ごした"] },
  { id: "preset-ja-academic", title: "論文・レポート", examples: ["本研究の目的は", "仮説を検証する", "参考文献を引用する"] },
  { id: "preset-ja-it-ai", title: "情報科学・AI", examples: ["勾配降下法", "API連携", "大規模言語モデル"] },
] as const;
export const LIVE_HEARTBEAT = 5000;
export const LIVE_BUSY = 4005;
export const LIVE_RETRY = 4006;
export const LIVE_MAX_KEYS = GAME_DURATION_SEC * MAX_PLAUSIBLE_KEYS_PER_SEC;

export type LiveReceipt = "accepted" | "empty" | "withdrawn";
export type SeatNotice = "expired" | "disconnected" | "removed" | "released" | "unready";
export interface LivePack {
  id: string;
  title: string;
  words: WordItem[]; // Timed games reserve index 0 for the opening greeting.
}

interface RoundInfo {
  id: string;
  number: number;
  packId: string;
  title: string;
  count: number;
  /** Fixed before the first participant joins a regular room. */
  saveHistory?: boolean;
}

export interface LiveLobby extends RoundInfo {
  kind: "lobby";
  expiresAt: number;
  readyCount: number;
  seat: "here" | "elsewhere" | null;
  seatVersion?: number;
  ready: boolean;
  roster?: { name: string; ready: boolean; me: boolean; seatVersion?: number; team?: ExchangeTeam; leg?: number; confirmed?: boolean }[];
  exchange?: ExchangeLobby;
  cup?: CupLobby;
  canStart: boolean;
}

export interface LiveGame extends RoundInfo {
  kind: "game";
  exchange?: ExchangeGame;
  cup?: CupConfig & { collecting?: true };
  startsAt: number;
  endsAt: number;
  participant: boolean;
  canPlay: boolean;
  playingElsewhere?: boolean;
  seatVersion?: number;
  receipt?: LiveReceipt;
  received?: number;
  revealAt?: number;
  total?: number; // Approximate, only for rounds of at least three players.
}

export interface LiveResult extends RoundInfo {
  exchange?: ExchangeResult;
  revealedAt: number;
  total: number;
  participant: boolean;
  receipt?: LiveReceipt;
  rows: { name: string; rank: number; score: number; correctKeys: number; accuracy: number; me: boolean }[];
}

export interface LiveView {
  version: number;
  owner: boolean;
  signedIn?: boolean;
  nickname?: string;
  reopening?: boolean;
  round: LiveLobby | LiveGame | null;
  result?: LiveResult;
  relay?: RelayView;
  fixedRelay?: FixedRelayView;
  cup?: CupView;
  series?: SeriesView;
  // closesAt is the scheduled close if no more games start. expiresAt is
  // the latest possible close, shortened once no further start is possible.
  temporary?: {
    expiresAt: number; closesAt?: number; hasHistory: boolean; best?: number;
    code?: string; closed?: boolean; hostAway?: boolean; hostingElsewhere?: boolean;
    seatNotice?: SeatNotice;
    missedStart?: boolean;
  };
}

export interface LiveHistory {
  results: LiveResult[];
  fixedRelay?: { id: string; rows: FixedPersonal[] };
  before?: number;
}

export type LiveAction = "join" | "transfer" | "leave" | "away" | "ready";
export type LiveClientMessage =
  | FixedRelayInput
  | { type: "fixed-echo"; probe: string }
  | { type: "auth"; ticket: string }
  | { type: "ping"; sent: number; check?: string }
  | { type: Exclude<LiveAction, "leave">; id: string; nickname?: string; seatVersion?: number; team?: ExchangeTeam; leg?: number }
  | { type: "leave"; id: string; seatVersion: number; missed?: true }
  | { type: "relay-progress"; id: string; second: number; correctKeys: number; missKeys: number }
  | { type: "relay-focus"; id: string; team: ExchangeTeam }
  | { type: "progress"; id: string; seq: number; correctKeys: number };

export type LiveServerMessage =
  | FixedReply
  | { type: "state"; view: LiveView; now: number; check?: string; supportsPhraseReveal?: true }
  | { type: "pong"; sent: number; now: number; fixedProbe?: string }
  | { type: "pack"; id: string; version: number; words: WordItem[] }
  | { type: "order"; id: string; version: number; order: number[] }
  | { type: "total"; id: string; total: number; at: number }
  | { type: "error"; id: string; requestedId?: string; phase: "lobby" | "game"; version: number; op: LiveAction; message: string }
  | { type: "signed-out" }
  | { type: "deleted"; missedStart?: boolean; cancelled?: true };
