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
  const existing = readdirSync("data/practice").find(name => name.endsWith(".json") && name !== "window-1-light.json");
  const first = draft("window-1-light.json", { level: "教養編" });
  const third = draft(existing ?? "window-3-light.json", { references: [ref] });
  const { status, stdout, stderr } = check(first, third);
  expect(status, stderr).toBe(0);
  expect(stdout).toContain(first + " 教養編");
  expect(stdout).toContain(third + " 専門編");
  if (existing) expect(stderr).toContain(third + " 同じ ID の掲載原稿があります");
});

it("reports each malformed draft and also checks the remaining files", () => {
  const segment = (display, reading, alternatives) => ({ segments: [{ display, reading, alternatives }] });
  const broken = draft("broken.json");
  writeFileSync(broken, "{");
  const { status, stdout, stderr } = check(
    broken,
    draft("Bad ID.json"),
    draft("level.json", { level: "初級" }),
    draft("empty.json", { segments: [] }),
    draft("typo.json", { refernces: [] }),
    draft("punctuation.json", segment("雨。", "あめ。", ["あま、"])),
    draft("kana.json", segment("雨", "あめ", ["アメ"])),
    draft("unsupported.json", segment("雨", "雨")),
    draft("prefix.json", segment("愛", "あい", ["あ"])),
    draft("scheme.json", { references: [{ ...ref, url: "http://example.org" }] }),
    draft("hash.json", { references: [{ ...ref, url: ref.url + "#page=2" }] }),
    draft("page.json", { references: [{ ...ref, page: 0 }] }),
    draft("duplicate.json", { references: [ref, { ...ref, page: undefined, url: ref.url + "#page=3" }] }),
    draft("same.json", { references: [ref] }),
    draft("same.json"),
  );
  expect(status).toBe(1);
  for (const name of ["broken", "Bad ID", "level", "empty", "typo", "scheme", "hash", "page", "duplicate"]) {
    expect(stderr).toContain(name + ".json");
  }
  expect(stderr).toMatch(/punctuation\.json 区間 1.*句読点/);
  expect(stderr).toMatch(/kana\.json 区間 1.*重複/);
  expect(stderr).toMatch(/unsupported\.json 区間 1.*入力できません/);
  expect(stderr).toMatch(/prefix\.json 区間 1.*入力できません/);
  expect(stderr).toMatch(/same\.json .*ID が重複/);
  expect(stdout).toContain("same.json 専門編");
});
