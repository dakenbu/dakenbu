import { CHALLENGE_IDS } from "./challenges";

export const VISIT_PAGES = ["home", ...CHALLENGE_IDS] as const;
export type VisitPage = typeof VISIT_PAGES[number];
export const VISIT_SOURCES = ["direct", "x", "search", "chat", "internal", "other"] as const;
export const VISIT_DEVICES = ["desktop", "mobile"] as const;
export type VisitSource = typeof VISIT_SOURCES[number];
export type VisitDevice = typeof VISIT_DEVICES[number];
export type DemoStage = "start" | "finish";
export const CAMPAIGN_CODE = /^[A-Za-z0-9_-]{16}$/;
