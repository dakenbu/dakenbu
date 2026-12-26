// Run from the project root with node scripts/training-hands/generate.mjs.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { reachKeys } from "../../src/shared/training-keyboard.ts";
import { bind, joints, norm, pitch, pose, sub } from "./rig.mjs";
import { frame } from "./render.mjs";
import { keyPose } from "./reach.mjs";

function checkPose(options) {
  const { points, goal } = pose(options);
  for (let finger = 0; finger < 5; finger++) {
    for (let j = finger * 5; j < finger * 5 + 3; j++) {
      const length = norm(sub(bind[j], bind[j + 1]));
      assert(Math.abs(norm(sub(goal[j], goal[j + 1])) - length) < 0.001, "Bone changed length");
    }
    const digit = points.filter((_, i) => Math.floor(joints[i * 4] / 5) === finger);
    const [x, y, z] = digit.reduce((p, q) => (p[2] < q[2] ? p : q));
    if (options.finger === finger && options.press === 1) {
      const centre = finger === 4 ? 74 : (finger + (options.reach ?? 0)) * pitch + (options.dx ?? 0);
      const row = (options.row ?? 0) * pitch;
      assert(Math.abs(x - centre) < 2 && Math.abs(y - row) < 2 && z < 0 && z > -3, "Missed key centre");
      for (const [px, py, pz] of digit) {
        if (pz < 0)
          assert(Math.max(Math.abs(px - centre), Math.abs(py - row)) < pitch / 2, "Touched adjacent key");
      }
    } else {
      assert(z >= 0, "Unintended key press");
    }
  }
}

function renderSheet(name, poses, cols, width, height) {
  if (process.argv[2] && process.argv[2] !== name) return;
  const output = new URL(`../../src/client/training/${name}.webp`, import.meta.url);
  const rows = poses.length / cols;
  assert(Number.isInteger(rows));
  poses.forEach(checkPose);
  const sheet = Buffer.alloc(width * height * poses.length * 4);
  for (const [n, opts] of poses.entries()) {
    // Supersample the edges. Transparent samples don't contribute to RGB.
    const pixels = frame(opts, width * 2, height * 2);
    for (let y = 0; y < height; y++) {
      // Fade the palm earlier when the hand moves up the keyboard.
      const fade = opts.row === -2 ? 0.23 : opts.row === -1 ? 0.085 : 0;
      const opacity = fade ? Math.max(0, Math.min(1, (1 - fade * opts.travel - y / height) / 0.25)) : 1;
      for (let x = 0; x < width; x++) {
        const src = (y * width * 4 + x * 2) * 4;
        const dest = ((Math.floor(n / cols) * height + y) * width * cols + (n % cols) * width + x) * 4;
        const sum = (ch) => {
          const i = src + ch;
          return pixels[i] + pixels[i + 4] + pixels[i + width * 8] + pixels[i + width * 8 + 4];
        };
        const count = sum(3) / 255;
        if (!count) continue;
        sheet[dest + 3] = Math.round((count * 255 * opacity) / 4);
        for (let ch = 0; ch < 3; ch++) sheet[dest + ch] = Math.round(sum(ch) / count);
      }
    }
  }
  const header = Buffer.from(
    `P7\nWIDTH ${width * cols}\nHEIGHT ${height * rows}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
  );
  const webp = execFileSync("cwebp", ["-quiet", "-m", "5", "-q", "82", "-alpha_q", "75", "-o", "-", "--", "-"], {
    input: Buffer.concat([header, sheet]),
    maxBuffer: 4096 * 1024,
  });
  writeFileSync(output, webp);
  console.log(`${name}: checked and rendered ${poses.length} hand poses, ${webp.length} bytes`);
}

// The home row is symmetrical. The other rows have staggered key positions.
const home = [{}];
for (let key = 0; key < 5; key++) {
  for (const press of [0, 0.5, 1]) home.push({ finger: Math.min(key, 3), reach: key === 4 ? 1 : 0, press });
}
for (let i = 1; i <= 5; i++) home.push({ finger: 3, reach: i / 6 });
for (let i = 4; i >= 1; i--) home.push({ reach: i / 5 });
renderSheet("hands", home, 5, 432, 288);

for (const [index, group] of reachKeys.entries()) {
  const poses = [...group].flatMap((key) =>
    [
      [1, 0],
      [1, 0.5],
      [1, 1],
      [1 / 3, 0],
      [2 / 3, 0],
    ].map(([travel, press]) => ({ ...keyPose(key), travel, press })),
  );
  const name = ["upper", "lower", "numbers", "controls", "symbols", "yen"][index];
  renderSheet(`hands-${name}`, poses, index === 2 ? 10 : group.length, 384, index === 2 || name === "yen" ? 320 : 256);
}
