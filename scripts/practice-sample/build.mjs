import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { build } from "esbuild";

const [manuscript, instructions, manifest] = process.argv.slice(2);
if (!manuscript || !instructions) {
  console.error("使い方: node scripts/practice-sample/build.mjs 原稿.json 指示.json [挿絵.json] > 出力.html");
  process.exit(1);
}

const read = path => readFileSync(path, "utf8");
const { title, segments, references } = JSON.parse(read(manuscript));
const { roles, shortRoles, author, notes, credit } = JSON.parse(read(instructions));
const validRoles = pattern =>
  typeof pattern === "string" && pattern.length === segments.length && /^[rt]*v{5}$/.test(pattern);
if (!validRoles(roles)) {
  console.error("roles は区間数と同じ長さで、読む r、打つ t に続けて末尾の五句を vvvvv としてください。");
  process.exit(1);
}
if (shortRoles !== undefined &&
    (!validRoles(shortRoles) || [...shortRoles].some((role, i) => role === "t" && roles[i] !== "t"))) {
  console.error("shortRoles は roles と同じ長さの文字列で、末尾は vvvvv、その前は r か t にしてください。t は roles が t の区間だけに使えます。");
  process.exit(1);
}

// 各断片は行頭にも行末にも来る。括弧と引用符は Unicode の開き・閉じを使う。
const forbiddenStart = /^[、。，．､｡,.！？!?\p{Pe}\p{Pf}ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰ-ㇿｧ-ｯ\u{1B130}-\u{1B16F}]/u;
const forbiddenEnd = /[\p{Ps}\p{Pi}]$/u;
const hasVisibleChar = text => /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}]/u.test(text);
function isForbidden(char, rule) {
  if (rule.test(char)) return true;
  // 「…」が「...」のように複数の文字に展開される場合は原字だけで判定する。
  const normalized = char.normalize("NFKC");
  return [...normalized].length === 1 && rule.test(normalized);
}

for (const [i, segment] of segments.entries()) {
  for (const key of ["display", "reading"]) {
    const field = `${key}Phrases`;
    const phrases = segment[field];
    if (phrases === undefined) continue;
    const fail = message => {
      console.error(`区間${i + 1} の ${field}: ${message}`);
      process.exit(1);
    };
    if (roles[i] === "v") fail("末尾の五句には指定できません。");
    if (!Array.isArray(phrases) || !phrases.length ||
        phrases.some(p => typeof p !== "string" || !hasVisibleChar(p))) {
      fail("空でない文字列を一つ以上並べてください。");
    }
    if (phrases.join("") !== segment[key]) fail(`連結した文字列が ${key} と一致しません。`);
    for (const phrase of phrases) {
      const chars = [...phrase];
      if (isForbidden(chars.find(hasVisibleChar), forbiddenStart) ||
          isForbidden(chars.findLast(hasVisibleChar), forbiddenEnd)) {
        fail("断片の先頭または末尾が禁則に反しています。");
      }
    }
  }
}

const cues = manifest ? JSON.parse(read(manifest)) : [];
if (shortRoles && cues.some(({ from }) => !Number.isInteger(from) || shortRoles[from - 1] !== "t")) {
  console.error("挿絵の from は shortRoles と roles の両方で t の区間を指定してください（1起算）。");
  process.exit(1);
}
const illustrations = cues.map(({ src, ...cue }) => ({
  ...cue,
  src: `data:image/webp;base64,${readFileSync(resolve(dirname(manifest), src), "base64")}`,
}));

const { outputFiles } = await build({
  entryPoints: ["scripts/practice-sample/reader.js"],
  bundle: true,
  platform: "browser",
  format: "iife",
  write: false,
  minify: true,
  define: { ILLUSTRATIONS: illustrations.length ? "SAMPLE.illustrations" : "null" },
});

// esbuild がエスケープを戻さないよう、入力データだけをバンドル後に渡す。
const sample = JSON.stringify({
  title, roles, shortRoles, author, notes, credit, references, illustrations,
  segments: segments.map(({ display, reading, alternatives, displayPhrases, readingPhrases }) =>
    ({ display, reading, alternatives, displayPhrases, readingPhrases })),
}).replaceAll("<", "\\u003c");

let template = read("scripts/practice-sample/page.html");
if (illustrations.length) {
  template = template
    .replace("default-src 'none'", "default-src 'none'; img-src data:")
    .replace("</style>", () => `${read("scripts/practice-sample/illustrations.css")}</style>`);
}
const html = template
  .replace("<!-- LICENSE -->", () => `<!--\n${read("LICENSE")}-->`)
  .replace("/* reader */", () => `(SAMPLE => {\n${outputFiles[0].text}})(${sample});`);
process.stdout.write(html);
