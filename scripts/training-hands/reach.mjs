import { keyRows, rowStarts, shiftX, physicalKey } from "../../src/shared/training-keyboard.ts";
import { pitch } from "./rig.mjs";

// Convert a physical key centre to millimetres relative to its home finger.
// The right hand is drawn as a mirror of the left, including the stagger.
export function keyPose(key) {
  if (key === " ") return { finger: 4, dx: 0, row: 2 };
  const shift = key in shiftX;
  const row = shift ? 3 : keyRows.findIndex((keys) => keys.includes(key));
  const { home, right } = physicalKey(shift ? (key === "ShiftLeft" ? "a" : ";") : key, "us");
  const x = shift ? shiftX[key] : rowStarts[row] + keyRows[row].indexOf(key) * 9.4 + 4.2;
  const base = rowStarts[2] + keyRows[2].indexOf(home) * 9.4 + 4.2;
  const dx = ((x - base) * (right ? -1 : 1) * pitch) / 9.4;
  return { finger: (right ? ";lkj" : "asdf").indexOf(home), row: row - 2, dx };
}
