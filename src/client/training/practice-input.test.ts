import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { begin, strike } from "./lessons";
import { createCheerPlayer, voices } from "./cheer-voices";
import { createCheers } from "./cheers";
import { Practice } from "./Practice";

vi.mock("./cheer-voices", async importOriginal => ({
  ...await importOriginal<typeof import("./cheer-voices")>(),
  voices: [
    { id: "a", name: "あおい", clips: new Map([["good-0", "a.mp3"]]) },
    { id: "b", name: "みどり", clips: new Map([["good-0", "b.wav"]]) },
  ],
}));

function practice(id: string, guide: boolean, typed = "", cheer = false, voiceId?: string, layout: "jis" | "us" = "jis") {
  const initial = [...typed].reduce((run, key, i) => strike(run, key, i), begin(id, guide));
  return renderToStaticMarkup(createElement(Practice, {
    id, initial, cheer, voice: voices.find(item => item.id === voiceId), cheers: createCheers(),
    player: createCheerPlayer(), onCheer() {}, layout, checkVersion: async () => true,
    onLayout() {}, onGuide() {}, onDone() {}, onExit() {},
  }));
}

describe("基礎練習のお題と入力欄", () => {
  it("段位では配列に合わせて同じ指での往復と指の受け渡しを区別する", () => {
    expect(practice("codeQuotes", true)).toContain("左手の薬指で 「&quot;」 と x を2往復。");
    expect(practice("codeQuotes", true, "", false, undefined, "us"))
      .toContain("「&quot;」 は右手の小指、x は左手の薬指で。");
    expect(practice("shortSounds", true)).toContain("右手の中指で k と i を2往復。");
    const example = practice("shortSounds", true, "kikikkippuwokaukikik");
    expect(example).toContain("右手の中指で k から i へ。");
    expect(example).toContain(">ki</span>");
    expect(practice("shortSounds", false, "kikik")).not.toContain("右手の中指で");
  });

  it("例題のコンマやピリオドを説明文の句読点と区別する", () => {
    expect(practice("englishReplies", true)).toContain("y は右手の人差し指、「,」 は右手の中指で。");
    const first = begin("englishLines", true).groups.slice(0, 4).join("");
    expect(practice("englishLines", true, first)).toContain("右手の薬指で 「.」 と o を2往復。");
  });

  it("例題で別のローマ字を使うと消える移動には下線も説明も残さない", () => {
    const before = practice("shortResults", true, "ufufu");
    expect(before).toContain("f は左手の人差し指、u は右手の人差し指で。");
    expect(before).toContain(">fu</span>");
    const after = practice("shortResults", true, "ufufugurahu");
    expect(after).toContain("お題 gurahu");
    expect(after).not.toContain("f は左手の人差し指");
    expect(after).not.toContain("underline decoration-pine");
    const alternate = practice("shortSeminar", true, "jujujashitanozeminozyu");
    expect(alternate).toContain("お題 ashitanozeminozyunbi");
    expect(alternate).not.toContain("underline decoration-pine");
  });

  it("「ん」を nn と打ったときは2番目の n から h へ移る箇所を示す", () => {
    const first = begin("mixedNames", true).groups.slice(0, 5).join("");
    const html = practice("mixedNames", true, first + "joukennha");
    expect(html).toContain("お題 joukennhax");
    expect(html).toContain(">nh</span>");
    expect(html).toContain("右手の人差し指で n から h へ。");
    expect(html).toContain("ミス 0 回");
  });

  it("2往復の直後は、その単語の中で人差し指が進む向きを示す", () => {
    expect(practice("ru", true, "frfrf")).toContain("afraid の F から R へ、左手の人差し指を動かします。");
    expect(practice("ru", true, "frfrfafraidfrfrf")).toContain("airfare の R から F へ、左手の人差し指を戻します。");
    expect(practice("ru", false, "frfrf")).not.toContain("afraid の F");
    expect(practice("p", true, "lplpl")).toContain("L は薬指、P は小指");
  });

  it("境目は手前のお題で移動方向を示し、ガイドなしなら予告の単語だけを示す", () => {
    expect(practice("reach", true)).toContain("fgfgf の最後の F から、次の G へ。");
    const lag = practice("reach", true, "fgfgfgasfgfgfla");
    expect(lag).toContain("lag の最後の G から、次の F へ。");
    expect(lag).toContain("お題 lag の 3 文字目、g");
    expect(lag).toContain('>flag</span>');
    expect(lag).toContain("G → F");
    const hidden = practice("reach", false, "fgfgfgasfgfgfla");
    expect(hidden).toContain('>flag</span>');
    expect(hidden).not.toContain("G → F");
    expect(hidden).not.toContain("の最後の");
  });

  it.each([true, false])("ガイドの有無にかかわらず、お題の位置で入力できる（ガイド %s）", guide => {
    const html = practice("intro", guide, "f");
    const fields = html.match(/<input [^>]*type="text"[^>]*>/g) ?? [];
    expect(html).toMatch(/aria-checked="false" aria-describedby="[^"]+">応援/);
    expect(fields).toHaveLength(1);
    const [field = ""] = fields;
    expect(field).toContain('aria-label="練習用入力欄"');
    expect(field).toContain('aria-describedby="drill-target drill-hint"');
    expect(field).not.toContain("placeholder");
    expect(html.indexOf(field)).toBeGreaterThan(html.indexOf("drill-cursor"));
    expect(html.indexOf(field)).toBeLessThan(html.indexOf("次　"));
    expect(html).toContain("お題 fj の 2 文字目、j");
    expect(html).toContain("半角英数でお題を打ってください");
  });

  it("応援がオンのときだけ話者を選べて、文字のみでは試聴を出さない", () => {
    const off = practice("intro", true, "", false, "a");
    expect(off).toContain("文字や声で応援。「ヤジあり」も選べます。");
    expect(off).not.toContain("応援の声");
    expect(off).not.toContain("応援スタイル");
    expect(off).not.toContain(">ヤジあり</button>");
    const silent = practice("intro", true, "", true);
    expect(silent).not.toContain("「ヤジあり」も選べます。");
    expect(silent).toContain("応援スタイル");
    expect(silent).toContain('aria-pressed="true">ふつう');
    expect(silent).toContain('aria-pressed="false">ヤジあり');
    expect(silent).toContain('aria-pressed="true">文字のみ');
    expect(silent).not.toContain('class="voice-preview"');
    const voiced = practice("intro", false, "", true, "b");
    expect(voiced).toContain('aria-pressed="false">あおい');
    expect(voiced).toContain('aria-pressed="true">みどり');
    expect(voiced).toContain("みどりを試聴");
  });

  it("応援とガイドを使わないときも打鍵音の種類を選べる", () => {
    const html = practice("intro", false);
    expect(html.replace(/<[^>]+>/g, "")).toContain("打鍵音 ON");
    expect(html).toContain('aria-label="練習設定"');
    const settings = html.slice(html.indexOf("<dialog"), html.indexOf("</dialog>"));
    expect(settings).toContain('aria-label="打鍵音の種類"');
    expect(settings).toContain('aria-checked="false">キーと指のガイド');
    expect(settings).toContain('aria-label="キーボード配列"');
    expect(settings).toContain("ミスしたときの音");
    expect(settings).toContain('aria-pressed="true">ブッ</button>');
  });

  it("空白の表示と読み方、課題別の案内を残す", () => {
    const space = practice("capital", true, "AJA");
    expect(space).toMatch(/class="drill-cursor[^"]*">␣<\/span>/);
    expect(space).toContain("お題 A B の 2 文字目、空白");
    expect(practice("kana", true)).toContain("半角英数でローマ字を入力してください");
    expect(practice("sounds", true)).toContain("「し」は shi でも si でも打てます");
  });

  it.each(["dan1", "dan2", "dan3", "dan4", "dan5"])("%s の受験中だけガイドを隠し、設定からも変更できない", id => {
    const html = practice(id, true);
    expect(html).toContain("ガイドなし");
    expect(html).not.toContain("drill-keys");
    expect(html).not.toContain("drill-hands");
    expect(html).not.toContain('aria-checked="false">キーと指のガイド');
    expect(html).toContain("段位の力だめしでは、キーと指のガイドは使えません。");
    expect(html).toContain("やり直す");
    expect(html).toContain("時間制限なし");
    expect(html).toContain("打鍵音の種類");
    expect(html).toContain("問");
  });

  it("五段の通常練習ではガイドを出せて、英字と空白の入力方法を案内する", () => {
    const html = practice("mixedLab", true, "K K Kondowo300");
    expect(html).toContain("drill-keys");
    expect(html).toContain("温度を300 Kに保つ");
    expect(html).toContain('class="drill-cursor ">␣</span>');
    expect(html).toContain("K␣K␣K");
    expect(html).toContain("␣ は親指、K は右手の中指で。");
    expect(practice("mixedLab", false, "K K K")).toContain("日本語は小文字のローマ字で、英数字と記号は見本どおりに打ちます。");
    expect(html).toContain('aria-checked="true">キーと指のガイド');
    expect(practice("test1", true)).toContain("drill-keys");
  });
});
