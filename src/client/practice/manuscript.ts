import type { WordItem } from "../../shared/types";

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
