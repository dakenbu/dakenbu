import { isUtf8 } from "node:buffer";
import { hash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const image = /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico|tiff?)$/i;
const minTextLength = 12;

function reference(path) {
  return new RegExp("(?<![\\w.-])" + RegExp.escape(path) + "(?![\\w.-])");
}

function collectValues(bytes, markers) {
  let document;
  try {
    document = JSON.parse(bytes.toString());
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // 書きかけでもファイル名とバイト列の照合は残す。
    return;
  }
  if (!document || typeof document !== "object") return;

  const identifiers = [];
  const longTexts = [];
  function collectFields(parent) {
    for (const [key, value] of Object.entries(parent)) {
      // 参考文献やクレジットは公開教材と共通することがある。
      if (/^(references|credits?)$/i.test(key)) continue;
      if (value && typeof value === "object") collectFields(value);
      if (typeof value !== "string") continue;
      const text = value.trim();
      if (image.test(text)) markers.set(basename(text), "value");
      else if (parent === document && /^(id|slug|title)$/i.test(key)) {
        const minIdLength = /^[a-z]+$/i.test(text) ? minTextLength : 4;
        if (text.length >= minIdLength) identifiers.push(text);
      } else if (Array.isArray(parent) && text.length >= minTextLength) longTexts.push(text);
    }
  }
  collectFields(document);
  const values = identifiers.length ? identifiers : longTexts;
  for (const value of values) markers.set(value, "value");
  // 短い語は単独で探さず、まとまった JSON の埋め込みを調べる。
  if (!values.length) {
    const json = JSON.stringify(document);
    if (json.length >= minTextLength) markers.set(json, "JSON");
  }
}

function decodeUnicode(text) {
  return text.replace(/\\u(?:([\da-fA-F]{4})|\{([\da-fA-F]{1,6})\})/g, (escape, fixed, braced) => {
    const code = parseInt(fixed ?? braced, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

export function assertNoDrafts(assets, drafts) {
  const references = [/practice-drafts/];
  const markers = new Map();
  const copies = new Map();
  for (const file of existsSync(drafts) ? readdirSync(drafts, { recursive: true }) : []) {
    const isImage = image.test(file);
    if (!isImage && !file.endsWith(".json")) continue;
    const bytes = readFileSync(join(drafts, file));
    copies.set(hash("sha256", bytes), isImage ? "image" : "JSON");
    if (isImage) continue;
    const stem = basename(file, ".json");
    if (!/^[a-z]+$/i.test(stem)) {
      markers.set(stem, "ID");
      continue;
    }
    // 英字だけの名前は単独では UI のプロパティ名やクラス名と区別できない。
    references.push(reference(basename(file)));
    if (file !== basename(file)) references.push(reference(file.slice(0, -5)));
    collectValues(bytes, markers);
  }

  // 親ディレクトリより先に、該当する出力ファイルを報告する。
  for (const file of readdirSync(assets, { recursive: true }).reverse()) {
    if (references.some(pattern => pattern.test(file))) throw new Error(file + ": draft path");
    const path = join(assets, file);
    if (!statSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    const copy = copies.get(hash("sha256", bytes));
    if (copy) throw new Error(file + ": draft " + copy);
    if (!isUtf8(bytes)) continue;
    const body = decodeUnicode(bytes.toString());
    if (references.some(pattern => pattern.test(body))) throw new Error(file + ": draft reference");
    for (const [marker, kind] of markers) {
      if (body.includes(marker)) throw new Error(file + ": draft " + kind);
    }
  }
}
