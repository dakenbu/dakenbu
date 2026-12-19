import { describe, expect, it } from "vitest";
import { JapaneseTypingEngine } from "./typing-engine";
import { numberReadings } from "./number-readings";

function create(display: string, reading: string) {
  return new JapaneseTypingEngine(reading, numberReadings({ display, reading }));
}

describe("長文打ちの漢数字", () => {
  it.each([
    ["一つ", "ひとつ", "hitotsu"],
    ["一つ", "ひとつ", "1tsu"],
    ["一つ", "ひとつ", "１tu"],
    ["一回", "いっかい", "1kai"],
    ["三つ", "みっつ", "3tu"],
    ["二通り", "ふたとおり", "2toori"],
    ["九十度", "きゅうじゅうど", "90do"],
    ["二十一回", "にじゅういっかい", "21kai"],
    ["三百六十五日", "さんびゃくろくじゅうごにち", "365nichi"],
    ["三百回", "さんびゃっかい", "300kai"],
    ["三百本", "さんびゃっぽん", "300ponn"],
    ["二つについて", "ふたつについて", "2tsunitsuite"],
    ["四つの質量", "よっつのしつりょう", "4tunoshituryou"],
    ["二〇二六年", "にぜろにろくねん", "2026nenn"],
    ["一九二二年", "いちきゅうににねん", "1922nenn"],
    ["二分の一で、", "にぶんのいちで、", "2bunnno1de,"],
    ["四分の一。", "よんぶんのいち。", "4bunnno1."],
    ["四分の一、", "よんぶんのいち、", "yonnbunnno1,"],
    ["一万二千三百四十五個", "いちまんにせんさんびゃくよんじゅうごこ", "12345ko"],
    ["まず、電子を一つずつ", "まず、でんしをひとつずつ", "mazu,densiwo1tuzutu"],
    ["本一冊", "ほんいっさつ", "hon1satu"],
    ["一つと一つ", "ひとつとひとつ", "1tsutohitotu"],
    ["二回と十二回", "にかいとじゅうにかい", "2kaito12kai"],
    ["四回と四回", "よんかいとしかい", "4kaito4kai"],
  ])("%s accepts %s via %s", (display, reading, keys) => {
    const engine = create(display, reading);
    expect(engine.getDisplayState()).toEqual(new JapaneseTypingEngine(reading).getDisplayState());
    for (const key of keys) expect(engine.inputKey(key).accepted, key).toBe(true);
    expect(engine.isCompleted()).toBe(true);
  });

  it("updates the guide after a digit, without consuming a wrong key", () => {
    const engine = create("九十度", "きゅうじゅうど");
    expect(engine.inputKey("9").expectedKey).toBe("0");
    expect(engine.inputKey("1").accepted).toBe(false);
    expect(engine.getDisplayState()).toMatchObject({ typedRomaji: "9", remainingRomaji: "0do" });
    expect(engine.inputKey("０").expectedKey).toBe("d");
  });

  it("does not switch halfway through a kana spelling or affect timed typing", () => {
    const engine = create("一つ", "ひとつ");
    engine.inputKey("h");
    expect(engine.inputKey("1").accepted).toBe(false);
    expect(new JapaneseTypingEngine("ひとつ").inputKey("1").accepted).toBe(false);
  });

  it.each([
    ["一緒", "いっしょ"], ["一人", "ひとり"], ["ひとつ", "ひとつ"],
    ["一つ", "べつ"], ["一つとひとつ", "ひとつとひとつ"],
    ["十百回", "じゅうひゃくかい"], ["２一回", "にいっかい"],
    ["二三回", "にさんかい"], ["一二回", "いちにかい"], ["二三人", "にさんにん"],
    ["一時の位置情報", "いっときのいちじょうほう"],
    ["自分の一歩", "じぶんのいっぽ"],
  ])("does not guess a digit for %s", (display, reading) => {
    expect(numberReadings({ display, reading }).size).toBe(0);
  });
});
