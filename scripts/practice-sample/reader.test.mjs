import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";

const segments = [
  { display: "机を出す。", reading: "つくえをだす。" },
  { display: "箱を開ける。", reading: "はこをあける。" },
  { display: "紙、石。", reading: "かみ、いし。" },
  { display: "二枚", reading: "にまい" },
  { display: "種", reading: "たね", alternatives: ["しゅ"] },
  { display: "色を見る。", reading: "いろをみる。" },
  { display: "山", reading: "やま" },
  { display: "雨", reading: "あめ" },
  { display: "犬", reading: "いぬ" },
  { display: "雲", reading: "くも" },
  { display: "窓", reading: "まど" },
];
const roles = "rrtttrvvvvv";
const reference = { title: "見本帳", citation: "紙の会", locator: "別冊", url: "https://example.invalid/book" };
const credit = "試し刷り\n</script><b>$&</b>";

function build(pattern, parts = segments, illustrations, shortRoles) {
  const dir = mkdtempSync(join(tmpdir(), "practice-sample-"));
  try {
    const manuscript = join(dir, "原稿.json");
    const instructions = join(dir, "指示.json");
    writeFileSync(manuscript, JSON.stringify({ title: "箱の中", subject: "工作", level: "見本", segments: parts, references: [reference] }));
    writeFileSync(instructions, JSON.stringify({ roles: pattern, shortRoles, author: "見本太郎", notes: ["青い紙", "赤い糸"], credit }));
    const args = ["scripts/practice-sample/build.mjs", manuscript, instructions];
    if (illustrations) {
      const manifest = join(dir, "挿絵.json");
      const cues = illustrations.map(({ data, ...cue }) => {
        writeFileSync(join(dir, cue.src), Buffer.from(data, "base64"));
        return cue;
      });
      writeFileSync(manifest, JSON.stringify(cues));
      args.push(manifest);
    }
    return spawnSync(process.execPath, args, { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const { status, stdout: html, stderr } = build(roles);
assert.equal(status, 0, stderr);

function open(t, source = html, beforeParse) {
  const { window } = new JSDOM(source, { runScripts: "dangerously", url: "file:///sample.html", beforeParse });
  t.after(() => window.close());
  const doc = window.document;
  const find = selector => doc.querySelector(selector);
  function press(key, options = {}) {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    doc.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }
  function type(keys) {
    for (const key of keys) press(key);
  }
  function absent(...values) {
    const dom = doc.documentElement.outerHTML;
    for (const value of values) assert.ok(!dom.includes(value), value);
  }
  return { doc, find, press, type, absent };
}

test("CLI は単体 HTML だけを出力し、役割の長さと末尾の五句を検査する", () => {
  assert.match(html, /^<!doctype html>[\s\S]*<\/html>\s*$/);
  assert.ok(html.includes(`<!--\n${readFileSync("LICENSE", "utf8")}-->`));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /@import|url\(|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie/);
  for (const pattern of [roles.slice(1), roles.slice(0, -1) + "t"]) {
    const result = build(pattern);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /roles/);
  }
});

test("不正な区切りは区間と項目を示して拒否し、HTML を出力しない", () => {
  function reject(key, phrases, reason, i = 2, text = segments[i][key]) {
    const field = `${key}Phrases`;
    const sample = segments.slice();
    sample[i] = { ...sample[i], [key]: text, [field]: phrases };
    const result = build(roles, sample);
    assert.notEqual(result.status, 0, JSON.stringify(phrases));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp(`区間${i + 1} の ${field}`));
    assert.match(result.stderr, reason);
  }
  for (const bad of [null, "紙、石。", [], ["紙、", "", "石。"], [1, "石。"]]) {
    reject("display", bad, /空でない文字列/);
  }
  reject("reading", ["かみ、", "いし"], /一致/);
  reject("display", ["紙\uFE00、", "石。"], /一致/);
  reject("display", ["紙", "　\u2060\u3099", "石"], /空でない文字列/, 2, "紙　\u2060\u3099石");
  reject("display", ["紙", "、石。"], /禁則/);
  reject("reading", ["かみ、いし", "。"], /禁則/);
  reject("reading", ["　って", "こと"], /禁則/, 2, "　ってこと");
  reject("display", [" 花", "  、石"], /禁則/, 2, " 花  、石");
  reject("display", ["紙「 ", "石"], /禁則/, 2, "紙「 石");
  for (const pair of [
    ["彼は“\uFE01", "紙”と書く。"], ["紙「\uFE00", "石"],
    ["紙", "\u200B。石"], ["紙", "\u2060、石"], ["花", "\u034Fっけ"],
  ]) {
    reject("display", pair, /禁則/, 2, pair.join(""));
  }
  reject("reading", ["は", "\u0085\u3099っけ"], /禁則/, 2, "は\u0085\u3099っけ");
  for (const mark of "︑︒︐﹐﹑﹒﹖﹗︕︖､、。﹄｣") {
    reject("display", ["紙", mark + "石"], /禁則/, 2, "紙" + mark + "石");
  }
  reject("reading", ["かみ", "︑いし"], /禁則/, 2, "かみ︑いし");
  for (const mark of "﹁｢") {
    reject("display", ["紙" + mark, "石"], /禁則/, 2, "紙" + mark + "石");
  }
  for (const pair of [["「紙だ。", "」"], ["紙は「", "白」"], ["や", "っと"], ["し", "ゃしん"], ["コ", "ップ"]]) {
    reject("display", pair, /禁則/, 1, pair.join(""));
  }
  for (const small of ["\u{1B167}", "\u{1B168}"]) {
    const pair = ["か", small + "な"];
    for (const key of ["display", "reading"]) reject(key, pair, /禁則/, 1, pair.join(""));
  }
  reject("display", ["山"], /五句/, 6);
  reject("reading", ["まど"], /五句/, 10);
});

test("断片末の縦書き用読点と断片先頭の三点リーダーは原字のまま出力する", () => {
  for (const displayPhrases of [["紙︑", "石"], ["紙", "…石"]]) {
    const first = { ...segments[0], display: displayPhrases.join(""), displayPhrases };
    const result = build(roles, [first, ...segments.slice(1)]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(JSON.stringify(displayPhrases)));
  }
});

test("禁則に反しない断片の空白・字形選択子・結合濁点は本文・読みとも原文のまま出力する", () => {
  for (const [displayPhrases, readingPhrases] of [
    [[" ネ コ", "カ　ナ "], ["　ネコ", "　カナ　"]],
    [["彼は", "“\uFE01紙”と書く。"], ["かれは", "かみとかく。"]],
    [["風\u{E0100}", "が吹く。"], ["かせ\u3099", "がふく。"]],
  ]) {
    const first = { display: displayPhrases.join(""), reading: readingPhrases.join(""), displayPhrases, readingPhrases };
    const result = build("tvvvvv", [first, ...segments.slice(-5)]);
    assert.equal(result.status, 0, result.stderr);
    for (const value of Object.values(first)) assert.ok(result.stdout.includes(JSON.stringify(value)));
  }
});

test("読み全体の正規化後も、かなの区切りと断片の境目の空白を保つ", t => {
  const flowers = ["アカイハナガヒラク。", "シロイツボミガヒトツ。"];
  const mixed = ["　 アＢ ", "　Ｃ２", " カナ 　"];
  const parts = [flowers, mixed].map(readingPhrases => ({
    display: readingPhrases.join(""), reading: readingPhrases.join(""), readingPhrases,
  }));
  const result = build("ttvvvvv", [...parts, ...segments.slice(-5)]);
  assert.equal(result.status, 0, result.stderr);
  const { doc, find, press, type } = open(t, result.stdout, win => { win.innerWidth = 390; });
  press("Enter");
  for (const expected of [["あかいはながひらく。", "しろいつぼみがひとつ。"], ["あB ", " C2", " かな"]]) {
    for (let i = 0; i < 2; i++) {
      assert.equal(find("#reading").textContent, expected.join(""));
      assert.deepEqual([...doc.querySelectorAll("#reading .phrase")].map(el => el.textContent), expected);
      find("#direction").click();
    }
    type(find("#romaji").textContent);
  }
  assert.equal(find("article").textContent, "山");
});

test("コメント開始と script タグを含む本文でも表紙から起動し、文字として表示して打てる", t => {
  const displayPhrases = ["<!--", "<script>紙"];
  const first = { display: displayPhrases.join(""), displayPhrases, reading: "かみ" };
  const result = build("tvvvvv", [first, ...segments.slice(-5)]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("\\u003c!--\\u003cscript>紙"));
  const { find, press, type } = open(t, result.stdout);
  assert.equal(find("h1").textContent, "箱の中");
  assert.equal(find("script"), null);
  press("Enter");
  assert.equal(find("article p").textContent, first.display);
  assert.deepEqual([...find("article p").children].map(el => el.textContent), displayPhrases);
  type("kami");
  assert.equal(find("article").textContent, "山");
});

test("本文だけ断片末の句点と閉じ括弧の後で改行し、前文・かなはまとまりだけを保つ", t => {
  const displayPhrases = ["「やっと出たよ。」", "折り紙だ。机の上には、", "紙が二枚。"];
  const readingPhrases = ["やっと", "でたよ。", "おりがみだ。", "つくえのうえには、", "かみがにまい。"];
  const first = { display: displayPhrases.join(""), reading: readingPhrases.join(""), displayPhrases, readingPhrases };
  const tags = ["</script><b>紙。</b>", "石。", "<i>二枚</i>"];
  const second = { ...segments[1], display: tags.join(""), displayPhrases: tags };
  const result = build("tr" + roles.slice(2), [first, second, ...segments.slice(2)]);
  assert.equal(result.status, 0, result.stderr);
  const { doc, find, press, type } = open(t, result.stdout);
  const pieces = line => [...line.children].map(el => el.localName === "br" ? "br" : el.textContent);
  press("Enter");
  const line = find("article p");
  assert.equal(line.textContent, first.display);
  assert.deepEqual(pieces(line), [displayPhrases[0], "br", ...displayPhrases.slice(1)]);
  assert.equal(find("#reading").textContent, first.reading);
  assert.deepEqual(pieces(find("#reading")), readingPhrases);
  for (const span of doc.querySelectorAll("article span, #reading span")) {
    const style = doc.defaultView.getComputedStyle(span);
    assert.equal(style.display, "inline-block");
    assert.equal(style.maxInlineSize, "100%");
    assert.equal(style.lineBreak, "strict");
  }
  find("#direction").click();
  assert.equal(doc.defaultView.getComputedStyle(line).textAlign, "start");
  type(find("#romaji").textContent);
  assert.deepEqual(pieces(find(".previous")), displayPhrases);
  assert.equal(find(".previous").textContent, first.display);
  assert.deepEqual(pieces(find("article p:last-child")), [tags[0], tags[1], "br", tags[2]]);
  assert.equal(find("article p:last-child").textContent, second.display);
  assert.equal(find("script, b, i"), null);
  assert.equal(find("#reading").textContent, "");
});

test("表紙と読む区間では次を出さず、縦横切替後も Enter で一度だけ進む", t => {
  const { doc, find, press, absent } = open(t);
  assert.equal(find("h1").textContent, "箱の中");
  assert.equal(find("script, [src], [href]"), null);
  absent(...segments.map(s => s.display), "見本太郎", "青い紙", "見本帳");
  press("Enter");
  press("Enter", { repeat: true });
  press("x");
  assert.equal(find("article").textContent, "机を出す。");
  assert.equal(find("#guide").hidden, true);
  absent("箱を開ける。", "はこをあける。", "紙、石。", "かみ、いし。", "kami,ishi.");
  const toggle = find("#direction");
  toggle.focus();
  assert.equal(doc.defaultView.getComputedStyle(toggle).outlineStyle, "solid");
  assert.equal(press("Enter"), false);
  assert.equal(press(" ", { repeat: true }), true);
  toggle.click();
  assert.equal(doc.defaultView.getComputedStyle(find("article")).writingMode, "vertical-rl");
  press("Enter");
  assert.equal(find(".previous").textContent, "机を出す。");
  assert.equal(find("article").lastChild.textContent, "箱を開ける。");
  absent("紙、石。", "かみ、いし。", "kami,ishi.");
  const advance = find("#advance");
  advance.focus();
  assert.equal(doc.defaultView.getComputedStyle(advance).outlineStyle, "solid");
  assert.equal(press("Enter", { repeat: true }), true);
  assert.equal(press("Enter"), false);
  advance.click();
  assert.equal(find("#romaji").textContent, "kami,ishi.");
  assert.equal(find(".phrased, article span, article br, #reading span, #reading br"), null);
  assert.equal(doc.defaultView.getComputedStyle(find("#guide")).writingMode, "horizontal-tb");
  assert.equal(doc.defaultView.getComputedStyle(find("#romaji")).wordBreak, "break-all");
});

test("判定器の読み・句読点・別綴り・数字に従い、誤打と表示切替で途中の入力を失わない", t => {
  const { doc, find, press, type, absent } = open(t);
  find("#advance").click();
  press("Enter");
  press("Enter");
  for (const option of ["repeat", "isComposing", "metaKey", "altKey", "ctrlKey"]) press("k", { [option]: true });
  assert.equal(find("#typed").textContent, "");
  assert.equal(find("#reading").textContent, "かみ、いし。");
  type("kami");
  press("i");
  assert.ok(find("#miss").textContent);
  assert.equal(find("#typed").textContent, "kami");
  assert.equal(find("#next").textContent, ",");
  find("#direction").click();
  press("Enter");
  type(",isi");
  const article = find("article");
  assert.equal(doc.activeElement, article);
  assert.equal(doc.defaultView.getComputedStyle(article).outlineStyle, "none");
  assert.equal(find("#miss").textContent, "");
  assert.equal(find("#typed").textContent, "kami,isi");
  assert.equal(find("#next").textContent, ".");
  absent("二枚", "にまい", "nimai");
  press(".");
  assert.equal(find("#romaji").textContent, "nimai");
  type("2mai");
  assert.equal(find("#reading").textContent, "たね");
  type("sy");
  assert.equal(find("#reading").textContent, "しゅ");
  assert.equal(find("#next").textContent, "u");
  type("u");
  assert.equal(find("article").lastChild.textContent, "色を見る。");
  assert.equal(find("#guide").textContent.trim(), "");
  absent("山", "やま", "yama");
});

test("五句を順に現し、第四句で待つ。読了後は歌と作者を残し、補足と出典は別々に開ける", t => {
  const { doc, find, press, type, absent } = open(t);
  for (let i = 0; i < 3; i++) press("Enter");
  type("kami,ishi.2maitane");
  press("Enter");
  assert.equal(find("article").textContent, "山");
  absent("雨", "犬", "雲", "窓", "まど", "mado");
  type("yama");
  press("a", { repeat: true });
  assert.equal(find("#typed").textContent, "");
  assert.equal(find("article").textContent, "山雨");
  type("ameinukumo");
  type("mado");
  press("Enter", { repeat: true });
  assert.equal(find("article").textContent, "山雨犬雲");
  assert.equal(find("#guide").textContent.trim(), "");
  absent("窓", "まど", "mado", "見本太郎", "見本帳");
  find("#direction").click();
  press("Enter");
  assert.equal(find("article").textContent, "山雨犬雲窓");
  type("mad");
  absent("作者　", "見本太郎", "青い紙", "見本帳");
  press("o");
  press("Enter");
  assert.equal(find("article").textContent, "山雨犬雲窓作者　見本太郎");
  assert.equal(find("#guide").textContent.trim(), "");
  const [notes, sources] = doc.querySelectorAll("details");
  assert.ok(!notes.open && !sources.open);
  const summary = notes.querySelector("summary");
  summary.focus();
  assert.equal(doc.defaultView.getComputedStyle(summary).outlineStyle, "solid");
  summary.click();
  assert.ok(notes.open && !sources.open);
  assert.match(notes.textContent, /青い紙赤い糸/);
  sources.querySelector("summary").click();
  assert.ok(sources.open);
  assert.ok(sources.textContent.includes(credit));
  for (const field of Object.values(reference)) assert.ok(sources.textContent.includes(field));
  assert.equal(find("b, [href], [src]"), null);
  find("#advance").click();
  assert.equal(find("h1").textContent, "箱の中");
  absent("窓", "まど", "mado", "見本太郎", "見本帳", "青い紙");
  press("Enter");
  assert.equal(find("article").textContent, "机を出す。");
});

test("第四句でボタンを押しても、進むのは結句の打ち始めまで", t => {
  const { find, press, type, absent } = open(t);
  const advance = find("#advance");
  for (let i = 0; i < 3; i++) advance.click();
  type("kami,isi.2maishu");
  advance.click();
  type("yamaameinukumo");
  assert.equal(advance.hidden, false);
  assert.equal(advance.textContent, "最後の句へ");
  absent("窓", "まど", "mado");
  advance.focus();
  advance.click();
  assert.equal(advance.hidden, true);
  press("Enter", { repeat: true });
  assert.equal(find("#romaji").textContent, "mado");
  assert.equal(find("#next").textContent, "m");
  absent("見本太郎", "見本帳");
});

// 1コマ 5×2 px。次の絵の先頭を前の絵の末尾と同じ濃さにした静止 WebP。
const films = [
  { from: 29, to: 30, src: "fold-1.webp", frames: 10,
    data: "UklGRkYAAABXRUJQVlA4TDkAAAAvMUAAAE8gEEj8MbNYYIeH4z8cf/4T22EQAAgJLEhgQQILEliQQLKDiP4HABIxi6qZR2RW98zePQAA" },
  { from: 31, to: 32, src: "fold-2.webp", frames: 8,
    data: "UklGRkIAAABXRUJQVlA4TDYAAAAvJ0AAAD8gFkzeaeavEcQRwo4QNv/Z4TAVycYT4VV4IqhABBWIoP+fCBH9j7ud6a7MCJdIA34=" },
  { from: 33, to: 35, src: "fold-3.webp", frames: 8,
    data: "UklGRkIAAABXRUJQVlA4TDYAAAAvJ0AAAD8gFkzeqeSvGMQRUo6QMv/Z4TAVycYT4VV4IqhABBWIoP+fCBH9j7ud6a7MCJdIA34=" },
];

const shortRoles = "rrtrrrvvvvv";

test("誤打・縦横切替・幅変更で区切りとコマを保ち、区間・別読み・再読でかなを選び直す", t => {
  const box = { ...segments[1], displayPhrases: ["箱を", "開ける。"], readingPhrases: ["はこを", "あける。"] };
  const seed = { ...segments[4], readingPhrases: ["た", "ね"] };
  const result = build("tttvvvvv", [box, segments[1], seed, ...segments.slice(-5)], [{ ...films[1], from: 1, to: 2 }]);
  assert.equal(result.status, 0, result.stderr);
  const { doc, find, press, type } = open(t, result.stdout);
  const win = doc.defaultView;
  for (const width of [390, 1280]) {
    press("Enter");
    const image = find("img");
    const kana = find("#reading span");
    const phrase = find("article span");
    assert.equal(kana.textContent, "はこを");
    assert.equal(phrase.textContent, "箱を");
    assert.equal(image.style.objectPosition, "0% 50%");
    type("ha");
    const position = image.style.objectPosition;
    assert.notEqual(position, "0% 50%");
    type("kx");
    find("#direction").click();
    win.innerWidth = width;
    win.dispatchEvent(new win.Event("resize"));
    assert.equal(find("#miss").textContent, "もう一度");
    assert.equal(find("#typed").textContent, "hak");
    assert.equal(find("#reading span"), kana);
    assert.equal(find("article span"), phrase);
    assert.equal(find("img"), image);
    assert.equal(image.style.objectPosition, position);
    assert.equal(win.getComputedStyle(find("#guide")).writingMode, "horizontal-tb");
    type("owoakeru.");
    assert.equal(find("img"), image);
    assert.equal(image.style.objectPosition, "100% 50%");
    assert.equal(find("#reading").textContent, box.reading);
    assert.equal(find("#reading span"), null);
    assert.equal(find("article").classList.contains("phrased"), true);
    assert.equal(find("article p:last-child").childElementCount, 0);
    type("hakowoakeru.");
    assert.equal(find("#reading span").textContent, "た");
    type("sy");
    assert.equal(find("#reading").textContent, "しゅ");
    assert.equal(find("#reading span"), null);
    type("uyamaameinukumo");
    press("Enter");
    type("mado");
    assert.equal(find(".phrased, article span, article br"), null);
    assert.equal(doc.querySelectorAll("article p:not(.author)").length, 5);
    find("#advance").click();
  }
});

test("短めの型・長さ・各区間の役割・末尾五句と、挿絵ごとの開始行を生成前に検査する", () => {
  for (const invalid of [null, [...shortRoles], "", shortRoles.slice(1), "rrxrrrvvvvv", "trtrrrvvvvv", "rrtrrrrvvvv", "rrtrrvvvvvv"]) {
    const result = build(roles, segments, undefined, invalid);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /shortRoles/);
  }
  const first = { ...films[1], from: 2, to: 3 };
  for (const from of [4, 6, 7, 0, 12, "2"]) {
    const result = build("rttttrvvvvv", segments, [first, { ...films[2], from, to: 8 }], "rtrrrrvvvvv");
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /from/);
  }
});

