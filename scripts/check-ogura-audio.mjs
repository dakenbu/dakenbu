// Run explicitly on the recording checkout, never as a public build prerequisite.
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assembleOgura } from "./check-ogura-revisions.mjs";

const read = file => JSON.parse(readFileSync(join(import.meta.dirname, "../data/classics", file), "utf8"));
const poems = assembleOgura({ pilot: read("pilot.json"), additions: read("ogura.json") });
const expected = new Map([["koto.mp3", "琴"]]);
for (const [voice, prefix] of [["男性A", "male-a_"], ["女性C", ""], ["女性D", "female-d_"]]) {
  for (const { number, revision } of poems) {
    const stem = prefix + String(number).padStart(3, "0") + "_" + revision;
    for (let i = 1; i <= 5; i++) expected.set(stem + "_" + i + ".mp3", voice);
  }
}

export function decodesAsMp3(path) {
  // Decode through the last frame. A correct extension or ID3 tag alone is insufficient.
  const result = spawnSync("ffprobe", ["-v", "error", "-protocol_whitelist", "file",
    "-select_streams", "a:0", "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames:format=format_name",
    "-of", "json", path], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.trim()) return false;
  const { format, streams } = JSON.parse(result.stdout);
  return format?.format_name === "mp3" && streams?.[0]?.codec_name === "mp3" && Number(streams[0].nb_read_frames) > 0;
}

export function checkOguraAudio(root, decodes = decodesAsMp3) {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return ["収録フォルダがありません。"];
  const missing = new Map(expected);
  const problems = [];
  for (const file of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, file.name);
    if (!missing.delete(file.name)) problems.push("対象外　" + file.name);
    else if (!file.isFile() || !lstatSync(path).size) problems.push("通常のファイルでないか空　" + file.name);
    else if (!decodes(path)) problems.push("MP3として再生不可　" + file.name);
  }
  for (const [name, voice] of missing) problems.push(`不足　${voice}　${name}`);
  return problems;
}

if (import.meta.main) {
  const problems = checkOguraAudio(join(import.meta.dirname, "../src/client/audio/cheers/_ogura"));
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("百人一首　琴1件・朗読3人分（各500件）のファイル名、教材版、MP3の再生を確認しました。");
  }
}
