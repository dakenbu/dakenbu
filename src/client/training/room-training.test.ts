// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trainingVersion } from "virtual:training-course";
import type { RoomMemberInfo } from "../../shared/types";
import { physicalKey, shiftLegend } from "../../shared/training-keyboard";
import { api } from "../lib/api";
import * as cheerAudio from "./cheer-voices";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { createProgressWriter, fresh, listenForProgress, readProgress, saveLayout, saveProgress, syncHistory } from "./progress";
import { coversPass, forgetRetry, keepRetry, missingPrerequisite, unsavedPasses } from "./room-pass-retry";
import { TrainingShare } from "./TrainingShare";
import { begin } from "./lessons";
import { mergePassUpdate, passMessage, RoomNotice } from "./RoomTraining";
import TrainingPage from "./TrainingPage";

const member: RoomMemberInfo = {
  id: "member-a", nickname: "部員A", linkedUserId: null,
  training: { passes: [], bestGrade: null, notification: { provider: "slack", target: "target-a" } },
};

const legacyMarker = JSON.stringify({ generation: "000000000000", state: "legacy" });
const cleared = JSON.stringify({ generation: "000000000001", state: "cleared" });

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
    expect(fresh()).toMatchObject({ cheer: false, cheerStyle: "normal" });
    data.set("dakenbu_training_v1", JSON.stringify({ ...fresh(), cheer: undefined, cheerStyle: undefined, lastMisses: undefined }));
    expect(readProgress()).toEqual(fresh());
    saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle", lastMisses: { intro: 2, middle: -1 } }, member.id);
    expect(readProgress(member)).toMatchObject({ cheer: true, cheerStyle: "heckle", lastMisses: { intro: 2 } });
    expect(readProgress({ ...member, id: "member-b" }).cheerStyle).toBe("normal");
    expect(readProgress(member).lastMisses.middle).toBeUndefined();
    expect(readProgress()).toEqual(fresh());
    saveProgress(null, member.id);
    expect(readProgress(member)).toEqual(fresh());
  });

  it.each([undefined, "yes", true])("応援オンの保存済み設定でも不明なスタイル %s ならふつうに戻す", cheerStyle => {
    const data = setup();
    data.set("dakenbu_training_v1", JSON.stringify({ ...fresh(), cheer: true, cheerStyle }));
    expect(readProgress()).toMatchObject({ cheer: true, cheerStyle: "normal" });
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
    const html = renderToStaticMarkup(createElement(RoomNotice, { room, change() {}, changeDan() {} }));
    expect(html).toContain("同じタブから保存し直せます");
    expect(html).not.toContain("このルームに記録します");
    expect(html).not.toContain('type="checkbox"');
    const recovered = renderToStaticMarkup(createElement(RoomNotice, { room, change() {}, changeDan() {}, storageRestored: true }));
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
    vi.stubGlobal("document", undefined);
    const solo = renderToStaticMarkup(createElement(TrainingPage, {}));
    expect(solo).toContain('aria-label="練習設定"');
    const outsideDialog = solo.replace(/<dialog\b[\s\S]*?<\/dialog>/g, "");
    expect(outsideDialog).toContain('type="range"');
    expect(outsideDialog).toContain('aria-label="キーボード配列"');
    expect(outsideDialog).toContain('aria-valuetext="日本語 JIS"');
    expect(solo).toContain("Shift + 2");
    expect(solo).not.toContain("drill-room-info");
    expect(solo).toContain('aria-describedby="drill-personal-info"');
    expect(solo).toContain("チームには通知されません");
    expect(solo.indexOf("チームには通知されません")).toBeLessThan(solo.indexOf("仮入部を始める"));
    expect(outsideDialog.indexOf("英語 US")).toBeLessThan(outsideDialog.indexOf("仮入部を始める"));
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
    // The settings dialog has independent switches with aria-checked and data-checked.
    const notification = /<input\b[^>]*type="checkbox"[^>]*>\s*各級の初合格を/;
    const optIn = linked.match(notification)?.[0];
    expect(optIn).toBeDefined();
    expect(optIn).not.toMatch(/\schecked\b/);
    saveProgress({ ...fresh(), notifyTarget: "target-a" }, member.id);
    const optedIn = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(optedIn.match(notification)?.[0]).toMatch(/\schecked\b/);
    const danOptIn = /<input\b[^>]*type="checkbox"[^>]*>\s*各段の初合格を/;
    expect(optedIn.match(danOptIn)?.[0]).toBeDefined();
    expect(optedIn.match(danOptIn)?.[0]).not.toMatch(/\schecked\b/);
    saveProgress({ ...fresh(), danNotifyTarget: "target-a" }, member.id);
    const danOnly = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(danOnly.match(danOptIn)?.[0]).toMatch(/\schecked\b/);
    expect(danOnly.match(notification)?.[0]).not.toMatch(/\schecked\b/);
    const detached = { ...member, training: { ...member.training, notification: null } };
    expect(readProgress(detached).danNotifyTarget).toBeUndefined();
    expect(syncHistory(readProgress(member), fresh()).danNotifyTarget).toBeUndefined();
    expect(linked).toContain('href="/r/lab?packId=A"');
    expect(linked).not.toMatch(/member-secret|target-a|x.com\/intent/);
  });

  it("keeps the latest grades, exercises and misses when a stale tab starts or finishes a different lesson", async () => {
    setup();
    const tab = createProgressWriter();
    const top = fresh();
    top.completed = ["intro", "middle"];
    top.exams.test1 = ["solo"];
    top.lastMisses.middle = 3;
    top.guide = false;
    top.cheer = true;
    saveProgress(top);
    await tab.update(undefined, { resume: "intro" });
    expect(readProgress()).toEqual({ ...top, resume: "intro" });
    await tab.update(undefined, { lesson: "ring", pass: null, misses: 1 });
    expect(readProgress()).toMatchObject({
      guide: false, cheer: true, completed: ["intro", "middle", "ring"],
      exams: { test1: ["solo"] }, lastMisses: { middle: 3, ring: 1 },
    });
  });

  it("reads inside the lock and preserves both passes and other members' progress", async () => {
    setup();
    const request = vi.fn(async (_key, write) => {
      const newest = fresh();
      newest.completed = ["intro"];
      newest.exams.test5 = ["guided"];
      saveProgress(newest, member.id);
      return write();
    });
    Object.assign(window, { navigator: { locks: { request } } });
    expect(await createProgressWriter().update(member, { lesson: "test5", pass: "solo", misses: 0 })).toBe(true);
    expect(request).toHaveBeenCalledWith("dakenbu_training_v1:member-a", expect.any(Function));
    expect(readProgress(member).exams.test5).toEqual(["guided", "solo"]);
    expect(readProgress()).toEqual(fresh());
    expect(readProgress({ ...member, id: "other" })).toEqual(fresh());
  });

  it("refreshes history without changing the current guide or opting in from another tab", () => {
    setup();
    const current = fresh();
    const other = { ...fresh(), completed: ["intro"], guide: false, notifyTarget: "target-a", danNotifyTarget: "target-a" };
    other.exams.test5 = ["solo"];
    const synced = syncHistory(current, other);
    expect(synced.exams.test5).toEqual(["solo"]);
    expect(synced.completed).toEqual(["intro"]);
    expect(synced.guide).toBe(true);
    expect(synced.notifyTarget).toBeUndefined();
    expect(synced.danNotifyTarget).toBeUndefined();
    expect(syncHistory(other, current).notifyTarget).toBeUndefined();
    expect(syncHistory(other, current).danNotifyTarget).toBeUndefined();
    expect(syncHistory(other, { ...other, notifyTarget: undefined }).danNotifyTarget).toBe("target-a");
  });

  it("keeps both marks if the other tab fails a later attempt and leaves unrelated settings alone", async () => {
    setup();
    const a = createProgressWriter();
    const b = createProgressWriter();
    await a.update(member, { lesson: "intro", pass: null, misses: 0 });
    await a.update(member, { lesson: "test5", pass: "solo", misses: 1 });
    await b.update(member, { lesson: "test5", pass: "guided", misses: 0 });
    await a.update(member, { notifyTarget: "target-a" });
    await b.update(member, { lesson: "test5", pass: null, misses: 10 });
    expect(readProgress(member)).toMatchObject({
      completed: ["intro"], exams: { test5: ["solo", "guided"] },
      lastMisses: { intro: 0, test5: 10 }, notifyTarget: "target-a",
    });
  });

  it("listens only to its own local record, including removal and clear", () => {
    const data = setup();
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync);
    const key = "dakenbu_training_v2:member-a";
    const notify = (key: string | null, newValue: string | null, storageArea = window.localStorage) =>
      window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue, storageArea }));
    notify("dakenbu_training_v1", "{}");
    notify("another-member", "{}");
    notify(null, null, window.sessionStorage);
    expect(sync).not.toHaveBeenCalled();
    expect(saveProgress(fresh(), member.id)).toBe(true);
    notify(key, data.get(key)!);
    data.delete("dakenbu_training_v1:" + member.id);
    data.set(key, cleared);
    notify(key, cleared);
    data.delete(key);
    notify(key, null);
    notify(null, null);
    off();
    notify(key, "{}");
    expect(sync.mock.calls).toEqual([[false], [true], [true], [true]]);
  });

  it("ignores a delayed v2 tombstone if deletion rolled back or newer work was saved", () => {
    setup();
    const sync = vi.fn();
    saveProgress({ ...fresh(), completed: ["intro"] });
    const off = listenForProgress(undefined, sync);
    for (const newValue of [legacyMarker, cleared, null]) {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: "dakenbu_training_v2", newValue }));
    }
    off();
    expect(sync).not.toHaveBeenCalledWith(true);
  });

  it("reports a pair of committed clear events only once, and a later standalone v1 removal again", () => {
    const data = setup();
    const key = "dakenbu_training_v2";
    const oldKey = "dakenbu_training_v1";
    const sync = vi.fn();
    const off = listenForProgress(undefined, sync);
    const notify = (key: string, oldValue: string | null, newValue: string | null) =>
      window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue }));
    const record = JSON.stringify(fresh());
    data.set(key, cleared);
    notify(key, record, cleared);
    notify(oldKey, record, null);
    expect(sync.mock.calls).toEqual([[true]]);
    data.set(oldKey, record);
    notify(oldKey, null, record);
    data.delete(oldKey);
    notify(oldKey, record, null);
    expect(sync.mock.calls).toEqual([[true], [true]]);
    off();
  });

  it.each([undefined, member])("distinguishes explicit clears of empty storage without importing old records again (%s)", async who => {
    const data = setup();
    const suffix = who ? ":" + who.id : "";
    const key = "dakenbu_training_v2" + suffix;
    const oldKey = "dakenbu_training_v1" + suffix;
    const sync = vi.fn();
    const listener = createProgressWriter();
    const peer = createProgressWriter();
    const off = listenForProgress(who?.id, sync, listener.history);
    const notify = (key: string, oldValue: string | null, newValue: string | null) =>
      window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue }));
    for (let i = 1; i <= 4; i++) {
      const before = data.get(key) ?? null;
      expect(await peer.update(who, null)).toBe(true);
      const marker = data.get(key)!;
      expect(marker).not.toBe(before);
      expect(data.has(oldKey)).toBe(false);
      notify(key, before, marker);
      expect(sync.mock.calls).toEqual(Array.from({ length: i }, () => [true]));
    }
    const stale = JSON.stringify({ ...fresh(), completed: ["intro"], exams: { test1: ["solo"] } });
    data.set(oldKey, stale);
    notify(oldKey, null, stale);
    expect(readProgress(who)).toEqual(fresh());
    data.delete(oldKey);
    notify(oldKey, stale, null);
    expect(sync).toHaveBeenCalledTimes(5);
    expect(await listener.update(who, { lesson: "intro", pass: null, misses: 0 })).toBe(true);
    expect(readProgress(who).completed).toEqual(["intro"]);
    expect(readProgress(who).exams.test1).toBeNull();
    off();
  });

  it("reports an explicit clear after a legacy-only deletion even when no new history could be stored", async () => {
    const data = setup();
    const key = "dakenbu_training_v2:" + member.id;
    const oldKey = "dakenbu_training_v1:" + member.id;
    const record = JSON.stringify({ ...fresh(), completed: ["intro"] });
    data.set(oldKey, record);
    const tab = createProgressWriter();
    const sync = vi.fn((cleared: boolean) => { if (cleared) tab.discard(); });
    const off = listenForProgress(member.id, sync, tab.history);
    data.delete(oldKey);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: oldKey, oldValue: record, newValue: null }));
    expect(data.get(key)).toBe(cleared);
    expect(sync.mock.calls).toEqual([[true]]);

    const quota = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(await tab.update(member, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
    quota.mockRestore();
    expect(tab.read(member).completed).toEqual(["intro"]);
    expect(await createProgressWriter().update(member, null)).toBe(true);
    const newValue = data.get(key);
    expect(newValue).toBe(JSON.stringify({ generation: "000000000002", state: "cleared" }));
    window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue: cleared, newValue }));
    expect(sync.mock.calls).toEqual([[true], [true]]);
    expect(tab.read(member).completed).toEqual([]);
    off();
  });

  it.each([undefined, member])("keeps peer sessions active when a pre-migration clear fails (%s)", async who => {
    const data = setup();
    const suffix = who ? ":" + who.id : "";
    const oldKey = "dakenbu_training_v1" + suffix;
    const key = "dakenbu_training_v2" + suffix;
    data.set(oldKey, JSON.stringify({ guide: true, completed: ["intro"], resume: "middle", exams: {} }));
    const sync = vi.fn();
    const off = listenForProgress(who?.id, sync);
    vi.spyOn(window.localStorage, "removeItem").mockImplementation(k => {
      if (k === oldKey) throw new Error("blocked");
      data.delete(k);
    });
    expect(await createProgressWriter().update(who, null)).toBe(false);
    expect(data.get(key)).toBe(legacyMarker);
    window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue: null, newValue: legacyMarker }));
    off();
    expect(sync).not.toHaveBeenCalledWith(true);
    expect(readProgress(who).completed).toEqual(["intro"]);
  });

  it.each(["englishWords", "semicolon"])("a v1 tab cannot erase grades or dan while resuming %s", async resume => {
    const data = setup();
    const key = "dakenbu_training_v1";
    const before = { guide: true, layout: "jis", resume: "semicolon", completed: ["intro"],
      exams: { test1: ["guided"] }, lastMisses: { intro: 2 }, cheer: true };
    data.set(key, JSON.stringify(before));
    expect(readProgress().resume).toBe("shortPhrases");
    const writer = createProgressWriter();
    await writer.update(undefined, { lesson: "dan1", pass: "solo", misses: 1 });
    await writer.update(undefined, { resume });
    // The old writer starts from scratch for unknown IDs. It must still
    // see its own known resume and grades, even when v2 resumes in a dan.
    const old = JSON.parse(data.get(key)!);
    expect(old).toEqual(before);
    data.set(key, JSON.stringify({ ...old, layout: "us" }));
    saveLayout("us");
    const after = readProgress();
    expect(after).toMatchObject({ resume, completed: ["intro"], layout: "us", cheer: true,
      lastMisses: { intro: 2, dan1: 1 }, exams: { test1: ["guided"], dan1: ["solo"] } });
    await writer.update(undefined, null);
    expect(data.has(key)).toBe(false);
    data.set(key, JSON.stringify(before));
    expect(readProgress()).toEqual({ ...fresh(), layout: "us" });
    await writer.update(undefined, { guide: false });
    expect(readProgress().exams.test1).toBeNull();
  });

  it("ignores ordinary legacy writes and stale removal events after migrating personal practice", async () => {
    const data = setup();
    const writer = createProgressWriter();
    const sync = vi.fn();
    const off = listenForProgress(undefined, sync, writer.history);
    const legacy = (newValue: string | null) =>
      window.dispatchEvent(Object.assign(new Event("storage"), { key: "dakenbu_training_v1", newValue }));
    data.set("dakenbu_training_v1", "{}");
    legacy("{}");
    data.delete("dakenbu_training_v1");
    legacy(null);
    expect(sync.mock.calls).toEqual([[false], [true]]);
    sync.mockClear();
    await writer.update(undefined, { guide: true });
    legacy("{}");
    legacy(null);
    await writer.update(undefined, null);
    legacy("{}");
    legacy(null);
    off();
    expect(sync).not.toHaveBeenCalled();
  });

  it.each([true, false])("honours a v1 clear for a room and personal practice (open v2 tab: %s)", async open => {
    const data = setup();
    for (const who of [undefined, member]) {
      const suffix = who ? ":" + who.id : "";
      const key = "dakenbu_training_v1" + suffix;
      const current = "dakenbu_training_v2" + suffix;
      const writer = createProgressWriter();
      // A new learner needs a record that the old UI can actually remove.
      await writer.update(who, { lesson: "intro", pass: null, misses: 0 });
      const progress = writer.read(who);
      progress.exams.test1 = ["guided"];
      expect(saveProgress(progress, who?.id)).toBe(true);
      await writer.update(who, { lesson: "dan1", pass: "solo", misses: 0 });
      if (who) {
        await writer.update(who, { notifyTarget: "target-a" });
        await writer.update(who, { danNotifyTarget: "target-a" });
      }
      expect(data.has(key)).toBe(true);
      expect(readProgress(who)).toMatchObject({
        completed: ["intro"], exams: { test1: ["guided"], dan1: ["solo"] },
      });
      const sync = vi.fn();
      const off = open ? listenForProgress(who?.id, sync) : undefined;
      data.delete(key);
      if (open) {
        window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: null }));
        expect(sync).toHaveBeenCalledWith(true);
      }
      expect(readProgress(who)).toEqual(fresh());
      (off ?? listenForProgress(who?.id, sync))();
      expect(data.get(current)).toBe(cleared);
      data.set(key, JSON.stringify({ ...fresh(), completed: ["intro"], notifyTarget: "target-a" }));
      expect(readProgress(who)).toEqual(fresh());
    }
  });

  it.each(["v1", "v2"])("discards a queued write when a %s clear arrives before the lock", async version => {
    setup();
    const tab = createProgressWriter();
    const oldKey = "dakenbu_training_v1:" + member.id;
    const key = "dakenbu_training_v2:" + member.id;
    if (version === "v1") window.localStorage.setItem(oldKey, JSON.stringify(fresh()));
    else expect(saveProgress(fresh(), member.id)).toBe(true);
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync, tab.history);
    const queue: (() => void)[] = [];
    Object.assign(window, { navigator: { locks: { request: (_: string, write: () => boolean) =>
      new Promise<boolean>(resolve => { queue.push(() => resolve(write())); }) } } });
    const queued = tab.update(member, { lesson: "intro", pass: null, misses: 1 });
    if (version === "v1") {
      window.localStorage.removeItem(oldKey);
      window.dispatchEvent(Object.assign(new Event("storage"), { key: oldKey, newValue: null }));
    } else {
      expect(saveProgress(null, member.id)).toBe(true);
      window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: cleared }));
    }
    expect(sync.mock.calls).toEqual([[true]]);
    for (const release of queue) release();
    expect(await queued).toBe(true);
    expect(tab.read(member)).toEqual(fresh());
    expect(window.localStorage.getItem(key)).toBe(cleared);
    off();
  });

  it("does not clear a newer record while waiting to confirm a v1 deletion", () => {
    const data = setup();
    const saved = { ...fresh(), completed: ["intro"] };
    saveProgress(saved);
    data.delete("dakenbu_training_v1");
    let continueLock!: () => boolean;
    Object.assign(window, { navigator: { locks: { request: (_: string, write: () => boolean) => {
      continueLock = write;
    } } } });
    const off = listenForProgress(undefined, vi.fn());
    const newer = { ...fresh(), cheer: true };
    saveProgress(newer);
    continueLock();
    off();
    expect(readProgress()).toEqual(newer);
  });

  it.each([false, true])("recognises a v1 clear followed by a setting change while v2 was closed (room: %s)", async inRoom => {
    const data = setup();
    const who = inRoom ? { ...member, training: { ...member.training,
      bestGrade: 1, passes: [{ examId: "test1", guided: true }] } } : undefined;
    const key = "dakenbu_training_v1" + (who ? ":" + who.id : "");
    const before = { guide: true, layout: "jis", completed: ["intro"], resume: "semicolon", exams: { test1: ["guided"] } };
    data.set(key, JSON.stringify(before));
    const writer = createProgressWriter();
    await writer.update(who, { lesson: "dan1", pass: "solo", misses: 0 });
    // Ordinary v1 practice is additive, and must not erase the v2 pass.
    data.set(key, JSON.stringify({ ...before, completed: ["intro", "middle"], guide: false }));
    expect(readProgress(who).exams.dan1).toEqual(["solo"]);
    if (who) await writer.update(who, { danNotifyTarget: "target-a" });
    if (who) expect(readProgress(who).danNotifyTarget).toBe("target-a");
    // No event reaches a closed tab. The old client writes a fresh record
    // with just the room's server-backed grade when the user picks US.
    data.delete(key);
    data.set(key, JSON.stringify({ ...before, completed: [], layout: "us",
      resume: who ? "semicolon" : null, exams: who ? before.exams : {} }));
    saveLayout("us");
    expect(readProgress(who)).toMatchObject({ layout: "us", completed: [],
      exams: { test1: who ? ["guided"] : null, dan1: null } });
    expect(readProgress(who).danNotifyTarget).toBeUndefined();
    listenForProgress(who?.id, vi.fn())();
    data.set(key, JSON.stringify(before));
    expect(readProgress(who).exams.dan1).toBeNull();
    expect(readProgress(who).danNotifyTarget).toBeUndefined();
  });

  it("migrates an old room separately, honours v1 revocation, and never upgrades grade opt-in to dan", async () => {
    const data = setup();
    const key = "dakenbu_training_v1:" + member.id;
    const before = { guide: false, resume: "formulas", completed: ["intro", "formulas"],
      exams: { test1: ["solo"] }, notifyTarget: "target-a" };
    data.set(key, JSON.stringify(before));
    const writer = createProgressWriter();
    expect(writer.read(member)).toMatchObject({ resume: "shortPhrases", notifyTarget: "target-a", guide: false });
    expect(writer.read(member).danNotifyTarget).toBeUndefined();
    await writer.update(member, { lesson: "dan1", pass: "solo", misses: 0 });
    await writer.update(member, { danNotifyTarget: "target-a" });
    const oldValue = data.get(key)!;
    expect(JSON.parse(oldValue)).toEqual({ ...before, v2Linked: true });
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync);
    const revoked = JSON.stringify({ ...before, notifyTarget: undefined });
    data.set(key, revoked);
    window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue: revoked }));
    await vi.waitFor(() => expect(sync).toHaveBeenCalledWith(false));
    off();
    expect(readProgress(member).notifyTarget).toBeUndefined();
    expect(readProgress(member)).toMatchObject({ danNotifyTarget: "target-a", exams: { dan1: ["solo"] } });
    await writer.update(member, { notifyTarget: "target-a" });
    expect(JSON.parse(data.get(key)!)).toEqual({ ...before, v2Linked: true });
    await writer.update(member, { notifyTarget: undefined });
    expect(JSON.parse(data.get(key)!)).not.toHaveProperty("notifyTarget");
    data.set(key, JSON.stringify(before));
    expect(readProgress(member).notifyTarget).toBeUndefined();
    await writer.update(member, null);
    data.set(key, JSON.stringify(before));
    expect(readProgress(member)).toEqual(fresh());
    expect(readProgress()).toEqual(fresh());
  });

  it.each(["new", "server", "replayed"])("requires fresh dan consent after an ambiguous v1 rewrite (%s)", async state => {
    const data = setup();
    const key = "dakenbu_training_v1:" + member.id;
    const restored = state !== "new";
    const old = { guide: true, layout: "jis", completed: state === "replayed" ? ["intro"] : [], resume: restored ? "semicolon" : null,
      exams: { test1: restored ? ["guided"] : null } };
    if (restored) data.set(key, JSON.stringify(old));
    const tab = createProgressWriter();
    await tab.update(member, { danNotifyTarget: "target-a" });
    expect(tab.read(member).danNotifyTarget).toBe("target-a");
    expect(JSON.parse(data.get(key)!)).not.toHaveProperty("danNotifyTarget");
    // Even the same exercise can be completed again after a deletion.
    data.delete(key);
    data.set(key, JSON.stringify(old));
    expect(tab.read(member).danNotifyTarget).toBeUndefined();
    await tab.update(member, { guide: false });
    expect(tab.read(member).danNotifyTarget).toBeUndefined();
    await tab.update(member, { danNotifyTarget: "target-a" });
    expect(tab.read(member).danNotifyTarget).toBe("target-a");
  });

  it("does not enable dan notifications if the v1 companion cannot be updated", async () => {
    const data = setup();
    const key = "dakenbu_training_v1:" + member.id;
    data.set(key, JSON.stringify(fresh()));
    vi.spyOn(window.localStorage, "setItem").mockImplementation((k, v) => {
      if (k === key) throw new Error("blocked");
      data.set(k, v);
    });
    const tab = createProgressWriter();
    expect(await tab.update(member, { danNotifyTarget: "target-a" })).toBe(false);
    expect(tab.read(member).danNotifyTarget).toBeUndefined();
  });

  it("does not renew consent from a delayed edit after a v1 delete and an identical rewrite", async () => {
    const data = setup();
    const key = "dakenbu_training_v1:" + member.id;
    const tab = createProgressWriter();
    await tab.update(member, { danNotifyTarget: "target-a" });
    const off = listenForProgress(member.id, vi.fn());
    const queue: Array<() => boolean> = [];
    Object.assign(window, { navigator: { locks: { request: (_: string, write: () => boolean) => queue.push(write) } } });
    function oldWrite(value: string | null) {
      const oldValue = data.get(key) ?? null;
      if (value === null) data.delete(key);
      else data.set(key, value);
      window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue: value }));
    }
    const settings = JSON.stringify({ guide: false, layout: "us", completed: [], resume: null, exams: {} });
    oldWrite(settings);
    oldWrite(null);
    oldWrite(settings);
    expect(queue.length).toBeGreaterThan(0);
    for (const write of queue) write();
    off();
    expect(tab.read(member).danNotifyTarget).toBeUndefined();
  });

  it("does not restore a revoked notification or deleted history from a stale tab", async () => {
    setup();
    const tab = createProgressWriter();
    const other = createProgressWriter();
    const old = { ...fresh(), completed: ["intro", "middle"], notifyTarget: "target-a" };
    old.exams.test5 = ["guided"];
    saveProgress(old, member.id);
    await other.update(member, { notifyTarget: undefined });
    await tab.update(member, { resume: "intro" });
    expect(readProgress(member).notifyTarget).toBeUndefined();
    expect(readProgress(member).exams.test5).toEqual(["guided"]);
    await other.update(member, null);
    await tab.update(member, { cheer: true });
    expect(readProgress(member)).toEqual({ ...fresh(), cheer: true });
  });

  it("never overwrites an unreadable record with defaults", async () => {
    setup();
    const write = vi.spyOn(window.localStorage, "setItem");
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(await createProgressWriter().update(undefined, { guide: false })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["v1", "v2"])("never grants grade consent after a partial %s storage failure", async version => {
    const data = setup();
    const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation((key, value) => {
      if (key === "dakenbu_training_" + version + ":" + member.id) throw new Error("quota");
      data.set(key, value);
    });
    const writer = createProgressWriter();
    expect(await writer.update(member, { notifyTarget: "target-a" })).toBe(false);
    blocked.mockRestore();
    expect(readProgress(member).notifyTarget).toBeUndefined();
    expect(JSON.parse(data.get("dakenbu_training_v1:" + member.id) ?? "{}")).not.toHaveProperty("notifyTarget");
    await writer.update(member, { cheer: true });
    expect(readProgress(member).notifyTarget).toBeUndefined();
  });

  it.each([false, true])("keeps records and consent on a failed clear (migrated: %s)", async migrated => {
    const data = setup();
    const old = { ...fresh(), notifyTarget: "target-a", exams: { test1: ["guided"] }, resume: "semicolon" };
    data.set("dakenbu_training_v1:" + member.id, JSON.stringify(old));
    const writer = createProgressWriter();
    if (migrated) await writer.update(member, { lesson: "dan1", pass: "solo", misses: 0 });
    const before = new Map(data);
    const saved = readProgress(member);
    const set = vi.spyOn(window.localStorage, "setItem").mockImplementation((key, value) => {
      if (key === "dakenbu_training_v2:" + member.id) throw new Error("quota");
      data.set(key, value);
    });
    expect(await writer.update(member, null)).toBe(false);
    set.mockRestore();
    expect(data).toEqual(before);
    expect(readProgress(member)).toEqual(saved);
    const remove = vi.spyOn(window.localStorage, "removeItem").mockImplementation(key => {
      if (key === "dakenbu_training_v1:" + member.id) throw new Error("blocked");
      data.delete(key);
    });
    expect(await writer.update(member, null)).toBe(false);
    remove.mockRestore();
    if (!migrated) before.set("dakenbu_training_v2:" + member.id, legacyMarker);
    expect(data).toEqual(before);
    expect(readProgress(member)).toEqual(saved);
    expect(await writer.update(member, null)).toBe(true);
    expect(readProgress(member)).toEqual(fresh());
  });

  it.each([false, true])("uses the committed generation when a retry is saved during removal (fails: %s)", failed => {
    const data = setup();
    const p = fresh();
    p.exams.test5 = ["solo"];
    const retry = { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 };
    expect(saveProgress(null, member.id)).toBe(true);
    expect(saveProgress(p, member.id)).toBe(true);
    const remove = vi.spyOn(window.localStorage, "removeItem").mockImplementationOnce(k => {
      // An adjacent tab receives a result before this removal commits.
      keepRetry(member.id, retry);
      if (failed) throw new Error("blocked");
      data.delete(k);
    });
    expect(saveProgress(null, member.id)).toBe(!failed);
    expect(remove).toHaveBeenCalledOnce();
    remove.mockRestore();
    if (!failed) expect(saveProgress(p, member.id)).toBe(true);
    expect(unsavedPasses(member, readProgress(member)).test5.retry).toEqual(failed ? retry : undefined);
  });

  it.each(["storage full", "storage cleared"])("consumes a deletion once when %s", situation => {
    const data = setup();
    expect(saveProgress(fresh(), member.id)).toBe(true);
    const tab = createProgressWriter();
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync, tab.history);
    const oldKey = "dakenbu_training_v1:" + member.id;
    if (situation === "storage full") {
      data.delete(oldKey);
      vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    } else data.clear();
    window.dispatchEvent(Object.assign(new Event("storage"), {
      key: situation === "storage full" ? oldKey : null, newValue: null,
    }));
    expect(sync.mock.calls).toEqual([[true]]);
    expect(tab.checkForClear()).toBe(false);
    expect(sync.mock.calls).toEqual([[true]]);
    off();
  });

  it("invalidates the old attempt even if the marker cannot be saved after v1 removal", async () => {
    const data = setup();
    const tab = createProgressWriter();
    const key = "dakenbu_training_v2:" + member.id;
    const p = fresh();
    p.exams.test5 = ["solo"];
    expect(saveProgress(p, member.id)).toBe(true);
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync, tab.history);
    const set = vi.spyOn(window.localStorage, "setItem").mockImplementation((k, value) => {
      if (k === key && JSON.parse(value).state === "cleared") throw new Error("storage unavailable");
      data.set(k, value);
    });
    expect(await tab.update(member, null)).toBe(false);
    expect(sync.mock.calls).toEqual([[true]]);
    expect(tab.read(member)).toEqual(fresh());
    set.mockRestore();
    expect(tab.checkForClear()).toBe(false);
    expect(data.get(key)).toBe(cleared);
    expect(await tab.update(member, { resume: "intro" })).toBe(true);
    expect(tab.read(member).exams.test5).toBeNull();
    expect(sync.mock.calls).toEqual([[true]]);
    off();
  });

  it.each([false, true])("keeps progress and retries if both v1 removal and rollback fail (migrated: %s)", async migrated => {
    const data = setup();
    const oldKey = "dakenbu_training_v1:" + member.id;
    const key = "dakenbu_training_v2:" + member.id;
    const p = fresh();
    p.completed = ["intro"];
    p.exams.test5 = ["solo"];
    data.set(oldKey, JSON.stringify(p));
    if (migrated) {
      p.completed.push("middle");
      p.danNotifyTarget = "target-a";
      expect(saveProgress(p, member.id)).toBe(true);
    }
    const retry = { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 };
    keepRetry(member.id, retry);
    const tab = createProgressWriter();
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync, tab.history);
    const before = data.get(key);
    let failed = false;
    const set = vi.spyOn(window.localStorage, "setItem").mockImplementation((k, v) => {
      if (failed) throw new Error("blocked");
      data.set(k, v);
    });
    const remove = vi.spyOn(window.localStorage, "removeItem").mockImplementation(() => {
      failed = true;
      throw new Error("blocked");
    });
    expect(saveProgress(null, member.id)).toBe(false);
    expect(failed).toBe(true);
    set.mockRestore();
    remove.mockRestore();
    window.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue: before, newValue: data.get(key) }));
    for (const resume of ["intro", "middle"]) {
      expect(tab.read(member).completed).toEqual(p.completed);
      expect(tab.read(member).danNotifyTarget).toBe(p.danNotifyTarget);
      expect(unsavedPasses(member, tab.read(member)).test5.retry).toEqual(retry);
      expect(await tab.update(member, { resume })).toBe(true);
      expect(tab.checkForClear()).toBe(false);
      expect(tab.read(member).resume).toBe(resume);
    }
    expect(sync).not.toHaveBeenCalledWith(true);
    off();
  });

  it("recovers failed results alongside another tab's work without retrying an opt-in", async () => {
    setup();
    const tab = createProgressWriter();
    const other = createProgressWriter();
    const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(await tab.update(member, { lesson: "intro", pass: null, misses: 1 })).toBe(false);
    expect(await tab.update(member, { lesson: "test5", pass: "guided", misses: 2 })).toBe(false);
    expect(await tab.update(member, { notifyTarget: "target-a" })).toBe(false);
    blocked.mockRestore();
    await other.update(member, { lesson: "intro", pass: null, misses: 0 });
    await other.update(member, { lesson: "middle", pass: null, misses: 1 });
    expect(tab.read(member).exams.test5).toEqual(["guided"]);
    expect(await tab.update(member, { resume: "reach" })).toBe(true);
    expect(readProgress(member)).toMatchObject({
      completed: ["intro", "middle"], exams: { test5: ["guided"] }, resume: "reach",
    });
    expect(readProgress(member).notifyTarget).toBeUndefined();
    await other.update(member, null);
    expect(tab.read(member)).toEqual(fresh());
  });

  it("discards even unsaved results when the other tab clears the history", async () => {
    setup();
    const tab = createProgressWriter();
    vi.spyOn(window.localStorage, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
    expect(tab.read().completed).toEqual(["intro"]);
    tab.discard();
    await tab.update(undefined, { guide: false });
    expect(readProgress()).toEqual({ ...fresh(), guide: false });
  });

  function unsubmittedPasses() {
    const room = { name: "研究室", slug: "lab", anonymousToken: "member-secret", member, returnTo: "/r/lab" };
    const progress = fresh();
    progress.completed = ["intro"];
    progress.exams.test5 = ["guided"];
    progress.exams.test4 = ["solo"];
    const first = { examId: "test5", guided: true, correctKeys: 40, missKeys: 4, notifyTarget: "target-a" };
    const second = { examId: "test4", guided: false, correctKeys: 40, missKeys: 3 };
    return { room, progress, first, second };
  }


  it("進捗の照合が例外なら、履歴の番号がない旧形式の打数も未確認とする", () => {
    setup();
    const { progress, first } = unsubmittedPasses();
    const key = "dakenbu_training_retry:" + member.id + ":test5";
    window.localStorage.setItem("dakenbu_training_v1:" + member.id, JSON.stringify(progress));
    window.sessionStorage.setItem(key, JSON.stringify(first));
    const blocked = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw Error("blocked"); });
    const pending = unsavedPasses(member, progress);
    expect(pending.test5.retry).toBeUndefined();
    expect(pending.test5.unreadable).toBe(true);
    blocked.mockRestore();
    expect(unsavedPasses(member, progress).test5.retry).toEqual(first);
  });

  it("打数だけ読めないときはガイドありで置き換えず、確認済みの進捗を読み直さない", () => {
    setup();
    const { progress, first } = unsubmittedPasses();
    const solo = { ...first, guided: false };
    progress.exams.test5 = ["solo"];
    expect(saveProgress(progress, member.id)).toBe(true);
    keepRetry(member.id, solo);
    const tab = createProgressWriter();
    const stored = tab.inspect(member)!;
    const read = vi.spyOn(window.localStorage, "getItem");
    const blocked = vi.spyOn(window.sessionStorage, "getItem").mockImplementation(() => { throw Error("blocked"); });
    expect(unsavedPasses(member, stored, tab.history).test5.unreadable).toBe(true);
    keepRetry(member.id, first, tab.history);
    blocked.mockRestore();
    expect(unsavedPasses(member, stored, tab.history).test5.retry).toEqual(solo);
    expect(read).not.toHaveBeenCalled();
  });

  it("restores unsubmitted passes in course order and offers a retake when the score is missing", () => {
    const local = setup();
    vi.stubGlobal("document", undefined);
    const { room, progress, first, second } = unsubmittedPasses();
    const withExtras = { ...first, anonymousToken: "never-cache", nickname: "部員A" };
    keepRetry(member.id, second);
    keepRetry(member.id, withExtras);
    expect(local.size).toBe(0);
    expect(window.sessionStorage.getItem("dakenbu_training_retry:member-a:test5")).not.toMatch(/never-cache|部員A/);
    expect(saveProgress(progress, member.id)).toBe(true);
    const restored = unsavedPasses(member, readProgress(member));
    expect(Object.keys(restored)).toEqual(["test5", "test4"]);
    expect(restored.test5.retry).toEqual(first);
    expect(restored.test4.retry).toEqual(second);
    expect(unsavedPasses({ ...member, id: "member-b" }, progress).test5.retry).toBeUndefined();
    const html = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(html).toContain("もう一度保存する");
    expect(html).toContain("先に5級の合格を保存してください");
    expect(html).not.toContain("初合格を記録するときに連携先への通知を依頼します");
    expect(html).not.toContain("member-secret");
    forgetRetry(member.id, first.examId);
    const legacy = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(legacy).toContain("5級の力だめしを受け直す");
    expect(legacy).not.toContain("もう一度保存する");
  });

  it.for([
    { clickSave: false, history: "none" },
    { clickSave: true, history: "none" },
    { clickSave: false, history: "before" },
    { clickSave: true, history: "before" },
    { clickSave: true, history: "after" },
    { clickSave: false, history: "direct unmount" },
    { clickSave: true, history: "direct unmount" },
    { clickSave: true, history: "pagehide while saving" },
    { clickSave: true, history: "restore while saving" },
    { clickSave: true, history: "success on restore while saving" },
    { clickSave: true, history: "switch tabs while saving" },
    { clickSave: true, history: "unmount while saving" },
  ] as const)("sends a restored pass only when the member clicks save (click: $clickSave, restore: $history)", async ({ clickSave, history }, { onTestFinished }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let hidden = false;
    vi.spyOn(Document.prototype, "hidden", "get").mockImplementation(() => hidden);
    vi.spyOn(Document.prototype, "visibilityState", "get").mockImplementation(() => hidden ? "hidden" : "visible");
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    const passUrl = "/api/r/lab/training/passes";
    const successOnRestore = history === "success on restore while saving";
    const switchTabs = history === "switch tabs while saving";
    const delayed = history.endsWith("while saving");
    let waitingForResponse = false;
    let release!: () => void;
    let hold: Promise<void> | undefined;
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/training/version" && (init?.method ?? "GET") === "GET") {
        return Response.json({ version: trainingVersion });
      }
      requests.push({ url, init });
      if (url === passUrl && init?.method === "POST") {
        if (hold) {
          waitingForResponse = true;
          await hold;
          waitingForResponse = false;
        }
        return Response.json({ status: "saved" });
      }
      return new Response(null, { status: 404 });
    });
    const save = vi.spyOn(api, "saveTrainingPass");
    const { room, progress, first, second } = unsubmittedPasses();
    const flushPendingTimers = () => act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    onTestFinished(() => {
      host.remove();
      localStorage.clear();
      sessionStorage.clear();
    });
    const readFirst = () => sessionStorage.getItem("dakenbu_training_retry:member-a:test5");
    const readSecond = () => sessionStorage.getItem("dakenbu_training_retry:member-a:test4");
    let storedFirst: string | null;
    let storedSecond: string | null;
    const expectRecords = (firstSaved: boolean) => {
      expect(readFirst()).toBe(firstSaved ? null : storedFirst);
      expect(readSecond()).toBe(storedSecond);
      const current = readProgress(member);
      expect(current.exams.test5).toStrictEqual(["guided"]);
      expect(current.exams.test4).toStrictEqual(["solo"]);
      const pending = unsavedPasses(member, current);
      expect(pending.test4).toBeTruthy();
      expect(pending.test4.retry).toStrictEqual({ ...second, notifyTarget: undefined });
      if (!firstSaved) {
        expect(Object.keys(pending)).toEqual(["test5", "test4"]);
        expect(pending.test5).toBeTruthy();
        expect(pending.test5.retry).toStrictEqual(first);
      }
    };
    const expectBothPending = () => {
      expect(save).not.toHaveBeenCalled();
      expect(requests).toHaveLength(0);
      expectRecords(false);
    };
    const expectOnlyFirstSent = () => {
      expect(save).toHaveBeenCalledOnce();
      expect(requests).toHaveLength(1);
      expect(save).toHaveBeenCalledWith(room.slug, { ...first, anonymousToken: room.anonymousToken, notifyTarget: undefined });
      const [{ url, init }] = requests;
      expect(url).toBe(passUrl);
      expect(init?.method).toBe("POST");
      const { examId, guided, correctKeys, missKeys } = first;
      expect(JSON.parse(String(init?.body))).toStrictEqual({
        examId, guided, correctKeys, missKeys, anonymousToken: room.anonymousToken,
      });
    };
    const expectSaving = () => {
      expectOnlyFirstSent();
      expectRecords(false);
    };
    const expectOnlyFirstSaved = () => {
      expectOnlyFirstSent();
      expectRecords(true);
    };
    let check = expectBothPending;
    try {
      expect(saveProgress(progress, member.id)).toBe(true);
      keepRetry(member.id, second);
      storedSecond = readSecond();
      keepRetry(member.id, first);
      storedFirst = readFirst();

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      onTestFinished(() => { vi.useRealTimers(); });
      if (delayed) {
        hold = new Promise<void>(resolve => { release = resolve; });
        onTestFinished(async () => {
          release();
          await Promise.allSettled(save.mock.results.map(result => result.value));
        });
      }
      await act(async () => root.render(createElement(TrainingPage, { room })));
      await flushPendingTimers();
      expectBothPending();
      const completeMountedSave = async () => {
        expect(waitingForResponse).toBe(true);
        expect(host.isConnected).toBe(true);
        expect(host.childElementCount).toBeGreaterThan(0);
        await act(async () => {
          release();
          await expect(save.mock.results[0].value).resolves.toEqual({ status: "saved" });
        });
        check = expectOnlyFirstSaved;
        check();
        expect(host.textContent).toContain("合格をルームに記録しました");
      };
      const dispatchAndCheck = async (target: EventTarget, event: Event) => {
        act(() => { target.dispatchEvent(event); });
        if (delayed) check();
        if (successOnRestore && event.type === "pageshow") await completeMountedSave();
        await flushPendingTimers();
        check();
      };
      const visibility = (next: boolean) => {
        hidden = next;
        return dispatchAndCheck(document, new Event("visibilitychange", { bubbles: true }));
      };
      const focus = (next: boolean) => {
        focused.mockReturnValue(next);
        return dispatchAndCheck(window, new Event(next ? "focus" : "blur"));
      };
      const checkResumeEvents = async () => {
        await focus(false);
        await focus(true);
        online.mockReturnValue(false);
        await dispatchAndCheck(window, new Event("offline"));
        online.mockReturnValue(true);
        await dispatchAndCheck(window, new Event("online"));
        await focus(false);
        await visibility(true);
        await visibility(false);
        await focus(true);
      };
      await checkResumeEvents();
      const restore = async () => {
        await dispatchAndCheck(window, new PageTransitionEvent("pagehide", { persisted: true }));
        await visibility(true);
        await visibility(false);
        await dispatchAndCheck(window, new PageTransitionEvent("pageshow", { persisted: true }));
      };
      if (history === "before") await restore();
      expect(host.textContent).toContain("先に5級の合格を保存してください");
      const retry = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "もう一度保存する");
      expect(retry?.disabled).toBe(false);
      if (clickSave) {
        await act(async () => retry!.click());
        check = delayed ? expectSaving : expectOnlyFirstSaved;
        if (delayed) check();
        await flushPendingTimers();
        check();
        if (!delayed) {
          expect(host.textContent).toContain("合格をルームに記録しました");
          await checkResumeEvents();
        }
      }
      if (switchTabs) {
        await focus(false);
        await visibility(true);
        expect(document.hidden).toBe(true);
        expect(document.visibilityState).toBe("hidden");
        expect(document.hasFocus()).toBe(false);
        await completeMountedSave();
        await flushPendingTimers();
        check();
        await visibility(false);
        await focus(true);
      }
      if (history === "restore while saving" || successOnRestore) {
        await restore();
        await checkResumeEvents();
      }
      if (history === "after") {
        await restore();
        expect(host.textContent).toContain("合格をルームに記録しました");
      }
      if (history !== "direct unmount" && history !== "unmount while saving") {
        await dispatchAndCheck(window, new PageTransitionEvent("pagehide", { persisted: false }));
        await visibility(true);
      }
    } finally {
      act(() => root.unmount());
    }
    check();
    await flushPendingTimers();
    check();
    if (delayed && !successOnRestore && !switchTabs) {
      release();
      await expect(save.mock.results[0].value).resolves.toEqual({ status: "saved" });
      check();
      await flushPendingTimers();
      check();
    }
  });

  it("keeps only attempts made since the last clear and never sends the local generation", () => {
    setup();
    const p = fresh();
    p.exams.dan1 = ["solo"];
    const pass = { examId: "dan1", correctKeys: 114, missKeys: 0, guided: false };
    for (const next of [pass, { ...pass, correctKeys: 115 }]) {
      expect(saveProgress(null, member.id)).toBe(true);
      expect(saveProgress(p, member.id)).toBe(true);
      expect(unsavedPasses(member, readProgress(member)).dan1.retry).toBeUndefined();
      keepRetry(member.id, next);
      expect(saveProgress({ ...p, layout: "us" }, member.id)).toBe(true);
      expect(unsavedPasses(member, readProgress(member)).dan1.retry).toEqual(next);
    }
  });

  it("does not retag a pre-clear submission if the other tab clears just before sessionStorage is written", () => {
    setup();
    const p = fresh();
    p.exams.test5 = ["solo"];
    expect(saveProgress(p, member.id)).toBe(true);
    const tab = createProgressWriter();
    const off = listenForProgress(member.id, vi.fn(), tab.history);
    expect(tab.checkForClear()).toBe(false);
    expect(saveProgress(null, member.id)).toBe(true);
    expect(saveProgress(p, member.id)).toBe(true);
    keepRetry(member.id, { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 }, tab.history);
    expect(unsavedPasses(member, readProgress(member)).test5.retry).toBeUndefined();
    off();
  });

  it.each(["new", "migrated"])("distinguishes a new room history even when the browser clear notification is still queued (%s)", initial => {
    const data = setup();
    const p = fresh();
    p.exams.test5 = ["solo"];
    if (initial === "migrated") data.set("dakenbu_training_v1:member-a", JSON.stringify(p));
    expect(saveProgress(p, member.id)).toBe(true);
    const tab = createProgressWriter();
    const sync = vi.fn();
    const off = listenForProgress(member.id, sync, tab.history);
    const first = tab.history.historyId;
    if (initial === "migrated") expect(first).toBeUndefined();
    else expect(first).toBeTruthy();
    const pass = { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 };
    keepRetry(member.id, pass, tab.history);
    expect(saveProgress(p, member.id)).toBe(true);
    expect(tab.checkForClear()).toBe(false);
    expect(unsavedPasses(member, readProgress(member)).test5.retry).toEqual(pass);
    data.clear();
    expect(saveProgress(p, member.id)).toBe(true);
    expect(tab.checkForClear()).toBe(true);
    expect(tab.history.historyId).not.toBe(first);
    expect(unsavedPasses(member, readProgress(member)).test5.retry).toBeUndefined();
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null, newValue: null }));
    expect(sync.mock.calls).toEqual([[true]]);
    off();
  });

  const ready = { ...member, training: { ...member.training, bestGrade: 1, passes: [{ examId: "test1", guided: false }] } };
  it("keeps pending retry scores if clearing an empty store fails before the first save", async () => {
    const data = setup();
    const tab = createProgressWriter();
    const off = listenForProgress(member.id, vi.fn(), tab.history);
    const pass = { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 };
    const full = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    keepRetry(member.id, pass, tab.history);
    expect(await tab.update(ready, { lesson: "dan1", pass: "solo", misses: 0 })).toBe(false);
    expect(await tab.update(ready, null)).toBe(false);
    expect(data.size).toBe(0);
    full.mockRestore();
    expect(await tab.update(ready, { guide: false })).toBe(true);
    off();
    expect(unsavedPasses(ready, readProgress(ready)).dan1.retry).toEqual(pass);
  });

  it.each(["another tab", "another tab after reset", "unmount", "older tab", "clear", "clear after unmount"])(
    "binds a pending score to the first saved history only if it survived the lock wait (%s)", async action => {
      const data = setup();
      if (action.endsWith("after reset")) expect(saveProgress(null, member.id)).toBe(true);
      const tab = createProgressWriter();
      const off = listenForProgress(member.id, vi.fn(), tab.history);
      const pass = { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 };
      keepRetry(member.id, pass, tab.history);
      const { historyId, generation } = JSON.parse(window.sessionStorage.getItem("dakenbu_training_retry:member-a:dan1")!);
      const unrelated = [
        ["dakenbu_training_retry:member-a:test5", JSON.stringify({ historyId: "other", generation })],
        ["dakenbu_training_retry:member-a:test4", JSON.stringify({ historyId, generation: "000000000042" })],
        ["dakenbu_training_retry:member-b:dan1", JSON.stringify({ historyId, generation })],
        ["dakenbu_training_retry:member-a:dan2", "broken"],
      ];
      for (const [key, value] of unrelated) window.sessionStorage.setItem(key, value);
      let release!: () => void;
      Object.assign(window, { navigator: { locks: {
        request: (_: string, write: () => boolean) => new Promise<boolean>(resolve => { release = () => resolve(write()); }),
      } } });
      const queued = tab.update(ready, { lesson: "dan1", pass: "solo", misses: 0 });
      if (action.includes("unmount")) off();
      if (action.startsWith("clear")) expect(saveProgress(null, member.id)).toBe(true);
      if (action.startsWith("another tab") || action === "older tab") {
        data.set("dakenbu_training_v1:member-a", JSON.stringify(fresh()));
        if (action.startsWith("another tab")) data.set("dakenbu_training_v2:member-a",
          JSON.stringify({ ...fresh(), generation: generation ?? "000000000000", historyId: "peer" }));
      }
      release();
      expect(await queued).toBe(true);
      if (!action.includes("unmount")) off();
      if (action.startsWith("clear")) {
        expect(readProgress(ready).exams.dan1).toBeNull();
        const later = fresh();
        later.exams.dan1 = ["solo"];
        expect(saveProgress(later, member.id)).toBe(true);
        expect(unsavedPasses(ready, readProgress(ready)).dan1.retry).toBeUndefined();
      } else {
        expect(unsavedPasses(ready, readProgress(ready)).dan1.retry).toEqual(pass);
      }
      for (const [key, value] of unrelated) expect(window.sessionStorage.getItem(key)).toBe(value);
    },
  );

  it.each(["none", "progress", "grade choice", "dan choice"])(
    "keeps an offline pass when a peer recovers first and a second write fails (%s)", async failure => {
      const data = setup();
      const key = "dakenbu_training_v2:member-a";
      const oldKey = "dakenbu_training_v1:member-a";
      const tab = createProgressWriter();
      const off = listenForProgress(ready.id, vi.fn(), tab.history);
      const pass = { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 };
      const retryKey = "dakenbu_training_retry:member-a:dan1";
      let blocked: string | undefined = "all";
      vi.spyOn(window.localStorage, "setItem").mockImplementation((k, v) => {
        if (blocked === "all" || k === blocked) throw new Error("quota");
        data.set(k, v);
      });
      keepRetry(ready.id, pass, tab.history);
      const pending = window.sessionStorage.getItem(retryKey);
      expect(await tab.update(ready, { lesson: "dan1", pass: "solo", misses: 0 })).toBe(false);
      expect(data.size).toBe(0);
      data.set(oldKey, JSON.stringify(fresh()));
      data.set(key, JSON.stringify({ ...fresh(), generation: "000000000000", historyId: "peer" }));
      expect(tab.checkForClear()).toBe(false);
      blocked = failure === "none" ? undefined : failure === "progress" ? key : oldKey;
      const field = failure === "grade choice" ? "notifyTarget" : "danNotifyTarget";
      expect(await tab.update(ready, { [field]: "target-a" })).toBe(failure === "none");
      if (failure === "progress") {
        expect(readProgress(ready).exams.dan1).toBeNull();
        expect(window.sessionStorage.getItem(retryKey)).toBe(pending);
        blocked = undefined;
        expect(await tab.update(ready, { guide: false })).toBe(true);
      }
      off();
      const restored = readProgress(ready);
      expect(restored[field]).toBe(failure === "none" ? "target-a" : undefined);
      expect(restored.exams.dan1).toEqual(["solo"]);
      expect(unsavedPasses(ready, restored).dan1.retry).toEqual(pass);
    },
  );

  it("requires a real, passing submission for the correct grade and guide mode", () => {
    setup();
    const progress = fresh();
    progress.exams.test5 = ["solo"];
    const pass = { examId: "test5", correctKeys: 40, missKeys: 1, guided: false };
    const guided = { ...pass, guided: true };
    keepRetry(member.id, guided);
    expect(unsavedPasses(member, progress).test5.retry).toBeUndefined();
    progress.exams.test5 = ["guided", "solo"];
    expect(unsavedPasses(member, progress).test5.retry).toEqual(guided);
    for (const bad of [{ correctKeys: 41 }, { missKeys: 5 }, { missKeys: -1 }, { missKeys: 0.5 }]) {
      keepRetry(member.id, { ...pass, ...bad });
      expect(unsavedPasses(member, progress).test5.retry).toBeUndefined();
    }
    keepRetry(member.id, pass);
    const earned = (guided: boolean) => ({ ...member, training: {
      ...member.training, passes: [{ examId: "test5", guided }], bestGrade: 5,
    } });
    keepRetry(member.id, guided);
    expect(unsavedPasses(earned(true), progress).test5.retry).toEqual(pass);
    expect(unsavedPasses(earned(false), progress)).toEqual({});
    forgetRetry(member.id, pass.examId);
    keepRetry(member.id, guided);
    expect(unsavedPasses(earned(true), progress).test5.retry).toBeUndefined();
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
    expect(missingPrerequisite("dan1", known)).toBe("test1");
    expect(missingPrerequisite("dan2", known)).toBe("dan1");
    expect(missingPrerequisite("dan5", known)).toBe("dan4");
    for (const guided of [true, false]) {
      expect(coversPass(undefined, guided)).toBe(false);
      expect(coversPass(true, guided)).toBe(guided);
      expect(coversPass(false, guided)).toBe(true);
    }
  });

  it("restores and retries only valid solo submissions, including shorter readings in a dan exam", () => {
    setup();
    const earned = { ...member, training: {
      ...member.training, bestGrade: 1, passes: [{ examId: "test1", guided: true }],
    } };
    const progress = readProgress(earned);
    expect(progress.resume).toBe("shortPhrases");
    progress.exams.dan1 = ["solo"];
    const correctKeys = begin("dan1", false).target.replace("ashita", "asu").length;
    const pass = { examId: "dan1", correctKeys, missKeys: 2, guided: false };
    keepRetry(earned.id, pass);
    expect(unsavedPasses(earned, progress).dan1.retry).toEqual(pass);
    for (const bad of [{ guided: true }, { correctKeys: 40 }, { missKeys: 50 }, { correctKeys: correctKeys + 0.5 }]) {
      // Seed each invalid score on its own, without a stronger retry to preserve.
      forgetRetry(earned.id, pass.examId);
      keepRetry(earned.id, { ...pass, ...bad });
      expect(unsavedPasses(earned, progress).dan1.retry).toBeUndefined();
    }
    earned.training.passes.push({ examId: "dan1", guided: false });
    expect(unsavedPasses(earned, progress)).toEqual({});
    expect(readProgress(earned)).toMatchObject({ exams: { dan1: ["solo"] }, resume: "englishWords" });
    expect(readProgress().exams.dan1).toBeNull();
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
    expect(share("dan1", true)).toBe("");
    const fifth = new URL(share("dan5", false).match(/href="([^"]+)"/)![1]).searchParams.get("text")!;
    expect(fifth).toContain("五段「日本語・英語・記号の総合練習」");
    expect(fifth).toContain("ガイドなし");
    expect(fifth).toContain("https://public.example/training");
    expect(fifth).not.toMatch(/private|secret|\/r\/|packId|五段級/);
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
