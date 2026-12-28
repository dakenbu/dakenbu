import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { challengeWords } from "./challenge-words.ts";
import { trainingPreload } from "./training-preload.ts";

const speakers = [
  ["男性A", "低めで穏やか"], ["男性B", "張りのある声"], ["男性C", "高めで爽やか"],
  ["女性A", "高めで明るい"], ["女性B", "やわらかな声"], ["女性C", "元気で軽快"],
];
const samples = ["good-0", "done-5", "heckle-0"];

// Short, distinct PCM tones so both browser playback paths decode real bytes
// and the build cannot deduplicate different speakers or lines.
function wav(hz, id) {
  const rate = 8000;
  // The endurance check pauses a time announcement while it is still playing.
  const frames = id.startsWith("time-") ? 2 * rate : rate / 4;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < frames; i++) bytes.writeInt16LE(500 * Math.sin(2 * Math.PI * hz * i / rate), 44 + 2 * i);
  return bytes;
}

export async function buildCheerFixtures(client = resolve("src/client"), { fullSpeaker, prepareAudio } = {}) {
  if (fullSpeaker && !speakers.some(([name]) => name === fullSpeaker)) throw new Error("Unknown speaker: " + fullSpeaker);
  const ids = fullSpeaker
    ? compileCheers(readFileSync("data/training-cheers.csv", "utf8")).map(line => line.id)
    : samples;
  const root = mkdtempSync(join(tmpdir(), "dakenbu-cheers-"));
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    const local = join(client, "audio/cheers");
    const audio = join(root, "src/client/audio/cheers");
    // Exclude local voices and copy linked parents. Preserving an audio/
    // symlink would write the samples back into the source tree.
    cpSync(client, join(root, "src/client"), {
      recursive: true, dereference: true, filter: path => path !== local,
    });
    copyFileSync("index.html", join(root, "index.html"));
    for (const dir of ["src/shared", "data", "node_modules"]) symlinkSync(resolve(dir), join(root, dir), "dir");
    for (const [i, [name, description]] of speakers.entries()) {
      if (fullSpeaker && name !== fullSpeaker) continue;
      const folder = join(audio, "test-" + i);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "name.txt"), name);
      writeFileSync(join(folder, "description.txt"), description);
      // Keep each speaker in a separate frequency band, even for the full script.
      ids.forEach((id, j) => writeFileSync(join(folder, id + ".wav"), wav(320 + 60 * (i + j / ids.length), id)));
    }
    prepareAudio?.(audio);
    // Exercise the real Vite globs without loading the Cloudflare deployment plugin.
    await build({
      root, configFile: false, envDir: false, publicDir: false, cacheDir: join(root, ".vite"),
      plugins: [challengeWords(), trainingPreload, react(), tailwindcss()],
      define: { "import.meta.env.APP_URL": '""' }, logLevel: "warn",
    });
    return { assets: join(root, "dist"), audio, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
