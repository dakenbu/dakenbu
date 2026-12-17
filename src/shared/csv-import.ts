import { normalizeReading } from "./typing-engine.ts";

export interface WordDraft {
  display: string;
  reading: string;
  hint: string;
}

export interface ParsedWordDraft extends WordDraft {
  lineNumber: number;
  error: string | null;
}

export interface CsvImportResult {
  items: ParsedWordDraft[];
  validCount: number;
  errorCount: number;
}

// Allowed characters in normalized reading: hiragana, long vowel ー, ASCII alphanumerics, basic punctuation (no whitespace)
const VALID_READING_REGEX = /^[\u3041-\u3096ーa-z0-9\-_.,/:!?+()]+$/;

export const WORD_LIMITS = { display: 60, reading: 80, hint: 80 } as const;
export const ROOM_PACK_LIMITS = { min: 3, max: 200 } as const;

function normalizeWordReading(reading: string) {
  return normalizeReading(reading).toLowerCase().replace(/\s+/g, "");
}

function isValidWordReading(reading: string) {
  return VALID_READING_REGEX.test(reading);
}

export function generateAiWordListPrompt(topic: string, count = 30): string {
  const safeTopic = topic.trim() || "【ここに研究室のテーマや専門分野を入力】";
  return `「${safeTopic}」に関する重要用語・論文頻出フレーズを${count}個作成してください。
以下のCSV形式で、ヘッダー行なし・ダブルクォートなし・コードブロックなしで出力してください。
表示テキスト,ひらがなと半角英数字のみの読み,20文字以内のひとこと解説

制約:
- 読みには漢字・カタカナ・空白を含めないこと（長音「ー」とハイフン「-」は可）
- 英語略語（API, LLM, GPU等）は小文字の半角英数字のまま読みに含めてよい
- 1単語あたり短すぎず長すぎない（4〜16文字程度）タイピングしやすい長さにすること`;
}

/**
 * Parse CSV, TSV, or Markdown table pasted from ChatGPT / Gemini / Claude / Spreadsheets.
 */
export const WORD_CSV_HEADER = "display,reading,hint";

export function parseWordListText(rawText: string): CsvImportResult {
  const lines = rawText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim());

  const items: ParsedWordDraft[] = [];
  // A known CSV header takes precedence over Markdown and TSV heuristics.
  const csv = lines[0] === WORD_CSV_HEADER;

  for (let i = csv ? 1 : 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    // Skip Markdown code fences or table divider lines like |---|---|---|
    if (!csv && line.startsWith("```")) continue;
    if (!csv && /^\|?[\s:-]+\|[\s|:-]+$/.test(line)) continue;

    let parts: string[];
    let error: string | null = null;
    if (!csv && line.startsWith("|") && line.endsWith("|")) {
      // Markdown table row
      parts = line
        .slice(1, -1)
        .split("|")
        .map((s) => s.trim());
    } else if (!csv && line.includes("\t")) {
      // TSV (e.g. Google Sheets / Excel copy-paste)
      parts = line.split("\t").map((s) => s.trim());
    } else {
      // CSV (handle optional surrounding quotes cleanly)
      ({ parts, error } = splitCsvLine(line));
    }

    // Skip obvious header rows
    if (
      !csv && !error && items.length === 0 &&
      parts.length >= 2 &&
      /^(表示|単語|word|display|用語)/i.test(parts[0]) &&
      /^(読み|よみ|reading|かな|ひらがな)/i.test(parts[1])
    ) {
      continue;
    }

    const display = (parts[0] ?? "").trim();
    const reading = normalizeWordReading(parts[1] ?? "");
    const hint = (parts[2] ?? "").trim();
    if (parts.length > 3) error ??= "列が多すぎます。カンマを含む項目はダブルクォートで囲んでください";
    if (!display) error ??= "表示テキストが空です";
    if (display.length > WORD_LIMITS.display) error ??= `表示テキストは${WORD_LIMITS.display}文字以内にしてください`;
    if (!reading) error ??= "よみがなが空です（2列目にひらがな・英数字を入力）";
    if (reading.length > WORD_LIMITS.reading) error ??= `よみがなは${WORD_LIMITS.reading}文字以内にしてください`;
    if (!isValidWordReading(reading)) error ??= "よみがなに漢字または未対応記号が含まれています";
    if (hint.length > WORD_LIMITS.hint) error ??= `解説は${WORD_LIMITS.hint}文字以内にしてください`;

    items.push({
      lineNumber: i + 1,
      display,
      reading,
      hint,
      error,
    });
  }

  const validCount = items.filter((it) => !it.error).length;
  const errorCount = items.length - validCount;

  return { items, validCount, errorCount };
}

// One prompt per physical line. A double quote inside a quoted cell is written twice.
export function splitCsvLine(line: string, preserveSpaces = false) {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let closed = false;
  const invalid = { parts, error: "ダブルクォートの位置を確認してください" };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch !== '"') current += ch;
      else if (line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ",") {
      parts.push(preserveSpaces ? current : current.trim());
      current = "";
      closed = false;
    } else if (closed) {
      if (ch.trim()) return invalid;
    } else if (ch === '"') {
      if (current.trim()) return invalid;
      quoted = true;
    } else {
      current += ch;
    }
  }
  parts.push(preserveSpaces ? current : current.trim());
  return { parts, error: quoted ? "ダブルクォートが閉じていません" : null };
}
