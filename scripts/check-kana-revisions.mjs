import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compileKanaTraining } from "./kana-training.ts";
import { checkKanaPublication, checkKanaRevisions, parseKanaLedger, proposeKanaLedger } from "./kana-training-revisions.ts";

const path = "data/kana-training-revisions.json";
const source = "data/kana-training.json";
const course = compileKanaTraining(JSON.parse(readFileSync(source, "utf8")));
const [flag, value, ...extra] = process.argv.slice(2);
const ledger = () => JSON.parse(readFileSync(path, "utf8"));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function published(ref) {
  const base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
  // Compare with the finger assignments at publication. Today's compiler
  // may no longer accept the old exercises.
  return git("ls-tree", "--name-only", base, "--", path)
    ? parseKanaLedger(JSON.parse(git("show", base + ":" + path)))
    : null;
}

if ((flag !== undefined && (!["--next", "--against"].includes(flag) || !value?.trim())) ||
  (extra.length && !(flag === "--next" && extra.length === 2 && extra[0] === "--against" && extra[1].trim()))) {
  throw new Error('使い方　--against <公開コミット> または --next "変更の理由" [--against <公開コミット>]');
}
if (flag === "--next") {
  const previous = extra.length ? published(extra[1]) : parseKanaLedger(ledger());
  const proposal = proposeKanaLedger(course, previous, value);
  console.log(JSON.stringify(proposal, null, 2));
} else {
  const book = checkKanaRevisions(course, ledger());
  if (flag) checkKanaPublication(course, book, published(value));
  console.log("かな入力の教材と課題の版が台帳と一致しました。");
}
