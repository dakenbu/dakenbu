// Print the complete next ledger for review without modifying the source files.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compileTrainingCourse } from "../src/shared/training-course.ts";
import { checkPublication, checkTrainingRevisions, ledger, proposeRelease, trainingSnapshot, updateLedger } from "./training-revisions.ts";

const read = path => readFileSync("data/" + path, "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const book = ledger.parse(JSON.parse(read("training-revisions.json")));
const course = compileTrainingCourse(JSON.parse(read("training.json")), read("training.csv"));
const [flag, value, ...ids] = process.argv.slice(2);
const files = ["training.json", "training.csv"];
const blobs = flag && git("hash-object", ...files.map(f => "data/" + f)).trim().split("\n");
const source = flag && files.map((file, i) => file + "@" + blobs[i]).join(" ");

function load(entry) {
  const refs = entry.source.split(" ");
  const get = (file, i) => refs.length === 1 ? git("show", entry.source + ":data/" + file)
    : git("cat-file", "blob", refs[i].split("@")[1]);
  const original = entry.source === source ? course : compileTrainingCourse(JSON.parse(get("training.json", 0)), get("training.csv", 1));
  const snapshot = trainingSnapshot(original);
  if (snapshot.digest !== entry.digest) throw new Error("公開台帳と元の教材が一致しません");
  return snapshot;
}

function compare(ref) {
  const base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  const path = "data/training-revisions.json";
  const previous = git("ls-tree", "--name-only", base, "--", path).trim()
    ? ledger.parse(JSON.parse(git("show", base + ":" + path))) : { releases: [book.releases[0]] };
  const before = compileTrainingCourse(JSON.parse(git("show", base + ":data/training.json")), git("show", base + ":data/training.csv"));
  checkTrainingRevisions(before, previous);
  checkPublication(previous.releases, book.releases, load);
  // Headings and shared notes can also describe a change in fingering.
  for (const [i, stage] of course.entries()) {
    const old = before[i];
    const affected = stage.lessons.filter(l => old.title !== stage.title || old.note !== stage.note ||
      old.lessons.find(item => item.id === l.id)?.title !== l.title);
    if (affected.length) console.log(`見出し・説明を変更した課題　${affected.map(l => l.id).join("、")}。運指を変えた場合は版を確認してください。`);
  }
}

if (!flag || (flag === "--against" && value && !ids.length)) {
  checkTrainingRevisions(course, book);
  if (flag) compare(value);
  await import("./check-kana-revisions.mjs");
  console.log("基礎練習の課題、教材の版、力だめしが公開台帳と一致しました。");
} else {
  if (flag === "--caption") ids.unshift(flag);
  const split = ids.indexOf("--caption");
  const corrections = split < 0 ? [] : ids.splice(split).slice(1);
  if (!["--next", "--caption"].includes(flag) || !value?.trim() || (split >= 0 && !corrections.length))
    throw new Error('使い方　--against <公開コミット>、--next "理由" [運指だけ変えた課題ID …] [--caption 課題ID …]、--caption "理由" 課題ID …');
  const edit = { source, reason: value };
  if (ids.length) edit.movementOnly = ids;
  if (corrections.length) edit.corrections = corrections;
  const proposal = proposeRelease(book.releases, trainingSnapshot(course), edit, load);
  if (flag === "--caption" && Object.keys(proposal.lessons).some(id => !corrections.includes(id)))
    throw new Error("版の変更を含む場合は --next を使用してください");
  console.log(JSON.stringify(updateLedger(book.releases, proposal), null, 2));
}
