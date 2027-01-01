// 教材部分は data/classics/SOURCES.md と OGURA.md に従い CC BY-SA 4.0。
import { expect, test } from "vitest";
import { kanaKeys } from "../../shared/kana-layout";
import { ogura } from "../../shared/ogura";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { start, type Mode } from "./classics";
import { createOguraKana, createOguraTyping, createPhraseGuide, oguraGuide } from "./ogura-typing";

test("JISかなで全100首の5方式と第17番の別読みを打てる。句の切替と完了は各末尾の正打で一度だけ", () => {
  let attempts = 0;
  for (const item of ogura) {
    function playKana(mode: Mode, parts: string[]) {
      const round = start(item, mode, "kana");
      const { engine, guide } = createOguraKana(round);
      for (const [index, reading] of parts.entries()) {
        const keys = [...reading].flatMap(ch => kanaKeys(ch)!);
        const labels = keys.map(key => key.label).join("");
        for (const [i, key] of keys.entries()) {
          const typed = labels.slice(0, i);
          expect(guide(engine.display(), round.usedModel), item.id + mode).toEqual(parts.length === 5
            ? { index, typed, remaining: labels.slice(i), nextKey: key } : { typed });
          const result = engine.input(key);
          expect(result?.accepted).toBe(true);
          expect(result?.wordCompleted).toBe(index === parts.length - 1 && i === keys.length - 1);
        }
      }
      expect(engine.display()).toMatchObject({ reading: parts.join(""), remaining: "" });
      expect(engine.input({ code: "KeyA", shift: false })).toBeUndefined();
      attempts++;
    }
    const lines = item.segments.map(part => part.reading);
    for (const mode of ["full", "hundred"] as const) playKana(mode, lines);
    for (const mode of ["lower", "kimari"] as const) playKana(mode, [lines.slice(3).join("")]);
    playKana("author", [item.authorReading]);
    if (item.number === 17) playKana("author", ["ありわらのなりひらあそん"]);
  }
  expect(attempts).toBe(501);
});

test("「が」の「か」だけでは完了せず、手本を出しても濁点から続ける", () => {
  const { engine, guide } = createOguraKana(start({ ...ogura[0], authorReading: "が" }, "author", "kana"));
  expect(engine.input({ code: "KeyT", shift: false })).toMatchObject({ accepted: true, wordCompleted: false });
  expect(guide(engine.display(), false)).toEqual({ typed: "か" });
  expect(guide(engine.display(), true)).toMatchObject({ typed: "か", remaining: "゛", nextKey: { code: "BracketLeft" } });
  expect(engine.input({ code: "BracketLeft", shift: false })).toMatchObject({ accepted: true, wordCompleted: true });
});

function play(number: number, mode: "full" | "hundred" = "full") {
  const item = ogura[number - 1];
  const { engine } = createOguraTyping(start(item, mode));
  const guide = createPhraseGuide(item.segments);
  let phrase = guide(engine.getDisplayState());
  return {
    engine,
    type(keys = "") {
      for (const key of keys) {
        const result = engine.inputKey(key);
        expect(result.accepted).toBe(key !== "!");
        if (result.accepted) phrase = guide(engine.getDisplayState());
      }
      return phrase;
    },
  };
}

for (const mode of ["full", "hundred"] as const) {
  test(mode + " 全100首の各打鍵で、現在句だけを案内し、最後の正打で完了する", () => {
    for (const item of ogura) {
      const { engine, type } = play(item.number, mode);
      let rest = engine.getDisplayState().remainingRomaji;
      for (const [index, { reading }] of item.segments.entries()) {
        // Compare against the individual phrase, allowing the joined ん and んう spellings.
        let keys = new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;
        if (keys.endsWith("nn") && !rest.startsWith(keys)) keys = keys.slice(0, -1);
        if (reading.startsWith("う") && rest.startsWith("wu")) keys = "w" + keys;
        expect(rest.startsWith(keys), item.id).toBe(true);
        for (let i = 0; i < keys.length; i++) {
          expect(type(), item.id).toEqual({ index, typed: keys.slice(0, i), remaining: keys.slice(i) });
          expect(engine.getDisplayState().remainingRomaji[0]).toBe(keys[i]);
          type(keys[i]);
        }
        rest = rest.slice(keys.length);
      }
      expect(rest).toBe("");
      expect(engine.isCompleted()).toBe(true);
      expect(type()).toBeUndefined();
    }
  });
}

for (const spelling of ["n", "nn", "n'", "xn"]) {
  test("第56番の句末 " + spelling + " と次句の子音を区別する", () => {
    const { type, engine } = play(56);
    expect(type("arazara")).toEqual({ index: 0, typed: "arazara", remaining: "n" });
    if (spelling === "xn") expect(type("x")).toEqual({ index: 0, typed: "arazarax", remaining: "n" });
    const next = { index: 1, typed: "", remaining: "konoyonohokano" };
    expect(type("n")).toEqual(next);
    expect(type("!")).toEqual(next);
    if (spelling.startsWith("n")) expect(type(spelling.slice(1))).toEqual(next);
    if (spelling === "n") expect(engine.getDisplayState().kanaIndex).toBe(4);
    expect(type("k")).toEqual({ ...next, typed: "k", remaining: "onoyonohokano" });
    if (spelling === "n") expect(engine.getDisplayState().kanaIndex).toBe(4);
    expect(type("o")).toEqual({ ...next, typed: "ko", remaining: "noyonohokano" });
  });
}

test("第65番のん＋なは二つ目の n で次句へ移る", () => {
  const { type } = play(65, "hundred");
  expect(type("uramiwabihosanusodedaniarumonowokoinikutinan")).toEqual({
    index: 3, typed: "koinikutinan", remaining: "n",
  });
  expect(type("n")).toEqual({ index: 4, typed: "", remaining: "nakosooshikere" });
  expect(type("n")).toEqual({ index: 4, typed: "n", remaining: "akosooshikere" });
});

