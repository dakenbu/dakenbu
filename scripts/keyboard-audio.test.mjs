import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("3種類の打鍵音に異なる押下・解放の録音が12組ずつ入っている", () => {
  const recordings = new Set();
  for (const keyboard of ["mechanical", "pantograph", "capacitive"]) {
    const wav = readFileSync(new URL(`../src/client/audio/${keyboard}-keys.wav`, import.meta.url));
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(32000);
    expect(wav.readUInt16LE(34)).toBe(16);
    const slot = 0.08 * 32000 * 2;
    expect(wav.readUInt32LE(40)).toBe(24 * slot);
    expect(wav.length).toBe(44 + 24 * slot);
    for (let offset = 44; offset < wav.length; offset += slot) {
      const part = wav.subarray(offset, offset + slot);
      expect(part.some(byte => byte !== 0)).toBe(true);
      recordings.add(part.toString("base64"));
    }
  }
  expect(recordings.size).toBe(3 * 12 * 2);
});
