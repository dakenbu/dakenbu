// Physical keys in the guide. The same assignments drive the renderer, the
// finger labels, and the left/right balance of the proficiency tests.
export type Layout = "jis" | "us";
export const keyRows = ["1234567890-=", "qwertyuiop", "asdfghjkl;", "zxcvbnm,./"];
const columns = ["1qaz", "2wsx", "3edc", "45rtfgvb", "67yuhjnm", "8ik,", "9ol.", "0-p;/=", " "];
const homes = "asdfjkl; ";
const names = ["小指", "薬指", "中指", "人差し指", "人差し指", "中指", "薬指", "小指", "親指"];
const codes: Record<string, string> = {
  " ": "Space", ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "-": "Minus", "=": "Equal",
};
const common: Record<string, string> = { "!": "1", "?": "/", "%": "5" };
const shifted: Record<Layout, Record<string, string>> = {
  jis: { ...common, "+": ";", "=": "-" },
  us: { ...common, "+": "=" },
};

// Secondary legends printed on the keys used by the guide.
const shiftLegends: Record<Layout, Record<string, string>> = {
  jis: { "1": "!", "2": '"', "3": "#", "4": "$", "5": "%", "6": "&", "7": "'", "8": "(", "9": ")", "-": "=", ";": "+" },
  us: { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")", "-": "_", "=": "+", ";": ":" },
};

export function shiftLegend(key: string, layout: Layout) {
  if (key === ",") return "<";
  if (key === ".") return ">";
  if (key === "/") return "?";
  return shiftLegends[layout][key];
}

function keyCode(key: string) {
  return codes[key] ?? (/\d/.test(key) ? "Digit" + key : "Key" + key.toUpperCase());
}

// A misprint may be any printable character, including ones outside the course.
// Prefer the physical position so shifted symbols point to their base key.
const keycaps = [...keyRows.join(""), " "];
export function pressedKey(code: string, value: string, layout: Layout) {
  return keycaps.find(key => {
    if (layout === "jis" && key === "=") return false;
    if (code && code !== "Unidentified") return keyCode(key) === code;
    return key === value.toLowerCase() || shiftLegend(key, layout) === value;
  });
}

export function physicalKey(value: string, layout: Layout) {
  const key = shifted[layout][value] ?? value.toLowerCase();
  const column = columns.findIndex(keys => keys.includes(key));
  if (column < 0 || value.length !== 1) throw new Error(`運指ガイドに未登録の文字です ${JSON.stringify(value)}`);
  const right = column >= 4;
  const shift = key !== value;
  const code = keyCode(key);
  return { key, right, shift, code, home: homes[column], finger: (right ? "右手の" : "左手の") + names[column] };
}

// Centres measured in percent of the keyboard width. Home A is at 6.4,
// and the key pitch is 9.4. Row offsets include the stagger on real keys.
export const rowStarts = [-4.7, 0, 2.2, 6.6];
export const shiftX = { ShiftLeft: -2, ShiftRight: 109 };
export const reachKeys = [keyRows[1], keyRows[3], keyRows[0], [" ", "ShiftLeft", "ShiftRight"]] as const;