test("第84番のん＋うは n の後に wu、明示したんの後に u を案内する", () => {
  const before = "nagaraebamatakonogoroyashinobare";
  const { type } = play(84);
  expect(type(before + "n")).toEqual({ index: 3, typed: "", remaining: "wushitomishiyozo" });
  expect(type("w")).toEqual({ index: 3, typed: "w", remaining: "ushitomishiyozo" });
  expect(type("hu")).toEqual({ index: 3, typed: "whu", remaining: "shitomishiyozo" });
  for (const first of ["n", "x"]) {
    const other = play(84);
    if (first === "x") expect(other.type(before + first)?.remaining).toBe("n");
    else other.type(before + first);
    expect(other.type("n")).toEqual({ index: 3, typed: "", remaining: "ushitomishiyozo" });
  }
});

test("別綴りの長さや途中の誤打にかかわらず、句をまたぐ入力から次句分だけを示す", () => {
  const { type } = play(17);
  expect(type("t")).toEqual({ index: 0, typed: "t", remaining: "ihayaburu" });
  expect(type("ihayabur!uc")).toEqual({ index: 1, typed: "c", remaining: "amiyomokikazu" });
  expect(type("amiyomokikazutatu")).toEqual({ index: 2, typed: "tatu", remaining: "tagawa" });
  expect(type("tagawakara")).toEqual({ index: 3, typed: "kara", remaining: "kurenaini" });
});

for (const mode of ["lower", "kimari"] as const) {
  test(mode + " 第17番で子音・母音・誤打を区別し、開示しても打鍵位置を保つ", () => {
    const { engine } = createOguraTyping(start(ogura[16], mode));
    const guide = (show = false) => oguraGuide(engine.getDisplayState(), show);
    expect(guide()).toEqual({ typed: "", confirmed: "" });
    for (const [key, typed, confirmed] of [
      ["k", "k", ""], ["a", "ka", "か"], ["x", "ka", "か"], ["r", "kar", "か"], ["a", "kara", "から"],
    ]) {
      expect(engine.inputKey(key)).toMatchObject({ accepted: key !== "x", wordCompleted: false });
      expect(guide()).toEqual({ typed, confirmed });
    }
    expect(guide(true)).toEqual({
      typed: "kara", confirmed: "から", reading: "くれないにみずくくるとは", remaining: "kurenainimizukukurutoha",
    });
  });
}

for (const [prefix, kana] of [["arih", "ありはら"], ["ariw", "ありわら"]]) {
  test("第17番の作者は " + prefix + " の時点で手本も入力した読みに対応する", () => {
    const { word, engine } = createOguraTyping(start(ogura[16], "author"));
    expect(word.alternatives).toEqual(["ありわらのなりひらあそん"]);
    for (const key of "ari") expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.inputKey("x").accepted).toBe(false);
    expect(engine.inputKey(prefix[3]).accepted).toBe(true);
    expect(oguraGuide(engine.getDisplayState(), false)).toEqual({ typed: prefix, confirmed: "あり" });
    const shown = oguraGuide(engine.getDisplayState(), true);
    expect(shown.confirmed + shown.reading).toBe(kana + "のなりひらあそん");
    expect(shown.remaining).toBe("aranonarihiraasonn");
    for (const key of "aranonarihiraason") expect(engine.inputKey(key).accepted).toBe(true);
    expect(oguraGuide(engine.getDisplayState(), false).confirmed).toBe(kana + "のなりひらあそ");
    expect(engine.inputKey("'")).toMatchObject({ accepted: true, wordCompleted: true });
    expect(engine.getDisplayState().reading).toBe(kana + "のなりひらあそん");
  });
}

test("語中のんは次のかなと合わせて確定でき、んの直後がな行なら区切って打つ", () => {
  for (const spelling of ["tenji", "tennji", "texnzi", "ten'zi"]) {
    const { engine } = createOguraTyping(start(ogura[0], "author"));
    for (const key of spelling) expect(engine.inputKey(key).accepted).toBe(true);
    expect(oguraGuide(engine.getDisplayState(), false)).toEqual({ typed: spelling, confirmed: "てんじ" });
    for (const key of "ten") expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.inputKey("o").accepted).toBe(false);
    for (const key of "nnou") expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.isCompleted()).toBe(true);
  }
});

test("別綴りの途中で手本を出しても採用した綴りから続きを案内する", () => {
  const { engine } = createOguraTyping(start(ogura[16], "full"));
  expect(engine.inputKey("t").accepted).toBe(true);
  expect(oguraGuide(engine.getDisplayState(), true)).toMatchObject({
    typed: "t", confirmed: "", remaining: expect.stringMatching(/^ihayaburu/),
  });
  expect(engine.inputKey("i").accepted).toBe(true);
  expect(oguraGuide(engine.getDisplayState(), true).confirmed).toBe("ち");
});

test("教材で指定していない辞書読みを採用しない", () => {
  const item = { ...ogura[0], author: "明日", authorReading: "あす" };
  const { word, engine } = createOguraTyping(start(item, "author"));
  expect(word.alternatives).toEqual([]);
  for (const key of "as") expect(engine.inputKey(key).accepted).toBe(true);
  expect(engine.inputKey("h").accepted).toBe(false);
  expect(engine.inputKey("u").wordCompleted).toBe(true);
  for (const mode of ["lower", "kimari", "full", "hundred"] as const) {
    expect(createOguraTyping(start(item, mode)).word.alternatives).toEqual([]);
  }
});
