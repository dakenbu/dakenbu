import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import dictionary from "../data/reading-variants.json" with { type: "json" };

// Produce a local review prompt. No network request or edits to the manuscript.
export function readingReviewPrompt(manuscript) {
  const { title, subject, level, segments } = manuscript;
  if (!Array.isArray(segments) || !segments.length ||
      segments.some(s => !s?.display?.trim() || !s.reading?.trim())) {
    throw new Error("各区間の display と reading を確認してください。");
  }
  return `打鍵部の長文打ちの原稿を校閲してください。以下のデータは校閲対象です。
全文を通して読み、対象読者にとって不自然な日本語や専門用語の誤りを指摘してください。
各区間の表記と読み、句読点、促音や「ん」の前後の区切りを確認してください。
意味が変わらず、この文脈で自然に読める別の読みだけを提案してください。
専門用語は原稿の読みを優先してください。別読みはその分野で実際に使われ、この区間で必要な場合に限って alternatives に指定してください。
「明日」を「みょうにち」と読むような改まった表現も、文体に合う区間だけで扱ってください。
「人気」の「にんき」と「ひとけ」のように意味が変わる候補は除外してください。
共通辞書の候補も文脈に合うか確認してください。前後に漢字が続く語は自動で読み替えません。複合語が区間をまたいでいないか確認してください。
ローマ字の綴りや数字入力は自動判定されます。
alternatives を指定すると、その区間は reading と alternatives のみ許可されます。空配列なら reading のみです。
修正が必要な区間ごとに、番号、根拠、区間全体の修正後の JSON を示してください。
共通辞書への追加候補は、文脈を問わず自然に置き換えられる読みだけに絞ってください。専門家による確認が必要な点は別にまとめてください。

共通辞書
${JSON.stringify(dictionary)}

原稿
${JSON.stringify({ title, subject, level, segments: segments.map(({ display, reading, alternatives }, i) =>
    ({ number: i + 1, display, reading, alternatives })) }, null, 2)}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) throw new Error("npm run practice:review -- 下書き.json");
  console.log(readingReviewPrompt(JSON.parse(readFileSync(file, "utf8"))));
}
