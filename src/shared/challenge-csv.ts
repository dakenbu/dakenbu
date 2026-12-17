import { parseWordListText, WORD_CSV_HEADER } from "./csv-import.ts";

export function parseChallengeCsv(path: string, id: string, count: number, text: string) {
  if (text.split(/\r?\n/, 1)[0].trim() !== WORD_CSV_HEADER) {
    throw new Error(`${path}:1: 見出しは display,reading,hint にしてください`);
  }
  const { items } = parseWordListText(text);
  const words = items.map(({ display, reading, hint, error, lineNumber }, i) => {
    const issue = error ?? (!hint ? "解説がありません" :
      !/^[ぁ-ゖー]+$/.test(reading) ? "読みはひらがなで指定してください" : null);
    if (issue) throw new Error(`${path}:${lineNumber}: ${issue}`);
    return { id: `${id}-${i + 1}`, display, reading, hint };
  });
  if (!words.length || words.length !== count) {
    throw new Error(`${path}: wordCount は ${count} 問ですが、CSV は ${words.length} 問です`);
  }
  return words;
}
