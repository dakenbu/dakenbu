// 教材部分は data/classics/SOURCES.md と OGURA.md に従い CC BY-SA 4.0。
import { expect, test } from "vitest";
import { ogura } from "../../shared/ogura";
import { start } from "./classics";
import { createOguraTyping, oguraGuide } from "./ogura-typing";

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
