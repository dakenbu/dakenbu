import { challengeWords } from "./challenge-words.ts";
// Build one offline entry point per course.
import { CHALLENGES } from "../src/shared/challenges.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { loadSiteConfig } from "./site-config.ts";

const { output } = await build({
  configFile: false,
  publicDir: false,
  resolve: {
    alias: [{
      find: /^\.\.\/recording\/(Recording|useRecording)$/,
      replacement: join(import.meta.dirname, "../src/client/recording/offline.tsx"),
    }],
  },
  define: { "import.meta.env.APP_URL": JSON.stringify(loadSiteConfig().appUrl?.origin ?? "") },
  plugins: [challengeWords(), react(), tailwindcss()],
  build: {
    write: false,
    assetsInlineLimit: 1_000_000,
    cssCodeSplit: false,
    rolldownOptions: {
      input: "src/client/physics-preview.tsx",
      output: { format: "es", codeSplitting: false },
    },
  },
});

const script = output.find(file => file.type === "chunk")?.code;
const css = output.find(file => file.fileName.endsWith(".css"))?.source;
if (!script || !css || output.length !== 2) {
  throw new Error("Expected a self-contained script and one stylesheet");
}

// Check the recording UI as well as capture APIs, even if the worker is absent.
const recording = /getDisplayMedia|MediaRecorder|crop-worker|recording-(?:start|consent|stage|result)/;
const unexpected = recording.exec(script) ?? recording.exec(css);
if (unexpected) {
  throw new Error(`Unexpected recording code or UI in offline output: ${unexpected[0]}`);
}

// The offline player must be able to switch keyboards without fetching any files.
for (const file of ["mechanical-keys.wav", "pantograph-keys.wav", "capacitive-keys.wav", "desk-reflections.wav"]) {
  const audio = await readFile(`src/client/audio/${file}`, "base64");
  if (!script.includes(`data:audio/wav;base64,${audio}`)) {
    throw new Error(`Missing embedded audio: ${file}`);
  }
}

const icon = (await readFile("public/apple-touch-icon.png")).toString("base64");
const out = "dist/physics-preview";
await mkdir(out, { recursive: true });
for (const [topic, { title }] of Object.entries(CHALLENGES)) {
  const html = `<!doctype html>
<html lang="ja" data-topic="${topic}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'">
  <title>${title} | 打鍵部</title>
  <link rel="icon" href="data:image/png;base64,${icon}">
  <style>${css}</style>
</head>
<body><div id="root"></div><script type="module">${script.replace(/<\/script/gi, "<\\/script")}</script></body>
</html>`;
  const destination = `${out}/${title}.html`;
  await writeFile(destination, html);
  console.log(destination);
}
