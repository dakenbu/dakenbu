import type { WordItem } from "../../shared/types";
import { preview, readingPreview } from "./preview";
import { passageId, previewOnly } from "./routes";

export const levels = ["教養編", "学部編", "専門編"] as const;

export interface Passage {
  id: string;
  title: string;
  subject: string;
  level: typeof levels[number];
  references?: {
    title: string;
    citation: string;
    url: string;
    page?: number;
    locator?: string;
  }[];
  segments: Pick<WordItem, "display" | "reading" | "alternatives">[];
}

export function passageWords(passage: Passage): WordItem[] {
  return passage.segments.map(({ display, reading, alternatives }, index) => ({
    id: passage.id + "-" + index, display, reading, alternatives,
  }));
}

// Only reviewed manuscripts go in data/practice. Keep the local fixture out of release builds.
export const published = Object.entries(import.meta.glob<Omit<Passage, "id">>("../../../data/practice/*.json", {
  eager: true, import: "default",
})).map(([path, item]) => ({ ...item, id: passageId(path) }));

export const passages: Passage[] = previewOnly ? [preview, readingPreview] : published;
