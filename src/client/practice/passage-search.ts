import type { Passage, passageSummary } from "./manuscript";

type Summary = ReturnType<typeof passageSummary>;
export type SearchResult = Summary & { excerpt?: string };

function normalize(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

export function searchTerms(query: string) {
  return normalize(query).split(/\s+/).filter(Boolean);
}

export function passageBodies(passages: readonly Passage[]) {
  return new Map(passages.map(({ id, segments }) => {
    const text = segments.map(segment => segment.display).join("");
    return [id, { text, normalized: normalize(text) }] as const;
  }));
}

export async function loadBodies() {
  return passageBodies((await import("./LongTextPage")).passages);
}

function excerpt(text: string, offset: number, length: number) {
  // Map normalized UTF-16 offsets back to the original graphemes (e.g. ㍍ → メートル).
  const chars = Array.from(new Intl.Segmenter("ja").segment(text), part => part.segment);
  let position = 0;
  let first = 0;
  let last = 0;
  for (const char of chars) {
    position += normalize(char).length;
    last++;
    if (position <= offset) first++;
    if (position >= offset + length) break;
  }
  const start = Math.max(0, first - 14);
  const end = Math.min(chars.length, last + 14, start + 64);
  return (start ? "…" : "") + chars.slice(start, end).join("") + (end < chars.length ? "…" : "");
}

export function searchPassages(list: readonly Summary[], bodies: ReturnType<typeof passageBodies>, terms: string[]) {
  const results: SearchResult[] = [];
  for (const item of list) {
    const labels = [item.title, item.subject, item.level].map(normalize);
    const remaining = terms.filter(term => !labels.some(label => label.includes(term)));
    if (!remaining.length) {
      results.push(item);
      continue;
    }
    const body = bodies.get(item.id);
    if (body && remaining.every(term => body.normalized.includes(term))) {
      const term = remaining[0];
      results.push({ ...item, excerpt: excerpt(body.text, body.normalized.indexOf(term), term.length) });
    }
  }
  return results;
}
