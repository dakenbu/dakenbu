import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runnerImport } from "vite";
import { z } from "zod";
import { levels } from "../src/client/practice/manuscript.ts";

// Load the browser's engine, without importing the catalog or any unrelated JSON drafts.
const { module: { JapaneseTypingEngine, normalizeReading } } = await runnerImport("./src/shared/typing-engine.ts");
const { module: { createWordEngine } } = await runnerImport("./src/shared/word-typing.ts");

const text = z.string().min(1).refine(s => s.trim() === s && !/[\r\n\t]/.test(s), "前後の空白や改行を除いてください");
const manuscript = z.strictObject({
  title: text, subject: text, level: z.enum(levels),
  segments: z.array(z.strictObject({
    display: text, reading: text, alternatives: z.array(text).optional(),
  })).min(1),
  references: z.array(z.strictObject({
    title: text, citation: text, url: text, page: z.number().int().positive().optional(), locator: text.optional(),
  })).optional(),
});

function check(file, raw) {
  const parsed = manuscript.safeParse(raw, { error: z.locales.ja().localeError });
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(({ path, message }) => {
      const [key, index, ...field] = path;
      const where = typeof index === "number"
        ? [key === "segments" ? "区間" : "参考文献", index + 1, ...field] : path;
      return [...where, message].join(" ");
    }).join("\n"));
  }
  const { title, level, references = [], segments } = parsed.data;
  const links = new Set();
  for (const [i, ref] of references.entries()) {
    const url = URL.canParse(ref.url) && new URL(ref.url);
    if (!url || url.protocol !== "https:" || url.username || url.password || (ref.page && ref.url.includes("#"))) {
      throw new Error("参考文献 " + (i + 1) + " の HTTPS URL とページ指定を確認してください。");
    }
    if (ref.page) url.hash = "page=" + ref.page;
    if (links.has(url.href)) throw new Error("参考文献 " + (i + 1) + " のリンクが重複しています。");
    links.add(url.href);
  }

  let keys = 0;
  const punctuation = s => s.replace(/[^、。]/g, "");
  for (const [i, word] of segments.entries()) {
    const where = "区間 " + (i + 1) + "「" + word.display + "」";
    const readings = [word.reading, ...(word.alternatives ?? [])].map(normalizeReading);
    if (new Set(readings).size !== readings.length) throw new Error(where + "の読みが重複しています。");
    for (const [n, reading] of readings.entries()) {
      if (punctuation(word.display) !== punctuation(reading)) {
        throw new Error(where + "の句読点が「" + reading + "」と一致しません。");
      }
      const engine = createWordEngine(word, { digits: true });
      const guide = (n === 0 ? engine : new JapaneseTypingEngine(reading)).getDisplayState().remainingRomaji;
      if (!/^[ -~]+$/.test(guide) || ![...guide].every(k => engine.inputKey(k).accepted) ||
          !engine.isCompleted() || engine.getDisplayState().reading !== reading) {
        throw new Error(where + "を「" + reading + "」で最後まで入力できません。");
      }
      if (n === 0) keys += guide.length;
      if (/^[ぁぃぅぇぉゃゅょゎっー、。]|[んっ]$/.test(reading)) {
        console.warn(file, where + "の区切りを確認してください。");
      }
    }
  }
  const length = segments.reduce((sum, s) => sum + [...s.display].length, 0);
  if (length < 400 || length > 800) console.warn(file, "本文の目安は400〜800字です。");
  if (!references.length) console.warn(file, "参考文献がありません。解説に使った資料を確認してください。");
  console.log(file, level, title, length + "字", segments.length + "区間", "標準ガイド" + keys + "打", "参考文献" + links.size + "件");
}

const dir = resolve("data/practice");
const published = new Set(readdirSync(dir).filter(name => name.endsWith(".json")));
const args = process.argv.slice(2);
const seen = new Set();
for (const file of args.length ? args : [...published].sort().map(name => join("data/practice", name))) {
  try {
    const name = basename(file);
    if (!/^[a-z][a-z0-9-]*\.json$/.test(name)) throw new Error("ファイル名を英小文字で始まる ID と .json にしてください。");
    if (seen.has(name)) throw new Error("指定した原稿の ID が重複しています。");
    seen.add(name);
    if (published.has(name) && dirname(resolve(file)) !== dir) {
      console.warn(file, "同じ ID の掲載原稿があります。改稿かどうか確認してください。");
    }
    check(file, JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    console.error(file, error.message);
    process.exitCode = 1;
  }
}
