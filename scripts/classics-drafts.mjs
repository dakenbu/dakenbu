import { loadCommentary } from "./ogura-commentary.ts";
import { isUtf8 } from "node:buffer";
import { hash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseSync } from "vite";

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

// The ID already identifies a public poem. Check the prose instead, except
// for strings already used in the public verses, story or validated commentary.
function publishedText(classics, approved) {
  const published = new Set();
  function collect(value, commentary = false) {
    if (typeof value === "string") {
      published.add(value.trim());
      if (commentary) approved.add(value);
    } else if (value && typeof value === "object") Object.values(value).forEach(item => collect(item, commentary));
  }
  for (const name of ["pilot", "ogura", "ogura-story-17/manuscript", "ogura-story-17/choices", "ogura-story-17/scenes"]) {
    const file = join(classics, name + ".json");
    if (existsSync(file)) collect(JSON.parse(readFileSync(file, "utf8")));
  }
  collect(loadCommentary(classics), true);
  return published;
}

// Parse before decoding escapes so escaped quotes cannot become delimiters.
function approvedRanges(source, approved) {
  const { program, errors } = parseSync("asset.js", source);
  if (errors.length) return [];
  const ranges = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "Literal" || (node.type === "TemplateLiteral" && !node.expressions.length)) {
      const value = node.type === "Literal" ? node.value : node.quasis[0].value.cooked;
      if (approved.has(value)) ranges.push([node.start + 1, node.end - 1]);
      return;
    }
    Object.values(node).forEach(visit);
  }
  visit(program);
  // Match offsets in the same Unicode-decoded text as the existing checks.
  let previous = 0, offset = 0;
  return ranges.sort(([a], [b]) => a - b).map(([start, end]) => {
    const left = offset + decodeUnicode(source.slice(previous, start)).length;
    offset = left + decodeUnicode(source.slice(start, end)).length;
    previous = end;
    return [left, offset];
  });
}

function isCommentary(file, stem) {
  if (!/^ogura-(?:0[0-9][1-9]|0[1-9]0|100)$/.test(stem)) return false;
  const parts = file.split("/");
  if (parts[0] !== "ogura-commentary") return false;
  return parts.length === 2 || (parts.length === 4 && [stem, "json"].includes(parts[1]) &&
    /^r(?:0[1-9]|[1-9]\d+)$/.test(parts[2]));
}

function collectCommentary(bytes, stem, published, markers, meanings, prose) {
  let draft;
  try {
    draft = JSON.parse(bytes.toString());
  } catch {
    return; // File references and byte copies are still checked.
  }
  if (typeof draft?.id === "string" && draft.id !== stem) markers.set(draft.id, "ID");
  function collect(value, field, story = false) {
    if (typeof value === "string") {
      const text = value.trim();
      if (!text || published.has(text)) return;
      if (field === "meaning" && text.length < minTextLength) meanings.add(text);
      else if (text.length >= 4) {
        if (story || image.test(text)) markers.set(text, "value");
        else prose.add(text);
      }
    } else if (Array.isArray(value)) {
      value.forEach(item => collect(item, undefined, story));
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (!["id", "references", "poemSource", "term", "reading", "credit", "credits"].includes(key)) {
          collect(item, key, story || key === "story");
        }
      }
    }
  }
  collect(draft);
}

export function assertNoDrafts(assets, drafts) {
  const references = [/practice-drafts/];
  const releasedNames = new Map();
  const meanings = new Set();
  const prose = new Set();
  const approved = new Set();
  const markers = new Map();
  const copies = new Map();
  let published;
  for (const file of existsSync(drafts) ? readdirSync(drafts, { recursive: true }) : []) {
    const isImage = image.test(file);
    if (!isImage && !file.endsWith(".json")) continue;
    const bytes = readFileSync(join(drafts, file));
    copies.set(hash("sha256", bytes), isImage ? "image" : "JSON");
    if (isImage) continue;
    const stem = basename(file, ".json");
    if (basename(drafts) === "practice-drafts" && isCommentary(file, stem)) {
      references.push(reference(file.slice(0, -5)), reference(basename(file)));
      published ??= publishedText(join(drafts, "..", "classics"), approved);
      collectCommentary(bytes, stem, published, markers, meanings, prose);
      continue;
    }
    if (basename(drafts) === "practice-drafts" && file === basename(file)) {
      const released = join(drafts, "..", "practice", file);
      if (existsSync(released) && statSync(released).isFile() && bytes.equals(readFileSync(released))) {
        releasedNames.set(file, reference(file));
        continue;
      }
    }
    if (!/^[a-z]+$/i.test(stem)) {
      markers.set(stem, "ID");
      continue;
    }
    // 英字だけの名前は単独では UI のプロパティ名やクラス名と区別できない。
    references.push(reference(basename(file)));
    if (file !== basename(file)) references.push(reference(file.slice(0, -5)));
    collectValues(bytes, markers);
  }

  const paths = [...references, ...releasedNames.values()];
  const gloss = new RegExp("([\"'`])\\s*([^\"'`\\n]{1," + (minTextLength - 1) + "})\\s*(?=\\1)", "g");
  // 親ディレクトリより先に、該当する出力ファイルを報告する。
  for (const file of readdirSync(assets, { recursive: true }).reverse()) {
    if (paths.some(pattern => pattern.test(file))) throw new Error(file + ": draft path");
    const path = join(assets, file);
    if (!statSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    const copy = copies.get(hash("sha256", bytes));
    if (copy) throw new Error(file + ": draft " + copy);
    if (!isUtf8(bytes)) continue;
    const source = bytes.toString();
    const body = decodeUnicode(source);
    if (references.some(pattern => pattern.test(body))) throw new Error(file + ": draft reference");
    // Vite embeds the public import path. Keep checking bare names and all other paths.
    const withoutImports = body.replace(/(["'`])(?:\.\.\/)*data\/practice\/([^/"'`]+\.json)\1/g,
      (path, _, name) => releasedNames.has(name) ? " " : path);
    for (const pattern of releasedNames.values()) {
      if (pattern.test(withoutImports)) throw new Error(file + ": draft reference");
    }
    // Short glosses can occur inside unrelated UI sentences. Match complete values.
    if (meanings.has(body.trim())) throw new Error(file + ": draft value");
    for (const match of body.matchAll(gloss)) {
      if (meanings.has(match[2].trim())) throw new Error(file + ": draft value");
    }
    for (const [marker, kind] of markers) {
      if (body.includes(marker)) throw new Error(file + ": draft " + kind);
    }
    let ranges;
    for (const text of prose) {
      for (let at = body.indexOf(text); at !== -1; at = body.indexOf(text, at + 1)) {
        ranges ??= approved.size && file.endsWith(".js") ? approvedRanges(source, approved) : [];
        if (!ranges.some(([start, end]) => start <= at && at + text.length <= end)) {
          throw new Error(file + ": draft value");
        }
      }
    }
  }
}
