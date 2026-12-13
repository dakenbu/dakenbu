export const VISIT_SOURCES = ["direct", "x", "search", "chat", "internal", "other"] as const;
export const VISIT_DEVICES = ["desktop", "mobile"] as const;
export type VisitSource = typeof VISIT_SOURCES[number];
export type VisitDevice = typeof VISIT_DEVICES[number];
export type DemoStage = "start" | "finish";