test("表紙だけでかな・句読点の字数を選べる。未指定なら選択なし、再読み込みはふつう", t => {
  assert.equal(open(t).find("fieldset, input"), null);
  const result = build(roles, segments, undefined, shortRoles);
  assert.equal(result.status, 0, result.stderr);
  const { doc, find, press, absent } = open(t, result.stdout);
  assert.equal(find("h1").textContent, "箱の中");
  absent(...segments.map(s => s.display), "見本太郎", "青い紙", "見本帳");
  assert.equal(find("legend").textContent, "打つ量（かな・句読点）");
  const labels = [...doc.querySelectorAll("fieldset label")];
  assert.deepEqual(labels.map(label => label.textContent), ["短め 16字", "ふつう 21字", "全文 41字"]);
  assert.ok(labels.every(label => label.control.type === "radio"));
  assert.equal(find("input:checked"), labels[1].control);
  find("#direction").click();
  assert.equal(doc.defaultView.getComputedStyle(find("fieldset")).writingMode, "horizontal-tb");
  const radio = labels[0].control;
  radio.focus();
  assert.equal(doc.defaultView.getComputedStyle(radio).outlineStyle, "solid");
  assert.equal(press(" "), false);
  assert.equal(press("Enter"), false);
  assert.equal(find("h1").textContent, "箱の中");
  labels[0].click();
  assert.equal(find("input:checked"), radio);
  find("#advance").click();
  assert.equal(doc.activeElement, find("article"));
  assert.ok(radio.closest("[hidden]"));
  assert.equal(find("article").textContent, "机を出す。");
  press("Enter");
  assert.equal(find("article").lastChild.textContent, "箱を開ける。");
  assert.equal(open(t, result.stdout).find("input:checked").value, "ふつう");
});

