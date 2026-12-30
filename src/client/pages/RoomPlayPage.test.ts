import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { packLinks } from "../../shared/pack-links";
import { RoomLinks } from "../components/RoomLinks";
import { RoomEntry, withSavedPass } from "./RoomPlayPage";

const entry = (hasPasscode: boolean, joining: "training" | "play" | null = null, training = false) =>
  renderToStaticMarkup(createElement(RoomEntry, {
    room: { name: "テスト部", slug: "lab", hasPasscode },
    links: packLinks("/r/lab", "pack-A"),
    nickname: "部員A",
    training, joining,
    error: null,
    onSubmit() {},
  }));

describe("shared room entry", () => {
  it.each([false, true])("uses one nickname and the same required fields for both destinations (passcode %s)", protectedRoom => {
    const html = entry(protectedRoom);
    const forms = html.match(/<form\b.*?<\/form>/gs) ?? [];
    expect(forms).toHaveLength(1);
    const [form = ""] = forms;
    expect(form.match(/name="nickname"/g)).toHaveLength(1);
    expect(form).toMatch(/<input[^>]*required[^>]*value="部員A"/);
    expect(form.includes('name="passcode"')).toBe(protectedRoom);
    if (protectedRoom) expect(form).toMatch(/<input[^>]*type="password"[^>]*required/);
    const buttons = Array.from(form.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g));
    expect(buttons.map(m => m[2])).toEqual(["入室する", "基礎練習をする"]);
    expect(buttons.map(m => m[1].includes('type="submit"'))).toEqual([true, true]);
    expect(buttons[0][1]).toContain('value="play"');
    expect(buttons[1][1]).toContain('value="training"');
    expect(buttons[0][1]).toContain('class="btn-keycap ');
    expect(buttons[1][1]).toContain('class="btn-keycap-light ');
    expect(html).not.toContain("/r/lab/training");
    const links = html.matchAll(/<a href="([^"]+)" class="action-link"><span>([^<]+)<svg/g);
    expect(Array.from(links, m => [m[1], m[2]])).toEqual([
      ["/r/lab/live", "全体練習を開く"],
      ["/r/lab/ranking?packId=pack-A", "今週の番付を見る"],
      ["/training", "個人練習（通知なし）"],
    ]);
  });

  it.each([false, true])("defaults Enter to training on a training link (passcode %s)", protectedRoom => {
    const html = entry(protectedRoom, null, true);
    const buttons = Array.from(html.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g));
    expect(buttons.map(m => m[2])).toEqual(["基礎練習をする", "入室する"]);
    expect(buttons[0][1]).toContain('type="submit" value="training"');
    expect(buttons[0][1]).toContain('class="btn-keycap ');
    expect(buttons[0][1]).toContain('aria-describedby="room-training-hint"');
    expect(buttons[1][1]).toContain('type="submit" value="play"');
    expect(buttons[1][1]).not.toContain("aria-describedby");
    const notice = "英字・ローマ字の合格はルームに記録します。かな入力の記録はこのブラウザーにだけ残ります。";
    expect(html).toContain(notice);
    expect(html.indexOf(notice)).toBeLessThan(html.indexOf("入室する"));
  });

  it.each(["play", "training"] as const)("disables both actions during a %s admission", destination => {
    const html = entry(true, destination);
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html.match(/入室中…/g)).toHaveLength(1);
  });

  it.each(["番付", "今週の番付"])("opens one room from management alongside %s", rankingLabel => {
    const html = renderToStaticMarkup(createElement(RoomLinks, { slug: "lab", rankingLabel }));
    expect(html.match(/href="[^"]+"/g)).toEqual(['href="/r/lab"', 'href="/r/lab/ranking"']);
    expect(html).toContain("ルームを開く");
    expect(html).toContain(rankingLabel);
    expect(html.match(/class="btn-scissor-light"/g)).toHaveLength(2);
    expect(html).not.toContain("action-link");
  });

  it("uses underlined links only when the dashboard requests them in the body", () => {
    const html = renderToStaticMarkup(createElement(RoomLinks, { slug: "lab", rankingLabel: "番付", inBody: true }));
    expect(html).toContain('href="/r/lab" class="action-link"><span>ルームを開く</span>');
    expect(html).toContain('href="/r/lab/ranking" class="action-link"><span>番付</span>');
  });

  it("keeps the best grade and guide setting when saves finish after switching views", () => {
    const first = withSavedPass({ bestGrade: null, passes: [], notification: null }, { grade: 5 }, { examId: "test5", guided: true });
    const higher = withSavedPass(first, { grade: 4 }, { examId: "test4", guided: true });
    const solo = withSavedPass(higher, { grade: 5 }, { examId: "test5", guided: false });
    expect(solo.bestGrade).toBe(4);
    expect(solo.passes).toHaveLength(2);
    expect(solo.passes).toContainEqual({ examId: "test5", guided: false });
    expect(withSavedPass(solo, { grade: 5 }, { examId: "test5", guided: true })).toBe(solo);
    const dan = withSavedPass(solo, { dan: 2 }, { examId: "dan2", guided: false });
    const older = withSavedPass(dan, { dan: 1 }, { examId: "dan1", guided: false });
    const updated = withSavedPass(older, { grade: 1 }, { examId: "test1", guided: false });
    expect(updated).toMatchObject({ bestGrade: 1, bestDan: 2 });
  });
});
