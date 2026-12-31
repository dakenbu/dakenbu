import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { assertNoDrafts } from "./classics-drafts.mjs";

function check(drafts, body, output = "assets/app.js") {
  const root = mkdtempSync(join(tmpdir(), "classics-drafts-"));
  try {
    function write(file, data) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    for (const [file, data] of Object.entries(drafts)) write("drafts/" + file, data);
    write("out/" + output, body);
    assertNoDrafts(join(root, "out"), join(root, "drafts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const choices = {
  "nested/choices.json": JSON.stringify({ id: "paper-827", title: "雲を数える朝", options: ["short", "full"] }),
};

it("下書きの有無にかかわらず汎用名や短い選択肢をUIで使える", () => {
  const ui = 'el.choices = ["settings-choices", "short", "full", "短め"]';
  check({}, ui);
  check(choices, ui);
  check({ "nested/choices.json": '{"id":"choices","title":"短め"}' }, ui);
});

it("別のファイル名やパスの一部は参照とみなさない", () => {
  check(choices, '["settings-choices.json", "nested/choicesExtra"]');
});

it("下書きがなくても出力パスと本文の参照を拒否する", () => {
  expect(() => check({}, "test", "practice-drafts/file.txt")).toThrow(/^practice-drafts\/file\.txt: draft path$/);
  expect(() => check({}, "data/practice-drafts/file", "index.html")).toThrow(/^index\.html: draft reference$/);
});

it("未完成のJSONでも従来のID形の部分一致を維持する", () => {
  const drafts = { "choices.json": '{"title":', "sub/paper-42.json": "{" };
  check(drafts, "el.choices");
  expect(() => check(drafts, "prefix-paper-42-suffix")).toThrow(/^assets\/app\.js: draft ID$/);
});

it("汎用名でも出力ファイル名が一致すれば拒否する", () => {
  expect(() => check(choices, "{}", "data/choices.json")).toThrow(/^data\/choices\.json: draft path$/);
});

it.each(["choices.json", "nested/choices", "nested/choices.json"])("下書きの参照 %s を拒否する", ref => {
  expect(() => check(choices, `load("${ref}")`)).toThrow(/^assets\/app\.js: draft reference$/);
});

it.each(["paper-827", "雲を数える朝", String.raw`pap\u{65}r-827`, String.raw`\u96f2\u3092\u6570\u3048\u308b\u671d`])(
  "識別値を検出してもエラーに原稿を含めない (%s)",
  value => expect(() => check(choices, `let x="${value}"`)).toThrow(/^assets\/app\.js: draft value$/),
);

it("原稿自身の題名は拒否し、参考文献の題名だけの一致は許可する", () => {
  const draft = { "excerpt.json": '{"title":"灯りの消えた街","references":[{"title":"共有の歌集"}]}' };
  expect(() => check(draft, 'const title = "灯りの消えた街"')).toThrow(/^assets\/app\.js: draft value$/);
  check(draft, 'const title = "共有の歌集"');
});

it("原稿の識別値がなくても参考文献やクレジットの共有を許可し、配列の長文は拒否する", () => {
  const shared = {
    references: [{ title: "季節の移ろいを詠んだ歌の選集", url: "https://example.org/poems" }],
    credit: "挿絵はみんなの図書館の提供です",
  };
  const line = "夜明けの川を青い小舟が渡っていく";
  const draft = { "excerpt.json": JSON.stringify({ ...shared, lines: [line] }) };
  check(draft, `const sources = ${JSON.stringify(shared)}`);
  expect(() => check(draft, line)).toThrow(/^assets\/app\.js: draft value$/);
});

it.each(["暗い海に光る舟を数えてみよう", "panel.webp"])("入れ子の配列の識別値 %s を拒否する", value => {
  const draft = { "notes.json": '{"parts":[{"lines":["暗い海に光る舟を数えてみよう"]},["images/panel.webp"]]}' };
  expect(() => check(draft, value, "app.js.map")).toThrow(/^app\.js\.map: draft value$/);
});

it("短い語しかないJSONも改名して丸ごと出力すれば拒否する", () => {
  const data = '{"keys":["short","full"]}';
  check({ "options.json": data }, 'const names = ["short","full"]');
  expect(() => check({ "options.json": data }, data, "other.json")).toThrow(/^other\.json: draft JSON$/);
});

it("識別値がないJSONも丸ごとJSに埋め込めば拒否する", () => {
  const draft = { "options.json": JSON.stringify({ keys: ["短め", "ふつう"] }, null, 2) };
  const js = 'const x = {"keys":["\\u77ed\\u3081","ふつう"]}';
  expect(() => check(draft, js)).toThrow(/^assets\/app\.js: draft JSON$/);
});

it("画像は名前を変えても同じバイト列なら拒否する", () => {
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
  const draft = { "sub/art.png": bytes };
  check(draft, Buffer.from([137, 80, 78, 71, 0, 254]), "art.png");
  expect(() => check(draft, bytes, "renamed.bin")).toThrow(/^renamed\.bin: draft image$/);
});
