import { normalizeReading } from "./typing-engine";

export interface ParsedWordDraft {
  lineNumber: number;
  display: string;
  reading: string;
  hint: string;
  error: string | null;
}

export interface CsvImportResult {
  items: ParsedWordDraft[];
  validCount: number;
  errorCount: number;
}

// Allowed characters in normalized reading: hiragana, long vowel ー, ASCII alphanumerics, basic punctuation (no whitespace)
const VALID_READING_REGEX = /^[\u3041-\u3096ーa-z0-9\-_.,/:!?+()]+$/;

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
export function parseWordListText(rawText: string): CsvImportResult {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim());

  const items: ParsedWordDraft[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    // Skip Markdown code fences or table divider lines like |---|---|---|
    if (line.startsWith("```")) continue;
    if (/^\|?[\s:-]+\|[\s|:-]+$/.test(line)) continue;

    let parts: string[];
    if (line.startsWith("|") && line.endsWith("|")) {
      // Markdown table row
      parts = line
        .slice(1, -1)
        .split("|")
        .map((s) => s.trim());
    } else if (line.includes("\t")) {
      // TSV (e.g. Google Sheets / Excel copy-paste)
      parts = line.split("\t").map((s) => s.trim());
    } else {
      // CSV (handle optional surrounding quotes cleanly)
      parts = splitCsvLine(line);
    }

    // Skip obvious header rows
    if (
      items.length === 0 &&
      parts.length >= 2 &&
      /^(表示|単語|word|display|用語)/i.test(parts[0]) &&
      /^(読み|よみ|reading|かな|ひらがな)/i.test(parts[1])
    ) {
      continue;
    }

    const display = (parts[0] ?? "").trim();
    const rawReading = (parts[1] ?? "").trim();
    const hint = (parts[2] ?? "").trim().slice(0, 80);

    // Normalize katakana/full-width ASCII and strip whitespace so players never hit unexpected spaces
    const normalizedReading = normalizeReading(rawReading).toLowerCase().replace(/\s+/g, "");

    let error: string | null = null;
    if (!display) {
      error = "表示テキストが空です";
    } else if (display.length > 60) {
      error = "表示テキストは60文字以内にしてください";
    } else if (!normalizedReading) {
      error = "よみがなが空です（2列目にひらがな・英数字を入力）";
    } else if (normalizedReading.length > 80) {
      error = "よみがなは80文字以内にしてください";
    } else if (!VALID_READING_REGEX.test(normalizedReading)) {
      error = "よみがなに漢字または未対応記号が含まれています";
    }

    items.push({
      lineNumber: i + 1,
      display,
      reading: normalizedReading,
      hint,
      error,
    });
  }

  const validCount = items.filter((it) => !it.error).length;
  const errorCount = items.length - validCount;

  return { items, validCount, errorCount };
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}
