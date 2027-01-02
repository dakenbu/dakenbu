import { hash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { visit } from "jsonc-parser";
import { z } from "zod";

const id = z.string().regex(/^ogura-(?:0[0-9][1-9]|0[1-9]0|100)$/);
const version = z.int().positive();
const identity = { id, poemRevision: version, revision: version };
const approval = z.strictObject({ ...identity, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const text = z.string().regex(/\S/);
const url = z.string().refine(value => {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\\p{Cc}]/u.test(value) || !URL.canParse(value)) return false;
  const parsed = new URL(value);
  return !parsed.username && !parsed.password;
});
const source = z.strictObject({ title: text, locator: text, url: url.optional() });
const paragraphs = z.array(text).min(1);
const document = z.strictObject({
  ...identity, number: version, title: text, translation: text, commentary: paragraphs,
  words: z.array(z.strictObject({ term: text, reading: text.optional(), meaning: text })).min(1),
  background: paragraphs, references: z.array(source).min(1), poemSource: source, story: z.unknown().optional(),
});
export type Commentary = Omit<z.infer<typeof document>, "story">;
export type Catalogue = Partial<Record<string, Commentary | null>>;

// Compare decimal position and digits before rounding. Padding is bounded by
// the literal length and the safe integer's digits, never by the exponent.
function exactPositiveInteger(raw: string, value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) return false;
  const [mantissa, exponent = "0"] = raw.split(/[eE]/);
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  const expected = String(value);
  return digits.length - fraction.length + Number(exponent) === expected.length &&
    digits.padEnd(expected.length, "0") === expected.padEnd(digits.length, "0");
}

// JSON.parse checks syntax but rounds numbers and keeps the last spelling of a key.
function parse(bytes: Buffer, integerFields: string[]) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const value = JSON.parse(raw);
  const stack: Set<string>[] = [];
  const invalid = new Set<number>();
  visit(raw, {
    onObjectBegin() { stack.push(new Set()); },
    onObjectEnd() { stack.pop(); },
    onObjectProperty(key, _offset, _length, _line, _column, path) {
      const keys = stack.at(-1)!;
      if (keys.has(key)) invalid.add(Number(path()[0]));
      keys.add(key);
    },
    onLiteralValue(number, offset, length, _line, _column, path) {
      if (typeof number !== "number") return;
      const parts = path();
      const list = Array.isArray(value);
      if (parts.length !== (list ? 2 : 1) || !integerFields.includes(String(parts.at(-1)))) return;
      if (!exactPositiveInteger(raw.slice(offset, offset + length), number)) {
        invalid.add(list ? Number(parts[0]) : 0);
      }
    },
  });
  return { value, invalid };
}

function read(dir: string, name: string) {
  const file = join(dir, name + ".json");
  if (!lstatSync(file).isFile()) throw new Error("Invalid file");
  return readFileSync(file);
}

export function loadCommentary(classics = "data/classics"): Catalogue {
  const dir = join(classics, "ogura-commentary");
  const catalogue: Catalogue = {};
  let list;
  let filenames;
  try {
    if (!lstatSync(dir).isDirectory()) return catalogue;
    filenames = new Set(readdirSync(dir));
    if (!filenames.has("approved.json")) return catalogue;
    list = parse(read(dir, "approved"), ["poemRevision", "revision"]);
  } catch {
    return catalogue;
  }
  if (!Array.isArray(list.value) || !list.value.length) return catalogue;
  const poems = ["pilot", "ogura"].flatMap(name => {
    const { value, invalid } = parse(read(classics, name), ["number", "revision"]);
    // Keep invalid rows in the match count so they cannot hide a duplicate.
    return value.map((poem: { id: string; number: number; revision: number }, index: number) =>
      ({ ...poem, invalid: invalid.has(index) }));
  });
  const entries = new Map<string, z.infer<typeof approval>>();
  for (const [index, row] of list.value.entries()) {
    const key = id.safeParse(row?.id);
    if (!key.success) continue;
    const name = key.data;
    const repeated = Object.hasOwn(catalogue, name);
    catalogue[name] = null;
    const entry = approval.safeParse(row);
    if (repeated || list.invalid.has(index) || !entry.success) entries.delete(name);
    else entries.set(name, entry.data);
  }
  for (const [name, entry] of entries) {
    if (!filenames.has(name + ".json")) continue;
    const number = Number(name.slice(-3));
    const matches = poems.filter(p => p.id === name || p.number === number);
    if (matches.length !== 1 || matches[0].invalid || matches[0].id !== name || matches[0].number !== number ||
        matches[0].revision !== entry.poemRevision) continue;
    try {
      const bytes = read(dir, name);
      if (hash("sha256", bytes) !== entry.sha256) continue;
      const { value, invalid } = parse(bytes, ["number", "poemRevision", "revision"]);
      if (invalid.size) continue;
      const { story: _story, ...body } = document.parse(value);
      if (body.id === name && body.number === number && body.poemRevision === entry.poemRevision &&
          body.revision === entry.revision) catalogue[name] = body;
    } catch {
      // Keep this registered poem unavailable without losing the other results.
    }
  }
  return catalogue;
}
