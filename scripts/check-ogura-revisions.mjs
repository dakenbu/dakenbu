import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const pilotFile = "data/classics/pilot.json";
const oguraFile = "data/classics/ogura.json";

export function assembleOgura({ pilot, additions }) {
  if (!Array.isArray(pilot) || !Array.isArray(additions)) throw new Error("百人一首の教材は配列で指定してください");
  if (pilot.length !== 3 || additions.length !== 97) {
    throw new Error("pilot.json に第1〜3番、ogura.json に第4〜100番を一首ずつ収録してください");
  }
  const poems = [...pilot, ...additions];
  for (const [i, poem] of poems.entries()) {
    const number = i + 1;
    const id = `ogura-${String(number).padStart(3, "0")}`;
    if (poem?.number !== number || poem.id !== id) throw new Error(`第${number}番（${id}）の歌番号または固定IDが不正です`);
    if (!Number.isSafeInteger(poem.revision) || poem.revision < 1) throw new Error(`第${number}番の教材版が不正です`);
  }
  return poems;
}

export function checkOguraRevisions(previous, current) {
  const before = assembleOgura(previous);
  for (const poem of assembleOgura(current)) {
    const old = before[poem.number - 1];
    if (poem.revision < old.revision) {
      throw new Error(`第${poem.number}番の教材版が後退しました（${old.revision} → ${poem.revision}）`);
    }
    if (poem.revision === old.revision && !isDeepStrictEqual(poem, old)) {
      throw new Error(`第${poem.number}番の内容が変わりました。教材版を${old.revision}から上げてください`);
    }
  }
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const load = read => ({ pilot: JSON.parse(read(pilotFile)), additions: JSON.parse(read(oguraFile)) });

if (import.meta.main) {
  const [flag, ref, ...extra] = process.argv.slice(2);
  if (flag !== "--against" || !ref?.trim() || extra.length) {
    throw new Error("使い方　node scripts/check-ogura-revisions.mjs --against <公開コミット>");
  }
  const base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  console.log(`百人一首の照合元　${base}`);
  const current = load(path => readFileSync(path, "utf8"));
  const files = git("ls-tree", "--name-only", base, "--", pilotFile, oguraFile).trim();
  if (!files) {
    assembleOgura(current);
    console.log("照合元は教材導入前です。初版として全100首の番号・固定ID・教材版を確認しました。");
  } else {
    if (files.split("\n").length !== 2) throw new Error("照合元の pilot.json と ogura.json の片方がありません");
    const previous = load(path => git("cat-file", "blob", `${base}:${path}`));
    checkOguraRevisions(previous, current);
    console.log("百人一首の全100首を照合し、教材版の整合を確認しました。");
  }
}
