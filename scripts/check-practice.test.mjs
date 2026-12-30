import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

function check(...files) {
  const result = spawnSync(process.execPath, ["scripts/check-practice.mjs", ...files], { encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

const sample = {
  title: "窓辺の光景", subject: "例", level: "専門編",
  segments: [{ display: "窓が", reading: "まどが" },
    { display: "開いた。", reading: "ひらいた。", alternatives: ["あいた。"] }],
};
const ref = { title: "実験の図", citation: "書誌", url: "https://example.org/paper.pdf", page: 3 };

function draft(name, fields = {}) {
  const dir = mkdtempSync(join(tmpdir(), "practice-check-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ ...sample, ...fields }));
  return path;
}

it("checks every published manuscript by default", () => {
  const { status, stdout, stderr } = check();
  expect(status, stderr).toBe(0);
  for (const file of readdirSync("data/practice").filter(name => name.endsWith(".json"))) {
    expect(stdout).toContain(file);
  }
});

it("checks a standalone draft outside the catalog without editing it or requiring all three levels", () => {
  const file = draft("window-3-light.json");
  const { status, stdout, stderr } = check(file);
  expect(status, stderr).toBe(0);
  expect(stdout).toContain("専門編 窓辺の光景 6字 2区間 標準ガイド14打 参考文献0件");
  expect(stderr).toContain("400〜800字");
  expect(stderr).toContain("参考文献がありません");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(sample);
});

it("checks a nonconsecutive pair of levels and flags an existing ID for review", () => {
  const published = new Set(readdirSync("data/practice").filter(name => /^[a-z][a-z0-9-]*\.json$/.test(name)));
  const [existing, another] = published;
  expect(existing, "a published manuscript is required to check ID reuse").toBeDefined();
  let n = 1;
  let unused;
  do {
    unused = `window-${n++}-light.json`;
  } while (published.has(unused));
  const first = draft(unused, { level: "教養編" });
  const third = draft(existing, { references: [ref] });
  const cases = [[third], [first], [first, third], [third, first]];
  if (another) cases.push([third, first, draft(another, { references: [ref] })]);
  for (const files of cases) {
    const { status, stdout, stderr } = check(...files);
    expect(status, stderr).toBe(0);
    expect(stdout.includes(first + " 教養編")).toBe(files.includes(first));
    expect(stdout.includes(third + " 専門編")).toBe(files.includes(third));
    const warned = Array.from(stderr.matchAll(/^(.*) 同じ ID の掲載原稿があります/gm), match => match[1]);
    expect(warned).toEqual(files.filter(file => file !== first));
  }
});

it("reports each malformed draft and also checks the remaining files", () => {
  const segment = (display, reading, alternatives) => ({ segments: [{ display, reading, alternatives }] });
  const broken = draft("broken.json");
  writeFileSync(broken, "{");
  const valid = draft("same.json", { references: [ref] });
  const invalid = [
    [broken, /JSON/],
    [draft("Bad ID.json"), /ファイル名を英小文字で始まる ID/],
    [draft("level.json", { level: "初級" }), /level 無効な選択/],
    [draft("empty.json", { segments: [] }), /segments .*1要素以上/],
    [draft("typo.json", { refernces: [] }), /認識されていないキー.*refernces/],
    [draft("punctuation.json", segment("雨。", "あめ。", ["あま、"])), /区間 1.*句読点/],
    [draft("kana.json", segment("雨", "あめ", ["アメ"])), /区間 1.*重複/],
    [draft("unsupported.json", segment("雨", "雨")), /区間 1.*入力できません/],
    [draft("prefix.json", segment("愛", "あい", ["あ"])), /区間 1.*入力できません/],
    [draft("scheme.json", { references: [{ ...ref, url: "http://example.org" }] }), /参考文献 1 の HTTPS URL/],
    [draft("hash.json", { references: [{ ...ref, url: ref.url + "#page=2" }] }), /参考文献 1 の HTTPS URL とページ指定/],
    [draft("page.json", { references: [{ ...ref, page: 0 }] }), /参考文献 1 page .*0より大きい/],
    [draft("duplicate.json", { references: [ref, { ...ref, page: undefined, url: ref.url + "#page=3" }] }),
      /参考文献 2 のリンクが重複/],
  ];
  const repeated = draft("same.json");
  const { status, stdout, stderr } = check(...invalid.map(([file]) => file), valid, repeated);
  expect(status).toBe(1);
  const messages = stderr.split("\n");
  for (const [file, reason] of [...invalid, [repeated, /ID が重複/]]) {
    const reasons = messages.filter(line => line.startsWith(file + " ")).map(line => line.slice(file.length + 1));
    expect(reasons, file).toContainEqual(expect.stringMatching(reason));
    expect(stdout).not.toContain(file);
  }
  expect(stdout).toContain(valid + " 専門編");
});
