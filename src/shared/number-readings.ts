import { matchesReadingEdge } from "./reading-variants";
import { normalizeReading, type DigitAlternative } from "./typing-engine";
import type { WordItem } from "./types";

// Match the editor's actual reading, including sound changes before counters.
// These patterns are never used to generate the displayed pronunciation.
const numeralReadings: Record<string, string> = {
  〇: "ぜろ|れい|まる", 零: "れい|ぜろ", 一: "いち|いっ|ひと", 二: "に|ふた",
  三: "さん|みっ", 四: "よん|し|よっ|よ", 五: "ご|いつ", 六: "ろく|ろっ|むっ",
  七: "なな|しち", 八: "はち|はっ|やっ", 九: "きゅう|く|ここの",
  十: "じゅう|じゅっ|じっ", 百: "ひゃく|びゃく|ぴゃく|ひゃっ|びゃっ|ぴゃっ",
  千: "せん|ぜん", 万: "まん", 億: "おく", 兆: "ちょう",
};
const counterReadings: Record<string, string> = {
  つ: "つ", 通り: "とおり|どおり", 回: "かい", 度: "ど", 個: "こ", 本: "ほん|ぼん|ぽん",
  枚: "まい", 人: "にん", 台: "だい", 冊: "さつ", 問: "もん", 点: "てん", 倍: "ばい",
  秒: "びょう", 分: "ふん|ぷん|ぶん", 時: "じ", 年: "ねん", 日: "にち", 週: "しゅう",
  番: "ばん", 行: "ぎょう", 章: "しょう", 種: "しゅ", 桁: "けた", 次: "じ",
};
const digits = "〇一二三四五六七八九";
const smallUnits: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const largeUnits: Record<string, number> = { 万: 1e4, 億: 1e8, 兆: 1e12 };

// Positional notation (二〇二六) and descending units (二千二十六).
function decimal(text: string, year: boolean): string | undefined {
  const source = text.replaceAll("零", "〇");
  if (/^[〇一二三四五六七八九]+$/.test(source)) {
    // 二三回 can mean two or three times. A zero or a four-digit year
    // distinguishes ordinary positional notation from an approximate count.
    if (source.length > 1 && !source.includes("〇") && !(year && source.length === 4)) return;
    return Array.from(source, ch => digits.indexOf(ch)).join("");
  }
  let total = 0;
  let group = 0;
  let digit = 0;
  let lastSmall = Infinity;
  let lastLarge = Infinity;
  for (const ch of source) {
    if (smallUnits[ch]) {
      if (smallUnits[ch] >= lastSmall) return;
      lastSmall = smallUnits[ch];
      group += (digit || 1) * lastSmall;
    } else if (largeUnits[ch]) {
      if (largeUnits[ch] >= lastLarge || !(group + digit)) return;
      lastLarge = largeUnits[ch];
      total += (group + digit) * lastLarge;
      group = 0;
      lastSmall = Infinity;
    } else {
      if (digit || digits.indexOf(ch) <= 0) return;
      digit = digits.indexOf(ch);
      continue;
    }
    digit = 0;
  }
  const value = total + group + digit;
  if (Number.isSafeInteger(value)) return String(value);
}

export function numberReadings(word: Pick<WordItem, "display" | "reading">) {
  const reading = normalizeReading(word.reading);
  const alternatives = new Map<number, DigitAlternative>();
  const groups: { hits: RegExpExecArray[]; digits: string }[] = [];
  for (const match of word.display.matchAll(/[〇零一二三四五六七八九十百千万億兆0-9０-９]+/g)) {
    const written = match[0];
    const rest = word.display.slice(match.index + written.length);
    const value = decimal(written, rest.startsWith("年"));
    if (!value) continue;
    const counter = Object.keys(counterReadings).find(key => rest.startsWith(key));
    const before = word.display.slice(0, match.index);
    const numerator = !counter && /[〇零一二三四五六七八九十百千万億兆]分の$/.test(before)
      && !/^\p{Script=Han}/u.test(rest);
    // A numeral in a compound such as 一緒 or 一般 is not a count.
    if (!counter && !numerator && written !== word.display) continue;
    const kana = Array.from(written, ch => "(?:" + numeralReadings[ch] + ")").join("");
    const suffix = counter ? "(?=(" + counterReadings[counter] + "))" : "";
    const candidates = [...reading.matchAll(new RegExp(kana + suffix, "g"))];
    const hits = candidates.filter(hit => {
      const spoken = hit[0] + (hit[1] ?? "");
      if (numerator && !reading.slice(0, hit.index).endsWith("ぶんの")) return false;
      // Avoid guessing when the same count is also written out in kana.
      if (candidates.length > 1 && word.display.includes(spoken)) return false;
      return matchesReadingEdge(before.at(-1), reading[hit.index - 1])
        && matchesReadingEdge(rest[counter?.length ?? 0], reading[hit.index + spoken.length]);
    });
    if (!hits.length) continue;
    groups.push({ hits, digits: value });
  }

  // Only accept an unambiguous alignment, in manuscript order.
  let end = 0;
  const earliest: number[] = [];
  for (const { hits } of groups) {
    const first = hits.find(hit => hit.index >= end);
    if (!first) return alternatives;
    earliest.push(first.index);
    end = first.index + first[0].length;
  }
  let start = reading.length;
  for (let i = groups.length - 1; i >= 0; i--) {
    const { hits, digits } = groups[i];
    const last = hits.reverse().find(hit => hit.index + hit[0].length <= start);
    if (!last) break;
    if (last.index === earliest[i]) {
      alternatives.set(last.index, { digits, consumeLen: last[0].length });
    }
    start = last.index;
  }
  return alternatives;
}
