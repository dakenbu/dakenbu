export const ticketLifetimeMs = 120_000;

export type Seat = 1 | 2;
export type Ticket = { code: string; issued: number; signature: string };
export type Card = {
  number: number;
  revision: number;
  author: string;
  segments: { text: string; reading: string }[];
};
export type MatchView = {
  seat: Seat;
  scores: [number, number];
  results: { card: Card; winner: Seat | null }[];
  phase: "waiting" | "ready" | "playing" | "interval" | "finished";
  seconds: number;
  prompt?: string;
  wrong?: true;
};
export type RequestBody = { key: string } & (
  | { op: "issue" }
  | ({ op: "create" } & Ticket)
  | { op: "join" | "sync"; code: string }
  | { op: "answer"; code: string; round: number; answer: string }
);
