import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { collectVoices } from "../src/shared/cheer-voices.ts";
import { compileCheers } from "../src/shared/training-cheers.ts";

const { values: { missing } } = parseArgs({ options: { missing: { type: "string" } } });
const root = join(import.meta.dirname, "../src/client/audio/cheers");
const csv = readFileSync(join(import.meta.dirname, "../data/training-cheers.csv"), "utf8");
const lines = compileCheers(csv);
const folders = lstatSync(root, { throwIfNoEntry: false })
  ? readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name !== ".git" && d.name !== "_ogura").map(d => d.name)
  : [];
const labels = {};
const files = {};
const problems = [];

for (const folder of folders) {
  for (const file of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (file.name.startsWith(".")) continue;
    const key = folder + "/" + file.name;
    const path = join(root, key);
    if (!file.isFile() || !statSync(path).size) problems.push(key);
    else if (file.name === "name.txt" || file.name === "description.txt") labels[key] = readFileSync(path, "utf8");
    else files[key] = key;
  }
}

const voices = collectVoices(lines, labels, files);
const used = new Set(voices.flatMap(voice => [...voice.clips.values()]));
for (const file of Object.keys(files)) if (!used.has(file)) problems.push(file);
for (const folder of folders) if (!voices.some(v => v.id === folder)) problems.push(folder + "/");

if (problems.length) {
  console.error("応援に使えないファイルや話者があります。表示名・話者ID・台詞ID・拡張子・重複を確認してください。");
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else if (missing !== undefined) {
  const voice = voices.find(v => v.id === missing);
  if (!voice) {
    console.error("指定した話者が見つかりません。");
    process.exitCode = 1;
  } else {
    const [header, ...rows] = csv.trim().split(/\r?\n/);
    console.log([header, ...rows.filter((_, i) => !voice.clips.has(lines[i].id))].join("\n"));
  }
} else {
  console.log(`台詞 ${lines.length}件、話者 ${voices.length}人`);
  for (const { id, name, clips } of voices) {
    console.log(`${id}（${name}） 収録済み ${clips.size}件、未収録 ${lines.length - clips.size}件`);
  }
}
