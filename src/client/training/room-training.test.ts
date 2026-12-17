import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomMemberInfo } from "../../shared/types";
import { physicalKey, shiftLegend } from "../../shared/training-keyboard";
import * as cheerAudio from "./cheer-voices";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { fresh, listenForOptOut, readProgress, saveLayout, saveProgress } from "./progress";
import { coversPass, forgetRetry, keepRetry, missingPrerequisite, unsavedPasses } from "./room-pass-retry";
import { TrainingShare } from "./TrainingShare";
import { mergePassUpdate, passMessage, RoomNotice } from "./RoomTraining";
import TrainingPage from "./TrainingPage";

const member: RoomMemberInfo = {
  id: "member-a", nickname: "部員A", linkedUserId: null,
  training: { passes: [], bestGrade: null, notification: { provider: "slack", target: "target-a" } },
};

function setup() {
  const data = new Map<string, string>();
  const session = new Map<string, string>();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    history: { state: null },
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    },
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  }));
  return data;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("room and private training", () => {
  it("keeps cheers off for old saves and separates settings and previous misses by member", () => {
    const data = setup();
    expect(fresh().cheer).toBe(false);
    data.set("dakenbu_training_v1", JSON.stringify({ ...fresh(), cheer: undefined, lastMisses: undefined }));
    expect(readProgress()).toEqual(fresh());
    saveProgress({ ...fresh(), cheer: true, lastMisses: { intro: 2, middle: -1 } }, member.id);
    expect(readProgress(member)).toMatchObject({ cheer: true, lastMisses: { intro: 2 } });
    expect(readProgress(member).lastMisses.middle).toBeUndefined();
    expect(readProgress()).toEqual(fresh());
    saveProgress(null, member.id);
    expect(readProgress(member)).toEqual(fresh());
  });

  it("restores only a known speaker for the current member and falls back to text after removal", () => {
    setup();
    const selected = { id: "test-voice", name: "みどり", clips: new Map([["good-0", "m.wav"]]) };
    const available = vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([selected]);
    saveProgress({ ...fresh(), cheer: true, cheerVoice: selected.id }, member.id);
    expect(readProgress(member).cheerVoice).toBe(selected.id);
    expect(readProgress().cheerVoice).toBeNull();
    expect(readProgress({ ...member, id: "member-b" }).cheerVoice).toBeNull();
    available.mockReturnValue([]);
    expect(readProgress(member)).toMatchObject({ cheer: true, cheerVoice: null });
  });

  it("offers local recovery instead of promising room storage when training is not yet available", () => {
    const room = { name: "研究室", slug: "lab", anonymousToken: "member-secret", returnTo: "/r/lab",
      member: { ...member, training: { ...member.training, notification: null, unavailable: true as const } } };
    const html = renderToStaticMarkup(createElement(RoomNotice, { room, change() {} }));
    expect(html).toContain("同じタブから保存し直せます");
    expect(html).not.toContain("このルームに記録します");
    expect(html).not.toContain('type="checkbox"');
    const recovered = renderToStaticMarkup(createElement(RoomNotice, { room, change() {}, storageRestored: true }));
    expect(recovered).not.toContain("一時休止");
    expect(recovered).toContain("このルームに記録します");
  });

  it.each([
    ["sent", "初合格は連携先に通知済みです。"],
    ["failed", "初合格の通知が届いたか確認できませんでした。"],
    ["skipped", "初合格は通知していません。"],
  ] as const)("preserves %s and the unassisted upgrade in both response orders", (status, expected) => {
    const saving = mergePassUpdate(undefined, { status: "saving" });
    const upgraded = mergePassUpdate(saving, { status: "upgraded" })!;
    expect(passMessage(upgraded)).not.toContain("通知はありません");
    const late = mergePassUpdate(upgraded, { status }, true)!;
    const early = mergePassUpdate(mergePassUpdate(saving, { status }, true), { status: "upgraded" })!;
    expect(early).toEqual(late);
    expect(passMessage(late)).toContain("ガイドなしに更新");
    expect(passMessage(late)).toContain(expected);
    expect(passMessage(mergePassUpdate(late, { status: "known" })!)).toContain(expected);
    expect(mergePassUpdate(undefined, { status }, true)).toBeUndefined();
  });

  it("keeps the stronger retry when the first pass is announced after the upgrade fails", () => {
    const retry = { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 };
    const failed = mergePassUpdate(undefined, { status: "error", retry });
    const merged = mergePassUpdate(failed, { status: "sent" }, true)!;
    expect(merged).toMatchObject({ status: "error", retry });
    expect(passMessage(merged)).toContain("通知済み");
  });

  it("separates room progress, restores passes and shares only the keyboard preference", () => {
    const data = setup();
    const personal = { ...fresh(), guide: false, completed: ["intro", "middle"] };
    saveProgress(personal);
    const linked = { ...fresh(), notifyTarget: "target-a", completed: ["intro"], resume: "middle" };
    saveProgress(linked, member.id);
    saveLayout("us");
    expect(readProgress()).toEqual({ ...personal, layout: "us" });
    expect(readProgress(member)).toEqual({ ...linked, layout: "us" });
    expect(readProgress({ ...member, id: "member-b" })).toEqual({ ...fresh(), layout: "us" });
    for (const notification of [null, { provider: "slack" as const, target: "another-installation" }]) {
      expect(readProgress({ ...member, training: { ...member.training, notification } }).notifyTarget).toBeUndefined();
    }
    const earned = { ...member, training: {
      ...member.training, bestGrade: 4, passes: [
        { examId: "test4", guided: true }, { examId: "test5", guided: false }, { examId: "removed", guided: false },
      ],
    } };
    expect(readProgress(earned)).toMatchObject({ resume: "ei", exams: { test4: ["guided"], test5: ["solo"] } });
    saveProgress(null, member.id);
    expect(readProgress(earned)).toMatchObject({ resume: "ei", completed: [], layout: "us" });
    expect(readProgress(earned).notifyTarget).toBeUndefined();
    expect(readProgress().completed).toEqual(personal.completed);
    expect(JSON.stringify([...data])).not.toMatch(/部員A|target-a/);
  });

  it("shows the layout before the first Space and offers an unchecked, member-only notification choice", () => {
    setup();
    const solo = renderToStaticMarkup(createElement(TrainingPage, {}));
    expect(solo).toContain('type="range"');
    expect(solo).toContain('aria-label="キーボード配列"');
    expect(solo).toContain('aria-valuetext="日本語 JIS"');
    expect(solo).toContain("Shift + 2");
    expect(solo).not.toContain("drill-room-info");
    expect(solo).toContain('aria-describedby="drill-personal-info"');
    expect(solo).toContain("チームには通知されません");
    expect(solo.indexOf("チームには通知されません")).toBeLessThan(solo.indexOf("仮入部を始める"));
    expect(solo.indexOf("英語 US")).toBeLessThan(solo.indexOf("仮入部を始める"));
    expect(solo).not.toContain("初合格を");
    const room = { name: "研究室", slug: "lab", anonymousToken: "member-secret", member, returnTo: "/r/lab?packId=A" };
    saveLayout("us");
    const linked = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(linked).toContain('aria-valuetext="英語 US"');
    expect(linked).toContain("研究室");
    expect(linked).toContain("部員A");
    expect(linked).toContain("初合格を");
    expect(linked).toContain('aria-describedby="drill-room-info"');
    expect(linked).toContain('id="drill-room-info"');
    expect(linked).not.toContain("drill-personal-info");
    expect(linked).toContain("初合格の通知はオフです");
    expect(linked.split("初合格を")[0]).not.toContain("checked=");
    expect(linked).toContain('href="/r/lab?packId=A"');
    expect(linked).not.toMatch(/member-secret|target-a|x.com\/intent/);
  });

  it("revokes a choice when another tab turns off notifications or clears the browser history", () => {
    const data = setup();
    const notify = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    const revoke = vi.fn();
    const off = listenForOptOut(member.id, "target-a", revoke);
    saveProgress({ ...fresh(), notifyTarget: "target-a" }, member.id);
    const [key] = data.keys();
    notify(key);
    saveProgress(fresh(), member.id);
    notify("another-member");
    expect(revoke).not.toHaveBeenCalled();
    notify(key);
    expect(revoke).toHaveBeenCalledOnce();
    data.clear();
    notify(null);
    expect(revoke).toHaveBeenCalledTimes(2);
    off();
    notify(key);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("restores unsubmitted passes in course order and never sends them merely by opening the page", () => {
    const local = setup();
    const progress = fresh();
    progress.completed = ["intro"];
    progress.exams.test5 = ["guided"];
    progress.exams.test4 = ["solo"];
    const first = { examId: "test5", guided: true, correctKeys: 40, missKeys: 4, notifyTarget: "target-a" };
    const second = { examId: "test4", guided: false, correctKeys: 40, missKeys: 3 };
    const withExtras = { ...first, anonymousToken: "never-cache", nickname: "部員A" };
    keepRetry(member.id, second);
    keepRetry(member.id, withExtras);
    expect(local.size).toBe(0);
    expect(window.sessionStorage.getItem("dakenbu_training_retry:member-a:test5")).not.toMatch(/never-cache|部員A/);
    saveProgress(progress, member.id);
    const restored = unsavedPasses(member, readProgress(member));
    expect(Object.keys(restored)).toEqual(["test5", "test4"]);
    expect(restored.test5.retry).toEqual(first);
    expect(restored.test4.retry).toEqual(second);
    expect(unsavedPasses({ ...member, id: "member-b" }, progress).test5.retry).toBeUndefined();
    const room = { name: "研究室", slug: "lab", anonymousToken: "member-secret", member, returnTo: "/r/lab" };
    const html = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(html).toContain("もう一度保存する");
    expect(html).toContain("先に5級の合格を保存してください");
    expect(html).not.toContain("保存時に初合格を連携先に知らせます");
    expect(html).not.toContain("member-secret");
    forgetRetry(member.id, first.examId);
    const legacy = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(legacy).toContain("5級の力だめしを受け直す");
    expect(legacy).not.toContain("もう一度保存する");
  });

  it("requires a real, passing submission for the correct grade and guide mode", () => {
    setup();
    const progress = fresh();
    progress.exams.test5 = ["guided", "solo"];
    const pass = { examId: "test5", correctKeys: 40, missKeys: 1, guided: false };
    for (const bad of [{ guided: true }, { correctKeys: 41 }, { missKeys: 5 }, { missKeys: -1 }, { missKeys: 0.5 }]) {
      keepRetry(member.id, { ...pass, ...bad });
      expect(unsavedPasses(member, progress).test5.retry).toBeUndefined();
    }
    keepRetry(member.id, pass);
    const earned = (guided: boolean) => ({ ...member, training: {
      ...member.training, passes: [{ examId: "test5", guided }], bestGrade: 5,
    } });
    expect(unsavedPasses(earned(true), progress).test5.retry).toEqual(pass);
    expect(unsavedPasses(earned(false), progress)).toEqual({});
    expect(readProgress(earned(false)).exams.test5).toEqual(["solo"]);
    window.sessionStorage.setItem("dakenbu_training_retry:member-a:test5", "{");
    expect(unsavedPasses(member, progress).test5.retry).toBeUndefined();
    vi.stubGlobal("window", {});
    expect(() => keepRetry(member.id, pass)).not.toThrow();
    expect(unsavedPasses(member, progress).test5.retry).toBeUndefined();
    expect(() => forgetRetry(member.id, "test5")).not.toThrow();
  });

  it("waits for the previous grade, ignores the optional branch and only upgrades guided passes", () => {
    const known = new Map<string, boolean>();
    expect(missingPrerequisite("test5", known)).toBeUndefined();
    expect(missingPrerequisite("test4", known)).toBe("test5");
    known.set("test5", false);
    expect(missingPrerequisite("test4", known)).toBeUndefined();
    expect(missingPrerequisite("test1", known)).toBe("test2");
    known.set("test2", true);
    expect(missingPrerequisite("test1", known)).toBeUndefined();
    expect(missingPrerequisite("test2", known)).toBeUndefined();
    for (const guided of [true, false]) {
      expect(coversPass(undefined, guided)).toBe(false);
      expect(coversPass(true, guided)).toBe(guided);
      expect(coversPass(false, guided)).toBe(true);
    }
  });

  it("uses the selected physical key, Shift and legend on both layouts", () => {
    for (const layout of ["jis", "us"] as const) {
      for (const value of ["+", "=", "!", "?", "%"]) {
        const key = physicalKey(value, layout);
        if (key.shift) expect(shiftLegend(key.key, layout)).toBe(value);
        const html = renderToStaticMarkup(createElement(KeyboardDiagram, { layout, active: value, keys: "x+1=2" }));
        expect(html).toMatch(new RegExp('class="lit"[^>]*>' + key.key + "</kbd>"));
        expect(html.includes(' held"')).toBe(key.shift);
        expect(keyHint(value, layout).includes("Shift")).toBe(key.shift);
      }
    }
    expect(shiftLegend("2", "jis")).toBe('"');
    expect(shiftLegend("2", "us")).toBe("@");
  });

  it("opens a manual X draft with a public training URL, independent of room and official X settings", () => {
    vi.stubEnv("VITE_X_ACCOUNT", "");
    vi.stubEnv("APP_URL", "https://public.example");
    vi.stubGlobal("location", new URL("https://private.example/r/lab/training?packId=secret"));
    const share = (examId: string, guided: boolean) =>
      renderToStaticMarkup(createElement(TrainingShare, { examId, guided }));
    expect(share("intro", true)).toBe("");
    expect(share("middle", true)).toBe("");
    for (const guided of [true, false]) {
      const html = share("test5", guided);
      expect(html).toContain('rel="noopener noreferrer"');
      const intent = new URL(html.match(/href="([^"]+)"/)![1]);
      expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
      const text = intent.searchParams.get("text")!;
      expect(text).toContain("5級");
      expect(text).toContain(guided ? "ガイドあり" : "ガイドなし");
      expect(text).toContain("#打鍵部");
      expect(text).toContain("https://public.example/training");
      expect(text).not.toMatch(/private|secret|\/r\/|packId/);
    }
  });
});
