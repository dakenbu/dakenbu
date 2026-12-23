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
