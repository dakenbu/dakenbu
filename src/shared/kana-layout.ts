// jis-kana-v1, docs/kana-input-engine.md §2. The reading selects the label:
// KeyT can mean either か or t. Never infer a character from a key alone.
export type Stroke = Readonly<{ code: string; shift: boolean }>;
export type GuideKey = Stroke & { readonly label: string };

export const kanaLayout: readonly (readonly [string, string, string, string, string])[] = [
  // code, kana, shifted kana, ASCII, shifted ASCII
  ["Digit1", "ぬ", "", "1", "!"],
  ["Digit2", "ふ", "", "2", '"'],
  ["Digit3", "あ", "ぁ", "3", "#"],
  ["Digit4", "う", "ぅ", "4", "$"],
  ["Digit5", "え", "ぇ", "5", "%"],
  ["Digit6", "お", "ぉ", "6", "&"],
  ["Digit7", "や", "ゃ", "7", "'"],
  ["Digit8", "ゆ", "ゅ", "8", "("],
  ["Digit9", "よ", "ょ", "9", ")"],
  ["Digit0", "わ", "を", "0", ""],
  ["Minus", "ほ", "", "-", "="],
  ["Equal", "へ", "", "^", "~"],
  ["IntlYen", "ー", "", "", "|"],
  ["KeyQ", "た", "", "q", ""],
  ["KeyW", "て", "", "w", ""],
  ["KeyE", "い", "ぃ", "e", ""],
  ["KeyR", "す", "", "r", ""],
  ["KeyT", "か", "", "t", ""],
  ["KeyY", "ん", "", "y", ""],
  ["KeyU", "な", "", "u", ""],
  ["KeyI", "に", "", "i", ""],
  ["KeyO", "ら", "", "o", ""],
  ["KeyP", "せ", "", "p", ""],
  ["BracketLeft", "゛", "", "@", "\x60"],
  ["BracketRight", "゜", "「", "[", "{"],
  ["KeyA", "ち", "", "a", ""],
  ["KeyS", "と", "", "s", ""],
  ["KeyD", "し", "", "d", ""],
  ["KeyF", "は", "", "f", ""],
  ["KeyG", "き", "", "g", ""],
  ["KeyH", "く", "", "h", ""],
  ["KeyJ", "ま", "", "j", ""],
  ["KeyK", "の", "", "k", ""],
  ["KeyL", "り", "", "l", ""],
  ["Semicolon", "れ", "", ";", "+"],
  ["Quote", "け", "", ":", "*"],
  ["Backslash", "む", "」", "]", "}"],
  ["KeyZ", "つ", "っ", "z", ""],
  ["KeyX", "さ", "", "x", ""],
  ["KeyC", "そ", "", "c", ""],
  ["KeyV", "ひ", "", "v", ""],
  ["KeyB", "こ", "", "b", ""],
  ["KeyN", "み", "", "n", ""],
  ["KeyM", "も", "", "m", ""],
  ["Comma", "ね", "、", ",", "<"],
  ["Period", "る", "。", ".", ">"],
  ["Slash", "め", "・", "/", "?"],
  ["IntlRo", "ろ", "", "\\", "_"],
  ["Space", "", "", " ", ""],
];

const codes = new Set(kanaLayout.map(([code]) => code));
const keys = new Map<string, readonly GuideKey[]>();
for (const [code, ...labels] of kanaLayout) {
  for (const [index, label] of labels.entries()) {
    if (!label) continue;
    const key = Object.freeze({ code, shift: index % 2 === 1, label });
    keys.set(label, Object.freeze([key]));
  }
}

for (const [voiced, bases, mark] of [
  ["がぎぐげござじずぜぞ", "かきくけこさしすせそ", "゛"],
  ["だぢづでどばびぶべぼ", "たちつてとはひふへほ", "゛"],
  ["ゔ", "う", "゛"],
  ["ぱぴぷぺぽ", "はひふへほ", "゜"],
]) {
  for (let i = 0; i < voiced.length; i++) {
    keys.set(voiced[i], Object.freeze([...keys.get(bases[i])!, ...keys.get(mark)!]));
  }
}
// Both marks are guide labels only. A reading cannot request either on its own.
keys.delete("゛");
keys.delete("゜");

export function isKanaCode(code: string) {
  return codes.has(code);
}

export function kanaKeys(character: string) {
  return keys.get(character);
}
