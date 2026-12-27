import { BASE_KANA_MAP, DIGRAPH_KANA_MAP, normalizeReading } from "../../shared/typing-engine";

export const spellings = { ...BASE_KANA_MAP, ...DIGRAPH_KANA_MAP };
const all = Object.keys(spellings);
export const groups: Record<string, string[]> = {
  よく使う: ["じ", "し", "ち", "つ", "ふ", "じゃ", "しゃ", "ちゃ", "ん", "っ", "ー", "・"],
  "1文字": Object.keys(BASE_KANA_MAP),
  "2文字": Object.keys(DIGRAPH_KANA_MAP),
  "小文字・記号": all.filter(kana => "ぁぃぅぇぉゃゅょっゎー、。・".includes(kana)),
  すべて: all,
};

export const words: Record<string, string[]> = {
  かんじ: ["kanji", "kanzi", "kannji"],
  ほんや: ["honnya", "hoxnya", "hon'ya"],
  きって: ["kitte", "kiltute", "kixtute"],
  コーヒー: ["ko-hi-", "co-hi-"],
};

export interface Trial {
  kana: string;
  example?: string;
}

// Keep the usual table compact. Include a split spelling when the reader
// searches for it, and keep that example when opening the trial.
export function lookupRomaji(query: string, group: string) {
  const term = normalizeReading(query.normalize("NFKC")).toLowerCase();
  const rows: Trial[] = [];
  for (const kana of term ? all : groups[group]) {
    if (kana.startsWith(term)) {
      rows.push({ kana });
      continue;
    }
    const direct = spellings[kana].find(keys => keys.startsWith(term));
    if (direct) {
      rows.push({ kana, example: direct });
    } else if (DIGRAPH_KANA_MAP[kana]) {
      for (const start of BASE_KANA_MAP[kana[0]]) {
        if (!term.startsWith(start) || term === start) continue;
        const end = BASE_KANA_MAP[kana[1]].find(keys => (start + keys).startsWith(term));
        if (end) {
          rows.push({ kana, example: start + end });
          break;
        }
      }
    }
  }
  return { term, rows };
}
