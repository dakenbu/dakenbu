import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomMemberInfo } from "../../shared/types";
import { physicalKey, shiftLegend } from "../../shared/training-keyboard";
import * as cheerAudio from "./cheer-voices";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { createProgressWriter, fresh, listenForProgress, readProgress, saveLayout, saveProgress, syncHistory } from "./progress";
import { coversPass, forgetRetry, keepRetry, missingPrerequisite, unsavedPasses } from "./room-pass-retry";
import { TrainingShare } from "./TrainingShare";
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