test("全42区間で区切りを確かめ、無指定版と同じ打鍵で同じ本文・読みを表示する", t => {
  const prose = Array.from({ length: 37 }, (_, i) => {
    const displayPhrases = [`紙${i + 1}枚。`, "石。"];
    const readingPhrases = [`カミ${i + 1}マイ。`, "イシ。"];
    return { display: displayPhrases.join(""), reading: readingPhrases.join(""), displayPhrases, readingPhrases };
  });
  const sample = [...prose, ...segments.slice(-5)];
  function start(parts) {
    const result = build("t".repeat(prose.length) + "vvvvv", parts);
    assert.equal(result.status, 0, result.stderr);
    const reader = open(t, result.stdout);
    reader.press("Enter");
    return reader;
  }
  const plain = start(sample.map(({ display, reading }) => ({ display, reading })));
  const marked = start(sample);
  const pieces = selector => [...marked.doc.querySelectorAll(selector)].map(el => el.textContent);
  for (const [i, part] of sample.entries()) {
    for (const selector of ["article", "#reading", "#romaji"]) {
      assert.equal(marked.find(selector).textContent, plain.find(selector).textContent);
    }
    assert.equal(plain.find(".phrase, article br"), null);
    if (part.displayPhrases) {
      assert.deepEqual(pieces("article p:last-child .phrase"), part.displayPhrases);
      assert.deepEqual(pieces(".previous .phrase"), sample[i - 1]?.displayPhrases ?? []);
      assert.deepEqual(pieces("#reading .phrase"), [`かみ${i + 1}まい。`, "いし。"]);
      assert.equal(marked.doc.querySelectorAll("article br").length, 1);
    } else {
      assert.equal(marked.find(".phrase, article br"), null);
    }
    const keys = plain.find("#romaji").textContent;
    for (const reader of [plain, marked]) {
      reader.type(keys);
      if (i === sample.length - 2) reader.press("Enter");
    }
  }
  for (const reader of [plain, marked]) assert.equal(reader.find("#advance").textContent, "表紙に戻る");
});

