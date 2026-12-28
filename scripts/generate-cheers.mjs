import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { compileCheers } from "../src/shared/training-cheers.ts";

const root = join(import.meta.dirname, "../src/client/audio/cheers");
const lines = compileCheers(readFileSync(join(import.meta.dirname, "../data/training-cheers.csv"), "utf8"));
const usage = `npm run cheers:generate -- --voice <Fish AudioのModel ID> [オプション]
  --speaker <ID>      保存先フォルダ名（省略時はModel ID）
  --name <表示名>     新しい話者の表示名（省略時はフォルダ名）
  --model <モデル>    s3-pro-free（既定）または s3-pro
  --only <台詞ID>     1件だけ生成（例 good-0）
  --force             既存のMP3も再生成（WAVは常に保持）
  --dry-run           通信・書き込みなしで生成予定を表示
実行には環境変数 FISH_API_KEY が必要です。s3-pro を指定すると利用料が発生する場合があります。`;

function fileInfo(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error(`通常ファイルではありません: ${path}`);
  return info;
}

// Keep interrupted downloads and failed writes out of Vite's audio glob.
function save(path, bytes) {
  const temp = join(dirname(path), "." + randomUUID() + ".tmp");
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// An ID3 tag alone doesn't contain audio. Check for a Layer III frame after it.
function hasMp3Header(bytes) {
  let offset = 0;
  if (bytes.toString("latin1", 0, 3) === "ID3") {
    if (bytes.length < 10) return false;
    const size = bytes.subarray(6, 10).reduce((sum, byte) => sum * 128 + byte, 0);
    offset = 10 + size;
  }
  return bytes.length >= offset + 4 && bytes[offset] === 0xff && (bytes[offset + 1] & 0xe6) === 0xe2;
}

async function synthesize(text, voice, model, key) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", model },
      body: JSON.stringify({ text, reference_id: voice, format: "mp3" }),
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 429 && attempt < 3) {
        const seconds = Number(response.headers.get("retry-after")) || 2 ** (attempt + 1);
        if (seconds > 0 && seconds <= 120) {
          console.warn(`利用制限のため ${seconds} 秒後に再試行します。`);
          await sleep(seconds * 1000);
          continue;
        }
      }
      throw new Error(`Fish Audio HTTP ${response.status}（APIキー・話者・利用枠を確認してください）`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!hasMp3Header(bytes)) throw new Error("MP3音声が返りませんでした");
    return bytes;
  }
}

export async function generateCheers(args, directory = root) {
  const { values: options } = parseArgs({ args, options: {
    voice: { type: "string" }, speaker: { type: "string" }, name: { type: "string" },
    model: { type: "string", default: "s3-pro-free" }, only: { type: "string" },
    force: { type: "boolean" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (options.help) return console.log(usage);
  const { voice, speaker = voice, name, only, model, force } = options;
  if (!voice || !/^[a-zA-Z0-9_-]+$/.test(voice)) throw new Error(usage);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(speaker)) throw new Error("--speaker は英小文字か数字で始め、英小文字・数字・ハイフン・下線を使ってください");
  if (!["s3-pro", "s3-pro-free"].includes(model)) throw new Error(usage);
  if (name !== undefined && (!name.trim() || /[\r\n]/.test(name))) throw new Error("--name は1行で指定してください");
  const selected = lines.filter(line => only === undefined || line.id === only);
  if (!selected.length) throw new Error("--only には台本にある台詞IDを指定してください");

  const folder = join(directory, speaker);
  const info = lstatSync(folder, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("話者の保存先がディレクトリではありません");
  const label = join(folder, "name.txt");
  const current = fileInfo(label) && readFileSync(label, "utf8").trim();
  if (current && name && name.trim() !== current) throw new Error("既存の表示名と異なります。--speaker と name.txt を確認してください");
  const pending = selected.filter(({ id }) => {
    const wav = fileInfo(join(folder, id + ".wav"));
    const mp3 = fileInfo(join(folder, id + ".mp3"));
    if (wav && (!wav.size || mp3)) throw new Error(`${id}: 空のWAVまたは音声の重複があります`);
    return !wav && (force || !mp3?.size);
  });
  console.log(`${speaker} (${model}) 生成予定 ${pending.length}件、スキップ ${selected.length - pending.length}件`);
  if (options["dry-run"]) {
    for (const { id, text } of pending) console.log(`${id}.mp3  ${text}`);
    return;
  }
  const key = process.env.FISH_API_KEY?.trim();
  if (pending.length && !key) throw new Error("環境変数 FISH_API_KEY を設定してください");
  const ensureLabel = () => {
    if (!current) save(label, (name?.trim() ?? speaker) + "\n");
  };
  if (!pending.length) return ensureLabel();
  for (const [index, { id, text }] of pending.entries()) {
    try {
      const bytes = await synthesize(text, voice, model, key);
      if (!info && index === 0) {
        mkdirSync(directory, { recursive: true });
        mkdirSync(folder);
      }
      save(join(folder, id + ".mp3"), bytes);
      if (index === 0) ensureLabel();
      console.log(`[${index + 1}/${pending.length}] ${id}.mp3  ${text}`);
    } catch (error) {
      throw new Error(`${id} で停止しました。保存済みの音声は残ります。 ${error.message}`);
    }
  }
}

if (import.meta.main) {
  generateCheers(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
