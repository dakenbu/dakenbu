import type { VisitDevice, VisitSource } from "./traffic";

// Independent of the public challenge catalog and existing demo visits.
export const PRACTICES = ["lesson", "exam", "roomLesson", "roomExam", "passage", "endurance"] as const;
export type PracticeKind = typeof PRACTICES[number];
export type UsagePage = PracticeKind | "live" | "library";
export const PLACEMENTS = ["before", "result", "ended"] as const;
export type Placement = typeof PLACEMENTS[number];
export const ENDURANCE_PACKS = ["preset-ja-daily", "preset-ja-academic", "preset-ja-it-ai", "all"] as const;
export const MINUTES = [3, 5, 10] as const;
export const BOT_AGENT = /bot\b|crawler|spider|preview|slurp|facebookexternalhit|headlesschrome\/.*lighthouse/i;
export type UsagePost =
  | { event: "view"; page: "live"; source: VisitSource; device: VisitDevice; via?: string }
  | { event: "view"; page: PracticeKind | "library" }
  | { event: "click"; placement: Placement }
  | { event: "created"; id: string }
  | { event: "start" | "finish"; id: string; page: PracticeKind; item: string; minutes?: number };