test("再読で打つ量を変えても、全42区間の順序、挿絵の6区間、第四句後の間を保つ", t => {
  const short = [2, 3, 14, 16, 19, 21, 29, 31, 33];
  const normal = [...short, 4, 5, 7, 9, 11, 13, 24, 25, 30, 35];
  const cues = [[16, 18], [19, 20], [21, 22], [29, 30], [31, 32], [33, 35]]
    .map(([from, to]) => ({ ...films[1], from, to }));
  const prose = Array.from({ length: 37 }, (_, i) => cues.some(c => c.from === i + 1) ? segments[1] : segments[i % 6]);
  const sample = [...prose, ...segments.slice(-5)];
  const pattern = rows => prose.map((_, i) => rows.includes(i + 1) ? "t" : "r").join("") + "vvvvv";
  const result = build(pattern(normal), sample, cues, pattern(short));
  assert.equal(result.status, 0, result.stderr);
  const { doc, find, press, type, absent } = open(t, result.stdout);
  const advance = find("#advance");
  for (const [name, rows, total] of [["ふつう", normal, 24], ["短め", short, 14], ["全文", null, 42]]) {
    if (name !== "ふつう") find(`input[value="${name}"]`).click();
    assert.equal(find("input:checked").value, name);
    assert.equal(find("img"), null);
    if (name === "全文") {
      advance.focus();
      assert.equal(press("Enter"), false);
      advance.click(); // JSDOM ではキー操作に続くブラウザのクリックを明示する。
      assert.equal(doc.activeElement, find("article"));
    } else {
      press("Enter");
    }
    let typed = 0;
    for (const [i, part] of sample.entries()) {
      const number = i + 1;
      const typing = !rows || rows.includes(number) || number >= 38;
      assert.ok(find("fieldset").closest("[hidden]"));
      assert.equal(find("article").lastChild.textContent, part.display);
      if (i && number <= 37) assert.equal(find(".previous").textContent, sample[i - 1].display);
      assert.equal(find("#reading").textContent, typing ? part.reading : "");
      assert.equal(advance.hidden, typing);
      assert.equal(find("#guide").hidden, !typing);
      if (!find("#guide").hidden) typed++;

      const cue = cues.find(c => c.from <= number && number <= c.to);
      const image = find("img");
      if (cue?.from === number) {
        const reduced = number % 2 === 0;
        doc.defaultView.matchMedia = () => ({ matches: reduced });
        type("hx");
        find("#direction").click();
        assert.equal(image.style.objectPosition, "0% 50%");
        assert.equal(find("#miss").textContent, "もう一度");
        type("akowoakeru");
        assert.equal(find("#next").textContent, ".");
        assert.equal(image.style.objectPosition === "0% 50%", reduced);
        assert.notEqual(image.style.objectPosition, "100% 50%");
        press(".");
        assert.equal(find("img"), image);
        assert.equal(image.style.objectPosition, "100% 50%");
      } else {
        if (cue) assert.equal(image.style.objectPosition, "100% 50%");
        else assert.equal(image, null);
        if (typing) {
          const keys = find("#romaji").textContent;
          type(keys.slice(0, -1));
          if (cue) assert.equal(image.style.objectPosition, "100% 50%");
          press(keys.at(-1));
        } else {
          press("Enter");
        }
      }
      if (number === 41) {
        assert.equal(advance.textContent, "最後の句へ");
        assert.equal(find("article").textContent, "山雨犬雲");
        absent("窓", "まど", "mado");
        press("Enter");
      }
    }
    assert.equal(typed, total);
    assert.equal(find("article").textContent, "山雨犬雲窓作者　見本太郎");
    advance.click();
    assert.equal(find("h1").textContent, "箱の中");
    assert.equal(find("fieldset").closest("[hidden]"), null);
    assert.equal(find("input:checked").value, name);
  }
});

