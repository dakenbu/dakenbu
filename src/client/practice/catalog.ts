import type { Passage } from "./manuscript";
import { preview, readingPreview } from "./preview";
import { passageId, previewOnly } from "./routes";

export { levels, passageWords, type Passage } from "./manuscript";

// Only reviewed manuscripts go in data/practice. Keep the local fixture out of release builds.
export const published = Object.entries(import.meta.glob<Omit<Passage, "id">>("../../../data/practice/*.json", {
  eager: true, import: "default",
})).map(([path, item]) => ({ ...item, id: passageId(path) }));

export const passages: Passage[] = previewOnly ? [preview, readingPreview] : published;
