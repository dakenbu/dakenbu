import { isKanaCode, kanaLayout, type Stroke } from "../../shared/kana-layout";

const caps = new Map(kanaLayout.map(row => [row[0], row]));
const landmarks: Record<string, string> = {
  BracketLeft: "P の右隣", BracketRight: "P の2つ右", Backslash: "Enter の左隣",
  IntlRo: "右 Shift の左隣", IntlYen: "数字段の右端",
};

export function positionName(code: string) {
  const [, base, , ascii] = caps.get(code)!;
  if (code === "Space") return "Space";
  const key = landmarks[code] ?? ascii.toUpperCase();
  return base + "（" + key + "）";
}

// JIS positions, not characters. A single key can spell both "t" and "か".
// The prefix also distinguishes an extra Shift on a miss.
export function strokeId({ code, shift }: Stroke) {
  return (shift ? "+" : "") + code;
}

export function isStrokeId(id: string) {
  return isKanaCode(id.replace(/^\+/, ""));
}

export function strokeCap(id: string) {
  const code = id.replace(/^\+/, "");
  const label = code === "Space" ? "Space" : caps.get(code)![1];
  return (id.startsWith("+") ? "Shift＋" : "") + label;
}

export function strokeName(id: string) {
  return id.startsWith("+") ? "Shift ＋ " + positionName(id.slice(1)) : positionName(id);
}