test("挿絵は指定した行で初めて現れ、未確定の子音、誤打、リピート、縦横変更で動かない", t => {
  assert.doesNotMatch(html, /img-src|data:image\/webp|\.illustration|flipbook/);
  const result = build("rt" + roles.slice(2), segments, [{ ...films[1], from: 2, to: 3 }]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /@import|url\(|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(result.stdout, /@keyframes|animation:|transition:|requestAnimationFrame|setTimeout|setInterval/);
  const { doc, find, press, type, absent } = open(t, result.stdout);
  assert.equal(find("meta[http-equiv]").content, "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'");
  assert.equal(find("script, [src], [href]"), null);
  press("Enter");
  absent(films[1].data, "箱を開ける。");
  press("Enter");
  const image = find("main > img");
  const style = () => doc.defaultView.getComputedStyle(image);
  assert.equal(find(".phrased, article span, article br, #reading span, #reading br"), null);
  assert.equal(image.nextElementSibling, find("article"));
  assert.equal(image.getAttribute("alt"), "");
  assert.equal(style().aspectRatio, "5 / 2");
  assert.equal(style().objectFit, "cover");
  assert.equal(style().objectPosition, "0% 50%");
  type("ha");
  const position = style().objectPosition;
  assert.notEqual(position, "0% 50%");
  press("k");
  assert.equal(style().objectPosition, position);
  press("x");
  press("o", { repeat: true });
  find("#direction").click();
  assert.equal(find("img"), image);
  assert.equal(style().objectPosition, position);
  assert.equal(style().animationName, "none");
  assert.equal(find("#typed").textContent, "hak");
  assert.equal(find("#miss").textContent, "もう一度");
  assert.equal(doc.defaultView.getComputedStyle(find("#guide")).writingMode, "horizontal-tb");
  type("owoakeru.");
  assert.equal(style().objectPosition, "100% 50%");
});

const parts = [
  ...Array(28).fill(segments[0]),
  { display: "一折り、開く。", reading: "ひとおり、ひらく。" }, segments[2],
  segments[1], segments[3],
  { display: "色を変える。", reading: "いろをかえる。" }, segments[4], segments[2],
  ...segments.slice(5),
];
const illustrated = build("r".repeat(28) + "tttrtrtrvvvvv", parts, films);
assert.equal(illustrated.status, 0, illustrated.stderr);

function openIllustrated(t, reduced) {
  const images = [];
  const reader = open(t, illustrated.stdout, ({ document }) => {
    const create = document.createElement.bind(document);
    document.createElement = (...args) => {
      const element = create(...args);
      if (element.localName === "img") images.push(element);
      return element;
    };
  });
  assert.deepEqual(images.map(image => image.src), films.map(film => `data:image/webp;base64,${film.data}`));
  assert.ok(images.every(image => !image.isConnected));
  const { doc, find, absent } = reader;
  const motion = { matches: reduced };
  doc.defaultView.matchMedia = query => query === "(prefers-reduced-motion: reduce)" ? motion : { matches: false };
  function checkFilm(expected, frame) {
    assert.equal(images.length, films.length);
    absent(...films.filter(film => film !== expected).map(film => film.data));
    assert.equal(doc.querySelectorAll("img").length, expected ? 1 : 0);
    if (!expected) return;
    const image = find("main > img");
    assert.equal(image, images[films.indexOf(expected)]);
    assert.equal(image.decoding, "sync");
    assert.equal(image.src, `data:image/webp;base64,${expected.data}`);
    const position = image.style.objectPosition;
    assert.match(position, /^[\d.]+% 50%$/);
    // CSSOM は割合の小数部を丸めて返す。
    assert.ok(Math.abs(parseFloat(position) - 100 * frame / (expected.frames - 1)) < 0.0001, position);
    return image;
  }
  return { ...reader, motion, checkFilm };
}

for (const reduced of [false, true]) {
  const mode = reduced ? "句点でのみ最終コマに進む" : "確定かなと句読点ごとに進む";
  test(`初回と再読で${mode}。各期間の残りの行では最終コマを保つ`, t => {
    const { find, press, type, absent, checkFilm } = openIllustrated(t, reduced);
    function fold(film, kana) {
      const image = checkFilm(film, 0);
      for (const [i, keys] of kana.entries()) {
        type(keys.slice(0, -1));
        checkFilm(film, reduced ? 0 : i);
        press(keys.at(-1));
        checkFilm(film, reduced ? 0 : i + 1);
      }
      assert.equal(find("#next").textContent, ".");
      press(".");
      assert.equal(checkFilm(film, film.frames - 1), image);
    }

    for (const ku of ["ku", "cu"]) {
      checkFilm();
      for (let i = 0; i < 28; i++) press("Enter");
      checkFilm();
      absent("一折り、開く。", "ひとおり、ひらく。");
      press("Enter");
      fold(films[0], ["hi", "to", "o", "ri", ",", "hi", "ra", ku]);
      type("kami,isi");
      checkFilm(films[0], 9);
      absent("箱を開ける。", "はこをあける。");
      press(".");
      fold(films[1], ["ha", "ko", "wo", "a", "ke", "ru"]);
      absent("色を変える。", "いろをかえる。");
      press("Enter");
      fold(films[2], ["i", "ro", "wo", "ka", "e", "ru"]);
      press("Enter");
      checkFilm(films[2], 7);
      type("kami,ishi");
      checkFilm(films[2], 7);
      press(".");
      checkFilm();
      assert.equal(find("article").lastChild.textContent, "色を見る。");
      press("Enter");
      type("yamaameinukumo");
      assert.equal(find("#advance").textContent, "最後の句へ");
      checkFilm();
      absent("窓", "まど", "mado");
      press("Enter");
      type("mado");
      find("#advance").click();
      checkFilm();
    }
  });

  test(`動きの軽減を${reduced ? "解除" : "有効に"}しても、子音や誤打でコマが変わらない`, t => {
    const { find, press, type, motion, checkFilm } = openIllustrated(t, reduced);
    function switchDuringFold(film, first, [consonant, vowel], rest) {
      motion.matches = reduced;
      checkFilm(film, 0);
      type(first);
      const held = reduced ? 0 : 1;
      checkFilm(film, held);
      motion.matches = !reduced;
      press(consonant);
      assert.equal(find("#typed").textContent, first + consonant);
      checkFilm(film, held);
      press("x");
      assert.equal(find("#miss").textContent, "もう一度");
      checkFilm(film, held);
      press(vowel);
      const next = motion.matches ? held : 2;
      checkFilm(film, next);
      motion.matches = reduced;
      press("x");
      assert.equal(find("#miss").textContent, "もう一度");
      checkFilm(film, next);
      motion.matches = !reduced;
      type(rest);
      checkFilm(film, motion.matches ? held : film.frames - 2);
      press(".");
      checkFilm(film, film.frames - 1);
    }

    for (let i = 0; i < 29; i++) press("Enter");
    switchDuringFold(films[0], "hi", "to", "ori,hiraku");
    type("kami,isi.");
    switchDuringFold(films[1], "ha", "ko", "woakeru");
    press("Enter");
    switchDuringFold(films[2], "i", "ro", "wokaeru");
    press("Enter");
    type("kami,ishi");
    checkFilm(films[2], 7);
    press(".");
    checkFilm();
  });
}
