import { hash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { loadCommentary } from "./ogura-commentary.ts";
import { assertNoDrafts } from "./classics-drafts.mjs";

function check(drafts, body, output = "assets/app.js", published = {}) {
  const root = mkdtempSync(join(tmpdir(), "classics-drafts-"));
  try {
    function write(file, data) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    for (const [file, data] of Object.entries(drafts)) write("practice-drafts/" + file, data);
    for (const [file, data] of Object.entries(published)) write(file, data);
    write("out/" + output, body);
    assertNoDrafts(join(root, "out"), join(root, "practice-drafts"));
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

it("公開ファイルと同名・同一バイト列の直下の原稿だけIDの重複を許す", () => {
  const bytes = '{"id":"paper-42","title":"短い例"}';
  const draft = { "paper-42.json": bytes };
  const published = { "practice/paper-42.json": bytes };
  check(draft, "paper-42", undefined, published);
  const imported = '"../../../data/practice/paper-42.json"';
  check(draft, imported, undefined, published);
  expect(() => check(draft, imported + ',"paper-42.json"', undefined, published)).toThrow(/draft reference/);
  expect(() => check(draft, '"other/data/practice/paper-42.json"', undefined, published)).toThrow(/draft reference/);
  expect(() => check(draft, "{}", "data/practice/paper-42.json", published)).toThrow(/draft path/);
  expect(() => check(draft, imported, undefined, { "practice/paper-42.json": bytes + " " })).toThrow(/draft ID/);
  for (const files of [{ "paper-42.json": bytes + " " }, { "nested/paper-42.json": bytes }, { "paper-43.json": bytes }]) {
    expect(() => check(files, Object.keys(files)[0].split("/").at(-1).slice(0, -5), undefined, published)).toThrow(/draft ID/);
  }
  for (const leak of [bytes, "practice-drafts/paper-42", "paper-42.json"]) {
    expect(() => check(draft, leak, undefined, published)).toThrow(/draft/);
  }
});

it.each(["ogura-017/r01", "json/r12"])("解説の版別保管 %s で公開画像やUIの部分一致と語釈の配信を区別する", dir => {
  const file = `ogura-commentary/${dir}/ogura-017.json`;
  const long = "窓辺から見える架空の風景を表す。";
  const bytes = JSON.stringify({ id: "ogura-017", story: { src: "scene.webp" },
    words: [{ meaning: "架空の語釈" }, { meaning: long }] });
  const verify = body => check({ [file]: bytes }, body, undefined, {
    "classics/ogura-story-17/scenes.json": '[{"src":"scene.webp"}]',
  });
  verify('ogura-017 scene.webp "架空の語釈を選んでください"');
  for (const leak of [file, file.slice(0, -5), bytes, "架空の語釈", '{"meaning":"架空の語釈"}',
    'x={meaning:` 架空の語釈 `}', "前" + long + "後"]) {
    expect(() => verify(leak)).toThrow(/draft/);
  }
});

it.each(["ogura-018/r01", "json/r00", "other/r01", "json/r01/sub"])("対象外の %s はIDも検査する", dir => {
  expect(() => check({ [`ogura-commentary/${dir}/ogura-017.json`]: "{}" }, "ogura-017")).toThrow(/draft ID/);
});

it("教材ID・五句・既存の物語は共有でき、未採用の解説やコピー、参照は検出する", () => {
  const file = "ogura-commentary/ogura-017.json";
  const draft = { id: "ogura-017", title: "架空の鑑賞", translation: "架空の現代語訳", commentary: ["架空の段落"],
    background: ["架空の背景"], words: [{ meaning: "架空の意味" }], story: ["既存の物語", "共有する五句"] };
  const bytes = JSON.stringify(draft);
  const checkBody = body => check({ [file]: bytes }, body, undefined, {
    "classics/ogura.json": '["共有する五句"]', "classics/ogura-story-17/manuscript.json": '["既存の物語"]',
  });
  checkBody("ogura-017 既存の物語 共有する五句");
  for (const leak of [bytes, file, "ogura-commentary/ogura-017", "架空の鑑賞", "架空の現代語訳", "架空の段落", "架空の背景", "架空の意味"]) {
    expect(() => checkBody(leak)).toThrow(/draft/);
  }
  for (const name of ["nested/" + file, "ogura-017.json", "ogura-commentary/ogura-101.json"]) {
    expect(() => check({ [name]: bytes }, name.split("/").at(-1).slice(0, -5))).toThrow(/draft ID/);
  }
  expect(() => check({ [file]: '{"id":"another-123"}' }, "another-123")).toThrow(/draft ID/);
});


const poem = number => ({ id: "ogura-" + String(number).padStart(3, "0"), number, poemRevision: 1 });
const sample = {
  ...poem(17), revision: 4, title: "架空の見出し", translation: "架空の訳文", commentary: ["架空の鑑賞文"],
  words: [{ term: "例", reading: "れい", meaning: "架空の語釈" }, { term: "語", meaning: "別の語釈" }],
  background: ["背景の段落"], references: [{ title: "架空の本", locator: "巻一", url: "https://example.org/book" }],
  poemSource: { title: "架空の底本", locator: "一頁" }, story: { memo: "非配信部分" },
};
const register = (body, bytes) => ({
  id: body.id, poemRevision: body.poemRevision, revision: body.revision, sha256: hash("sha256", bytes),
});
function files(bodies, files = {}) {
  for (const name of ["pilot", "ogura"]) files["classics/" + name + ".json"] ??= readFileSync("data/classics/" + name + ".json");
  const rows = bodies.map(body => {
    const bytes = JSON.stringify(body);
    files["classics/ogura-commentary/" + body.id + ".json"] = bytes;
    return register(body, bytes);
  });
  files["classics/ogura-commentary/approved.json"] = JSON.stringify(rows);
  return files;
}

const rain = "雨がやんだ。";
const paragraph = "朝になると雨がやんだ。道はまだぬれている。";
const literal = "`" + paragraph + "`";
const old = { "ogura-commentary/ogura-017.json": JSON.stringify({ commentary: [rain] }) };
function approved(changes = {}) {
  return files([{ ...sample, commentary: [paragraph], ...changes }], {
    "classics/pilot.json": "[]", "classics/ogura.json": '[{"id":"ogura-017","number":17,"revision":1}]',
  });
}

it("採用段落と長い語釈の中だけにある旧稿の文を繰り返し使える", () => {
  const meaning = rain + "しばらく降って、また" + rain;
  const published = approved({ words: [{ term: "雨", meaning }] });
  check(old, `[${literal},'${paragraph}',"${meaning}"]`, undefined, published);
  check(old, literal.replace("雨", "\\u96e8"), undefined, published);
  check(old, JSON.stringify('朝に"雨がやんだ。"と書く。'), undefined,
    approved({ commentary: ['朝に"雨がやんだ。"と書く。'] }));
});

it("JSに採用段落があってもMarkdownの同じ記述は拒否する", () => {
  expect(() => check(old, literal, undefined, { ...approved(), "out/note.md": literal }))
    .toThrow(/^note\.md: draft value$/);
});

it.each([
  ["note.md", literal],
  ["note.txt", literal],
  ["note.json", JSON.stringify(paragraph)],
  ["note.md", JSON.stringify(rain)],
])("%s では採用段落内でも単独でも旧稿の文を拒否する (%s)", (file, body) => {
  expect(() => check(old, body, file, approved())).toThrow(file + ": draft value");
});

it("採用段落の前後・間・別ファイルの旧稿や不完全な一致は拒否する", () => {
  const published = approved();
  for (const body of [`["${rain}",${literal}]`, `[${literal},"${rain}"]`, `${literal};${rain};${literal}`,
    `"前${paragraph}"`, `"${paragraph}後"`, `"${paragraph}'`, `'"${paragraph}"'`, `/* ${literal} */`]) {
    expect(() => check(old, body, undefined, published)).toThrow(/draft value/);
  }
  expect(() => check(old, literal, undefined, { ...published, "out/other.js": JSON.stringify(rain) }))
    .toThrow(/^other\.js: draft value$/);
});

it("未登録・照合不一致・非配信の段落は許可しない", () => {
  for (const published of [{ ...approved(), "classics/ogura-commentary/approved.json": "[]" },
    { ...approved(), "classics/ogura-commentary/ogura-017.json": "{}" },
    approved({ commentary: ["別の段落"], story: { memo: paragraph } })]) {
    expect(() => check(old, literal, undefined, published)).toThrow(/draft value/);
  }
});

it("採用段落内でも一般下書き・識別子・未配信の物語と重なる旧稿の文は拒否する", () => {
  for (const other of [{ "notes.json": JSON.stringify({ title: rain }) }, { [rain + ".json"]: "{}" },
    { "ogura-commentary/ogura-018.json": JSON.stringify({ story: { lines: [rain] } }) }]) {
    expect(() => check({ ...other, ...old }, literal, undefined, approved())).toThrow(/draft (ID|value)/);
  }
});

it("承認した解説の同文だけを許し、未配信の物語と変更した段落を検出する", () => {
  const draft = { "ogura-commentary/ogura-017.json": JSON.stringify({ ...sample, background: ["変更した段落"] }) };
  const published = files([sample]);
  check(draft, sample.translation, undefined, published);
  for (const leak of ["変更した段落", "非配信部分"]) expect(() => check(draft, leak, undefined, published)).toThrow(/draft value/);
});

function fixture(bodies, run) {
  const root = mkdtempSync(join(tmpdir(), "ogura-registration-"));
  const dir = join(root, "classics");
  const registry = join(dir, "ogura-commentary");
  try {
    mkdirSync(registry, { recursive: true });
    for (const [file, bytes] of Object.entries(files(bodies))) writeFileSync(join(root, file), bytes);
    run(() => loadCommentary(dir), (name, data) => writeFileSync(join(registry, name + ".json"), data));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("教材全100首と照合し、登録した解説だけを取り出す", () => {
  const bodies = Array.from({ length: 100 }, (_, i) => ({ ...sample, ...poem(i + 1) }));
  fixture(bodies, (load, write) => {
    const catalogue = load();
    expect(Object.keys(catalogue)).toHaveLength(100);
    for (const { story, ...body } of bodies) expect(catalogue[body.id]).toEqual(body);
    write("approved", "[]");
    expect(load()).toEqual({});
  });
});

it("採用した解説の前後の空白を保持する", () => {
  const body = { ...sample, title: "　見出し ", commentary: ["　例文。　"] };
  fixture([body], load => expect(load()[body.id]).toMatchObject({ title: body.title, commentary: body.commentary }));
});

it.each([
  ["原稿", "poemRevision", "1.0000000000000001"],
  ["原稿", "number", "17.0000000000000001"],
  ["原稿", "revision", "4.0000000000000001"],
  ["採用表", "poemRevision", "1.0000000000000001"],
  ["採用表", "revision", "4.0000000000000001"],
  ["教材", "revision", "1.0000000000000001"],
  ["教材", "number", "17.0000000000000001"],
  ["原稿", "poemRevision", "10000000000000001e-16"],
  ["原稿", "poemRevision", "-1"],
  ["採用表", "revision", "4e99999999999999999999"],
  ["教材", "number", "17e-99999999999999999999"],
])("%s の %s が %s なら第17番だけを配信しない", (target, key, literal) => {
  const other = { ...sample, ...poem(18) };
  fixture([sample, other], (load, write) => {
    const change = { [key]: JSON.rawJSON(literal) };
    const bytes = JSON.stringify(target === "原稿" ? { ...sample, ...change } : sample);
    write(sample.id, bytes);
    const row = register(sample, bytes);
    write("approved", JSON.stringify([target === "採用表" ? { ...row, ...change } : row, register(other, JSON.stringify(other))]));
    if (target === "教材") {
      const poems = JSON.parse(readFileSync("data/classics/ogura.json", "utf8"));
      Object.assign(poems.find(p => p.id === sample.id), change);
      write("../ogura", JSON.stringify(poems));
    }
    const catalogue = load();
    expect(catalogue[sample.id]).toBeNull();
    expect(catalogue[other.id]?.number).toBe(18);
  });
});

it("整数に等しい小数・指数表記を許し、物語や文中の数字は照合しない", () => {
  for (const literal of ["1", "1.00", "10e-1", "0.01E+2", "1" + "0".repeat(4096) + "e-4096"]) {
    const body = { ...sample, poemRevision: JSON.rawJSON(literal), title: '例 "number":17.0000000000000001',
      story: { revision: JSON.rawJSON("1.0000000000000001") } };
    fixture([body], load => expect(load()[sample.id]).toMatchObject({ poemRevision: 1, title: body.title }));
  }
});

it("重複・欠落・不一致を該当の歌に限定し、未登録の歌を読まない", () => {
  const other = { ...sample, ...poem(18) };
  fixture([sample, other, { ...sample, ...poem(19) }], (load, write) => {
    const row = register(sample, JSON.stringify(sample));
    const good = register(other, JSON.stringify(other));
    for (const invalid of [[row, { ...row, revision: 5 }], [{ ...row, revision: 1 }], [{ ...row, poemRevision: 2 }],
      [{ ...row, sha256: "0".repeat(64) }], [{ ...row, extra: true }], [{ ...row, id: "ogura-020" }]]) {
      write("approved", JSON.stringify([...invalid, good]));
      const catalogue = load();
      expect(catalogue[invalid[0].id]).toBeNull();
      expect(catalogue[other.id]?.number).toBe(18);
      expect(catalogue["ogura-019"]).toBeUndefined();
    }
    write("approved", '[{"revision":4,' + JSON.stringify(row).slice(1) + ',' + JSON.stringify(good) + ']');
    expect(load()[sample.id]).toBeNull();
    expect(load()[other.id]?.number).toBe(18);
  });
});

it("ハッシュが一致しても重複キー・誤った対応・空欄・余分な欄・不正なリンクは配信しない", () => {
  fixture([sample], (load, write) => {
    const changes = [{ id: "ogura-018" }, { number: 18 }, { poemRevision: 2 }, { revision: 0 }, { revision: 2.5 },
      { title: "　" }, { background: [] }, { commentary: [""] }, { translation: undefined }, { references: [] },
      { words: [{ ...sample.words[0], reading: " " }] }, { words: [] }, { memo: "非配信" },
      { poemSource: { ...sample.poemSource, extra: true } }, { poemSource: { title: "本" } },
      ...["javascript:alert(1)", "//example.org", "", "https://x:y@example.org", "https://", "https://example.org/ a"]
        .map(url => ({ poemSource: { ...sample.poemSource, url } }))];
    const raw = JSON.stringify(sample);
    for (const bytes of ["{", raw.replace('"term":', '"t\\u0065rm":"重複","term":'), ...changes.map(c => JSON.stringify({ ...sample, ...c }))]) {
      const body = bytes === "{" ? sample : JSON.parse(bytes);
      write(sample.id, bytes);
      write("approved", JSON.stringify([{ ...register(body, bytes), id: sample.id }]));
      expect(load()[sample.id]).toBeNull();
    }
  });
});
