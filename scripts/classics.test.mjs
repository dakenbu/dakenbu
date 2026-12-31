// 小倉百人一首の本文・読み・打鍵例は CC BY-SA 4.0。Wikisource 投稿者、版、変更点は
// ../data/classics/SOURCES.md 参照。照合用の転記は出題には使わない。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";

const pilot = JSON.parse(readFileSync(new URL("../data/classics/pilot.json", import.meta.url), "utf8"));
const sources = readFileSync(new URL("../data/classics/SOURCES.md", import.meta.url), "utf8");

// 底本の通し本文、採用読みの通し転記、手入力例。区間やエンジンから生成しない。
const full = {
  "ogura-001": [
    "秋の田のかりほの庵のとまをあらみわが衣手は露にぬれつつ",
    "あきのたのかりおのいおのとまをあらみわがころもではつゆにぬれつつ",
    "akinotanokarionoionotomawoaramiwagakoromodehatsuyuninuretsutsu",
  ],
  "ogura-002": [
    "春過ぎて夏来にけらし白妙の衣ほすてふ天の香具山",
    "はるすぎてなつきにけらししろたえのころもほすちょうあまのかぐやま",
    "harusugitenatsukinikerashishirotaenokoromohosuchouamanokaguyama",
  ],
  "ogura-003": [
    "足引きの山鳥の尾のしだり尾のながながし夜をひとりかもねむ",
    "あしびきのやまどりのおのしだりおのながながしよをひとりかもねん",
    "ashibikinoyamadorinoonoshidariononaganagashiyowohitorikamonenn",
  ],
};

// 嵯峨嵐山文華館の句切りと PolygonDrill の読み。上三句と下二句を別々に保持。
const poems = {
  "ogura-001": {
    number: 1, author: "天智天皇", authorReading: "てんじてんのう",
    upper: [["秋の田の", "あきのたの"], ["かりほの庵の", "かりおのいおの"], ["苫をあらみ", "とまをあらみ"]],
    lower: [["わが衣手は", "わがころもでは"], ["露にぬれつつ", "つゆにぬれつつ"]],
    keys: "wagakoromodehatsuyuninuretsutsu",
  },
  "ogura-002": {
    number: 2, author: "持統天皇", authorReading: "じとうてんのう",
    upper: [["春すぎて", "はるすぎて"], ["夏来にけらし", "なつきにけらし"], ["白妙の", "しろたえの"]],
    lower: [["衣ほすてふ", "ころもほすちょう"], ["天の香具山", "あまのかぐやま"]],
    keys: "koromohosuchouamanokaguyama",
  },
  "ogura-003": {
    number: 3, author: "柿本人麻呂", authorReading: "かきのもとのひとまろ",
    upper: [["あしびきの", "あしびきの"], ["山鳥の尾の", "やまどりのおの"], ["しだり尾の", "しだりおの"]],
    lower: [["ながながし夜を", "ながながしよを"], ["ひとりかも寝む", "ひとりかもねん"]],
    keys: "naganagashiyowohitorikamonenn",
  },
};

const variants = {
  苫をあらみ: "とまをあらみ",
  春すぎて: "春過ぎて",
  あしびきの: "足引きの",
  ひとりかも寝む: "ひとりかもねむ",
};

function checkPoem(item) {
  const { upper, lower, keys, ...metadata } = poems[item.id];
  expect(item).toMatchObject(metadata);
  const convert = ([text, reading]) => ({ text: variants[text] ?? text, reading });
  expect(item.segments.slice(0, 3)).toEqual(upper.map(convert));
  expect(item.segments.slice(3)).toEqual(lower.map(convert));
}

function checkKeys(reading, keys) {
  const engine = new JapaneseTypingEngine(reading);
  for (const [i, key] of [...keys].entries()) {
    const last = i === keys.length - 1;
    expect(engine.isCompleted()).toBe(false);
    expect(engine.inputKey(key)).toMatchObject({ accepted: true, wordCompleted: last });
    expect(engine.isCompleted()).toBe(last);
  }
  const wrong = new JapaneseTypingEngine(reading);
  expect(wrong.inputKey("x")).toMatchObject({ accepted: false, wordCompleted: false });
  for (const key of keys.slice(1)) expect(wrong.inputKey(key).wordCompleted).toBe(false);
  expect(wrong.isCompleted()).toBe(false);
}

test("第1〜3番が番号順に並び、固定ID・教材版と出典が一致する", () => {
  expect(pilot.map(item => item.id)).toEqual(Object.keys(full));
  const records = sources.split("\n### ").slice(1);
  expect(records).toHaveLength(3);
  for (const [index, { id, number, revision }] of pilot.entries()) {
    expect(number).toBe(index + 1);
    expect(revision).toBe(1);
    const record = records[index];
    expect(record.split("\n")[0]).toBe(`${id} v${revision}`);
    expect(record).toContain(`第${number}番 ${poems[id].author}`);
    expect(record).toContain("https://ja.wikisource.org/w/index.php?oldid=240235");
    expect(record).toContain(`https://samac.jp/search/poems_detail.php?id=${number}`);
  }
});

test("第1〜3番の出典・変更内容・利用条件を追跡できる", () => {
  for (const term of [
    "2026-12-30", "日本語版 Wikisource 投稿者", "title=小倉百人一首&action=history",
    "https://polygondrill.com/firstkaruta/list", "第三句の後で上下を分ける",
    "https://creativecommons.org/licenses/by-sa/3.0/legalcode.en",
    "https://creativecommons.org/licenses/by-sa/4.0/deed.ja",
    "CC BY-SA 4.0", "公開サイト", "公開リポジトリ", "無保証", "保留は0件",
  ]) expect(sources).toContain(term);
});

const join = (segments, field) => segments.map(part => part[field]).join("");

for (const item of pilot) {
  const { id, segments } = item;
  test(`${id} 全文と打鍵`, () => {
    const [text, reading, keys] = full[id];
    expect(join(segments, "text")).toBe(text);
    expect(join(segments, "reading")).toBe(reading);
    checkKeys(join(segments, "reading"), keys);
  });
  test(`${id} 作者・上下五句と下の句の打鍵`, () => {
    checkPoem(item);
    const reading = join(segments.slice(3), "reading");
    expect(reading).toBe(poems[id].lower.map(pair => pair[1]).join(""));
    checkKeys(reading, poems[id].keys);
  });
}

const first = pilot[0];
for (const fields of [["text"], ["reading"], ["text", "reading"]]) {
  test(`あらみの移動を検出する（${fields.join("・")}）`, () => {
    const copy = structuredClone(first);
    for (const field of fields) {
      copy.segments[2][field] = copy.segments[2][field].slice(0, -3);
      copy.segments[3][field] = "あらみ" + copy.segments[3][field];
      expect(join(copy.segments, field)).toBe(join(first.segments, field));
    }
    expect(() => checkPoem(copy)).toThrow();
  });
}

test("句の入替と欠落を検出する", () => {
  const swapped = structuredClone(first);
  const parts = swapped.segments;
  [parts[0], parts[1]] = [parts[1], parts[0]];
  expect(() => checkPoem(swapped)).toThrow();
  expect(() => checkPoem({ ...first, segments: first.segments.slice(0, 4) })).toThrow();
});
