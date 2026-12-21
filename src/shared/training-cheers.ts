import { splitCsvLine } from "./csv-import.ts";

export const heckleKinds = ["heckle", "taunt", "comeback", "respect", "bow"] as const;
const kinds = ["good", "great", "amazing", "rare", "close", "easy", "recovery", "last", "perfect", "improved", "done", "time", ...heckleKinds] as const;
export type Cheer = { id: string; kind: typeof kinds[number]; text: string };
export type CheerStyle = "normal" | "heckle";

export function readCheerStyle(value: unknown): CheerStyle {
  return value === "heckle" ? "heckle" : "normal";
}

// IDs also name the recordings. Reordering the script must not change which line is spoken.
export function compileCheers(csv: string): Cheer[] {
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  if (header !== "id,text") throw new Error("training-cheers.csv:1: 見出しは id,text にしてください");
  const ids = new Set<string>();
  const texts = new Set<string>();
  const lines = rows.map((row, index) => {
    const { parts, error } = splitCsvLine(row);
    const [id = "", text] = parts;
    const kind = kinds.find(k => id.startsWith(k + "-"));
    const source = "training-cheers.csv:" + (index + 2);
    if (error || parts.length !== 2 || !kind || !/^[a-z]+-\d+$/.test(id) || !text) {
      throw new Error(`${source}: 掛け声のIDと台詞を確認してください`);
    }
    if (ids.has(id) || texts.has(text)) throw new Error(`${source}: 掛け声のIDまたは台詞が重複しています`);
    ids.add(id);
    texts.add(text);
    return { id, text, kind };
  });
  for (const kind of kinds) {
    if (!lines.some(line => line.kind === kind)) throw new Error(`training-cheers.csv: ${kind} の掛け声がありません`);
  }
  return lines;
}
