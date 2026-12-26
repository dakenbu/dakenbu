// Physical keys in the guide. The same assignments drive the renderer, the
// finger labels, and the left/right balance of the proficiency tests.
export type Layout = "jis" | "us";
export const keyRows = ["1234567890-=", "qwertyuiop", "asdfghjkl;", "zxcvbnm,./"];
// Positions beyond P, ; and / have different legends on the two layouts.
// Use KeyboardEvent.code for these positions, including in the hand sheets.
export const symbolRows = [[], ["BracketLeft", "BracketRight"], ["Quote", "Backslash"], ["IntlRo"]];
const legends: Record<Layout, Record<string, string>> = {
  jis: { BracketLeft: "@`", BracketRight: "[{", Quote: ":*", Backslash: "]}", IntlRo: "\\_" },
  us: { BracketLeft: "[{", BracketRight: "]}", Quote: "'\"" },
};
const columns = ["1qaz", "2wsx", "3edc", "45rtfgvb", "67yuhjnm", "8ik,", "9ol.", "0-p;/=", " "];
const homes = "asdfjkl; ";
const names = ["小指", "薬指", "中指", "人差し指", "人差し指", "中指", "薬指", "小指", "親指"];
const codes: Record<string, string> = {
  " ": "Space", ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "-": "Minus", "=": "Equal",
};

// Secondary legends printed on the keys used by the guide.
const shiftLegends: Record<Layout, Record<string, string>> = {
  jis: { "1": "!", "2": '"', "3": "#", "4": "$", "5": "%", "6": "&", "7": "'", "8": "(", "9": ")", "-": "=", ";": "+" },
  us: { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")", "-": "_", "=": "+", ";": ":" },
};

export function keyLegend(key: string, layout: Layout) {
  return legends[layout][key]?.[0] ?? key.toUpperCase();
}

export function shiftLegend(key: string, layout: Layout) {
  if (key === ",") return "<";
  if (key === ".") return ">";
  if (key === "/") return "?";
  return legends[layout][key]?.[1] ?? shiftLegends[layout][key];
}

function keyCode(key: string) {
  if (key.length > 1) return key;
  return codes[key] ?? (/\d/.test(key) ? "Digit" + key : "Key" + key.toUpperCase());
}

function makeLayout(layout: Layout) {
  const keys = [...keyRows.join(""), " ", ...Object.keys(legends[layout])].filter(key => layout !== "jis" || key !== "=");
  const values = new Map<string, string>();
  for (const key of keys) {
    values.set(keyLegend(key, layout).toLowerCase(), key);
    const shifted = shiftLegend(key, layout);
    if (shifted) values.set(shifted, key);
  }
  return { values, byCode: new Map(keys.map(key => [keyCode(key), key])) };
}
const layouts = { jis: makeLayout("jis"), us: makeLayout("us") };

// A misprint may be any printable character, including ones outside the course.
// Prefer the physical position so shifted symbols point to their base key.
export function pressedKey(code: string, value: string, layout: Layout) {
  return code && code !== "Unidentified" ? layouts[layout].byCode.get(code) : layouts[layout].values.get(value.toLowerCase());
}

export function physicalKey(value: string, layout: Layout) {
  const key = layouts[layout].values.get(value.toLowerCase());
  if (!key || value.length !== 1) throw new Error(`運指ガイドに未登録の文字です ${JSON.stringify(value)}`);
  return position(key, keyLegend(key, layout).toLowerCase() !== value);
}

// Project physical codes, independent of the character printed by the OS.
// Keep JIS-only positions out of the Roman alphabet's accepted key values.
export function physicalPosition(code: string, layout: Layout = "jis") {
  let key = layouts[layout].byCode.get(code);
  if (layout === "jis" && code === "Equal") key = "=";
  if (layout === "jis" && code === "IntlYen") key = code;
  if (!key) throw new Error(layout + " の運指ガイドにない位置です " + code);
  return position(key, false);
}

function position(key: string, shift: boolean) {
  const column = key.length > 1 ? 7 : columns.findIndex(keys => keys.includes(key));
  const right = column >= 4;
  const code = keyCode(key);
  return { key, right, shift, code, home: homes[column], finger: (right ? "右手の" : "左手の") + names[column] };
}

export function diagramKeys(keys: string, layout: Layout) {
  const caps = [...new Set(keys)].map(value => physicalKey(value, layout));
  const visible = new Set(caps.map(cap => cap.key));
  const rows = keyRows.map((row, i) => {
    const base = !i && layout === "jis" ? row.slice(0, -1) : row;
    const extra = symbolRows[i];
    let count = extra.length;
    while (count && !visible.has(extra[count - 1])) count--;
    return [...base, ...extra.slice(0, count)];
  });
  return {
    rows, numbers: rows[0].some(key => visible.has(key)), shift: caps.some(cap => cap.shift),
    extended: rows.some((row, i) => row.length > keyRows[i].length),
    wideShift: visible.has("IntlRo"),
  };
}

// Centres measured in percent of the keyboard width. Home A is at 6.4,
// and the key pitch is 9.4. Row offsets include the stagger on real keys.
export const rowStarts = [-4.7, 0, 2.2, 6.6];
export const shiftX = { ShiftLeft: -2, ShiftRight: 109, ShiftRightJis: 116.5 };
export const reachKeys = [keyRows[1], keyRows[3], keyRows[0], [" ", "ShiftLeft", "ShiftRight"],
  [...symbolRows.flat(), "ShiftRightJis"], ["IntlYen"]] as const;
