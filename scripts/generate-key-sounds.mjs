// Offline only. See src/client/audio/README.md for the two CC0 source recordings.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const audio = new URL("../src/client/audio/", import.meta.url);
const sampleRate = 32000;
const slot = sampleRate * 0.08;
const header = readFileSync(new URL("mechanical-keys.wav", audio)).subarray(0, 44);
assert.equal(header.readUInt32LE(24), sampleRate);
assert.equal(header.readUInt32LE(40), 24 * slot * 2);

// Each pair gives the start of the press and release, in ms in the decoded HQ preview.
const keyboards = {
  pantograph: {
    sha256: "9171b289f6cfd6af540d7057908bae981e0d281d0ea60406d2a98b472099cfdf",
    filter: "highpass=f=315,lowpass=f=8050",
    levels: [0.057, 0.023],
    pairs: [
      [83451, 83538], [112790, 112870], [114472, 114550], [15535, 15616],
      [121913, 121990], [46360, 46435], [58180, 58255], [54951, 55034],
      [111537, 111622], [4010, 4098], [14876, 14978], [106016, 106112],
    ],
  },
  capacitive: {
    sha256: "a4cffe3b457f69b645b32da45e21dc6e83d8c520f4a27fd85618981e734297f3",
    filter: "highpass=f=235,lowpass=f=4350",
    levels: [0.095, 0.038],
    pairs: [
      [477, 547], [30693, 30771], [41713, 41818], [82516, 82591],
      [106443, 106518], [156435, 156526], [167722, 167794], [30880, 30983],
      [101300, 101370], [125219, 125307], [91512, 91611], [101779, 101853],
    ],
  },
};

function render(name, path) {
  const { sha256, filter, levels, pairs } = keyboards[name];
  assert.equal(createHash("sha256").update(readFileSync(path)).digest("hex"), sha256, "Unexpected input for " + name);
  const pcm = execFileSync("ffmpeg", [
    "-v", "error", "-i", path, "-af", filter, "-ar", String(sampleRate), "-ac", "1", "-f", "f32le", "-",
  ], { maxBuffer: 32 * 1024 * 1024 });
  const wav = Buffer.alloc(header.length + pairs.length * slot * 4);
  header.copy(wav);
  for (const [n, ms] of pairs.flat().entries()) {
    const start = Math.round(ms * sampleRate / 1000);
    // Taper before the next impact, leaving silence to the end of this 80 ms slot.
    const length = Math.round((n % 2 ? 55 : 60) * sampleRate / 1000);
    const samples = Float64Array.from({ length }, (_, i) => {
      const fade = Math.min(1, i / 32, (length - 1 - i) / 640);
      return pcm.readFloatLE(4 * (start + i)) * fade;
    });
    const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / slot);
    const gain = levels[n % 2] / rms;
    samples.forEach((x, i) => {
      const limited = 0.9 * Math.tanh(x * gain / 0.9);
      wav.writeInt16LE(Math.round(32767 * limited), header.length + 2 * (n * slot + i));
    });
  }
  writeFileSync(new URL(name + "-keys.wav", audio), wav);
}

const [, , macbook, hhkb] = process.argv;
if (!macbook || !hhkb) throw new Error("Usage: node scripts/generate-key-sounds.mjs macbook.mp3 hhkb.mp3");
render("pantograph", macbook);
render("capacitive", hhkb);
