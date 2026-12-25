// Render square brand PNG icons from public/favicon.svg (full-bleed without the rounded
// favicon clip, so CSS border-radius, iOS squircles, and X circular masks clip cleanly).
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const TARGETS = [
  { output: "public/icon-512.png", size: 512 },
  { output: "public/apple-touch-icon.png", size: 180 },
  { output: "public/favicon.png", size: 64 },
  { output: "teams-app/color.png", size: 192 },
];

const sourceSvg = await readFile("public/favicon.svg", "utf8");
// Remove the rounded clip-path and dark-tab media query so square PNG assets stay full-bleed
// and deterministic regardless of the host OS appearance setting.
const squareSvg = sourceSvg
  .replace(' clip-path="url(#icon-mask)"', "")
  .replace(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{[\s\S]*?\n\s*\}/, "");
const workDir = await mkdtemp(join(tmpdir(), "dakenbu-icons-"));

try {
  for (const { output, size } of TARGETS) {
    const htmlPath = join(workDir, `icon-${size}.html`);
    const outPath = resolve(output);
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${size}px; height: ${size}px; overflow: hidden; background: #176448; }
  svg { width: ${size}px; height: ${size}px; display: block; }
</style>
</head>
<body>${squareSvg}</body>
</html>`;
    await writeFile(htmlPath, html, "utf8");
    await execFileAsync(CHROME, [
      "--headless=new",
      "--disable-gpu",
      `--user-data-dir=${join(workDir, "profile")}`,
      "--disable-background-networking",
      "--no-first-run",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${size},${size}`,
      `--screenshot=${outPath}`,
      `file://${htmlPath}`,
    ]);
    console.log(`Generated ${output} (${size}x${size})`);
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
}
