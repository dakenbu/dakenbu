import { afterEach, expect, it, vi } from "vitest";
import { createProgressWriter, listenForProgress, fresh, readProgress, saveProgress } from "./progress";

afterEach(() => vi.unstubAllGlobals());

const actions = [
  "old save", "old clear", "peer save", "peer clear", "failed clear",
  "local save", "v2 full", "storage full",
] as const;
type Action = typeof actions[number];

// The observable rule is independent of the storage format. A successful
// clear in another tab resets the page once. An old tab can only signal a
// clear when it actually removes its key. No other action resets the page.
it.each([undefined, { id: "member", nickname: "部員", linkedUserId: null,
  training: { passes: [], bestGrade: null, notification: null } }])(
  "reports exactly one reset per clear over every four-action sequence (%s)", async member => {
    const suffix = member ? ":" + member.id : "";
    const oldKey = "dakenbu_training_v1" + suffix;
    const key = "dakenbu_training_v2" + suffix;
    const legacy = JSON.stringify({ guide: true, completed: [], resume: null, exams: {} });
    const data = new Map<string, string>();
    let source: Action | undefined;
    const events: Event[] = [];
    function write(k: string, next: string | null) {
      if (source === "failed clear" && (k === oldKey || !data.has(oldKey))) throw new Error("blocked");
      if (source === "storage full" || (source === "v2 full" && k === key)) throw new Error("quota");
      const oldValue = data.get(k) ?? null;
      if (next === oldValue) return;
      if (next === null) data.delete(k);
      else data.set(k, next);
      // Storage events are not delivered to the writer itself.
      if (source?.startsWith("peer") || source?.startsWith("old") || source === "failed clear") {
        events.push(Object.assign(new Event("storage"), { key: k, oldValue, newValue: next }));
      }
    }
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: write,
      removeItem: (k: string) => write(k, null),
    } }));

    for (const a of actions) for (const b of actions) for (const c of actions) for (const d of actions) {
      data.clear();
      const tab = createProgressWriter();
      const peer = createProgressWriter();
      const sequence = [a, b, c, d];
      const expected: number[] = [];
      const actual: number[] = [];
      let step = 0;
      const off = listenForProgress(member?.id, cleared => {
        if (cleared) {
          actual.push(step);
          tab.discard();
        }
      }, tab.history);
      for (const action of sequence) {
        source = action;
        if (action === "peer clear" || (action === "old clear" && data.has(oldKey))) expected.push(step);
        if (action === "old save") write(oldKey, legacy);
        else if (action === "old clear") write(oldKey, null);
        else if (action === "peer clear" || action === "failed clear") await peer.update(member, null);
        else await (action === "peer save" ? peer : tab).update(member, { resume: "intro" });
        if (action === "peer save" || action === "local save") {
          expect(data.has(oldKey), sequence.join(" → ")).toBe(true);
        }
        source = undefined;
        for (const event of events.splice(0)) window.dispatchEvent(event);
        step++;
      }
      off();
      expect(actual, sequence.join(" → ")).toEqual(expected);
    }
  },
);

it.each(["before migration", "after a partial save"].flatMap(previous =>
  ["saved", "full"].map(next => ({ previous, next }))))(
  "remembers an old-tab deletion until delayed events arrive ($previous, next save: $next)", ({ previous, next }) => {
    const data = new Map<string, string>();
    const key = "dakenbu_training_v2";
    const oldKey = "dakenbu_training_v1";
    const events: Event[] = [];
    let full = false;
    function write(k: string, value: string | null) {
      if (full && k === key && value && !JSON.parse(value).state) throw new Error("quota");
      const oldValue = data.get(k) ?? null;
      if (oldValue === value) return;
      if (value == null) data.delete(k);
      else data.set(k, value);
      events.push(Object.assign(new Event("storage"), { key: k, oldValue, newValue: value }));
    }
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
      getItem: (k: string) => data.get(k) ?? null, setItem: write, removeItem: (k: string) => write(k, null),
    } }));
    if (previous === "before migration") data.set(oldKey, JSON.stringify(fresh()));
    else {
      expect(saveProgress(null)).toBe(true);
      full = true;
      expect(saveProgress(fresh())).toBe(false);
    }
    const sync = vi.fn();
    const off = listenForProgress(undefined, sync);
    events.length = 0;
    expect(data.has(oldKey)).toBe(true);
    write(oldKey, null);
    full = next === "full";
    expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(!full);
    expect(data.has(oldKey)).toBe(true);
    // The old deletion is no longer directly visible when the tab resumes.
    for (const event of events.splice(0)) window.dispatchEvent(event);
    expect(sync.mock.calls.filter(([cleared]) => cleared)).toHaveLength(1);
    off();
  },
);

it.each(["absent", "cleared", "existing"])("rolls back a failed v2 save without leaving an untracked v1 (%s)", initial => {
  const key = "dakenbu_training_v2";
  const oldKey = "dakenbu_training_v1";
  const data = new Map<string, string>();
  const writes: [string, unknown][] = [];
  let failuresLeft = 0;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, value: string) => {
      writes.push([k, JSON.parse(value)]);
      // Allow the reservation and v1 placeholder, then fail the full record and its fallback.
      if (k === key && data.has(oldKey) && failuresLeft > 0) {
        failuresLeft--;
        throw new Error("quota");
      }
      data.set(k, value);
    },
    removeItem: (k: string) => {
      writes.push([k, null]);
      data.delete(k);
    },
  } }));
  if (initial === "existing") expect(saveProgress(fresh())).toBe(true);
  if (initial === "cleared") expect(saveProgress(null)).toBe(true);
  const before = new Map(data);
  writes.length = 0;
  failuresLeft = initial === "existing" ? 1 : 2;
  expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(false);
  expect(failuresLeft).toBe(0);
  const progress = expect.objectContaining({ completed: ["intro"] });
  expect(writes).toEqual(initial === "existing" ? [[key, progress]] : [
    [key, expect.objectContaining({ state: initial })],
    [oldKey, expect.objectContaining({ v2Placeholder: true })],
    [key, progress],
    [key, expect.objectContaining({ state: initial === "absent" ? "legacy" : "linked" })],
    [oldKey, null],
    ...(initial === "absent" ? [[key, null]] : []),
  ]);
  expect(data).toEqual(before);
  expect(data.has(oldKey)).toBe(initial === "existing");
  expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(true);
  expect(readProgress().completed).toEqual(["intro"]);
});

function limitedStore() {
  const data = new Map<string, string>();
  const events: Array<Event & { key: string; newValue: string | null }> = [];
  let nextId = 0;
  vi.stubGlobal("crypto", { randomUUID: () => String(++nextId).padStart(36, "0") });
  let capacity = Infinity;
  const size = () => [...data].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
  function write(key: string, value: string | null) {
    const oldValue = data.get(key) ?? null;
    if (oldValue === value) return;
    if (value === null) data.delete(key);
    else {
      const extra = value.length + (oldValue == null ? key.length : -oldValue.length);
      if (size() + extra > capacity) throw new Error("quota");
      data.set(key, value);
    }
    events.push(Object.assign(new Event("storage"), { key, oldValue, newValue: value }));
  }
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (key: string) => data.get(key) ?? null, setItem: write, removeItem: (key: string) => write(key, null),
  } }));
  return { data, events, leaveSpace: (n: number) => { capacity = size() + n; } };
}

// Measure the two small writes, so the quota edges follow the actual format.
function firstSaveSize(member?: string) {
  const store = limitedStore();
  const { data, events } = store;
  const suffix = member ? ":" + member : "";
  const oldKey = "dakenbu_training_v1" + suffix;
  const key = "dakenbu_training_v2" + suffix;
  expect(saveProgress(fresh(), member)).toBe(true);
  const companion = oldKey.length + data.get(oldKey)!.length;
  const reservation = events.find(e => e.key === key)!.newValue!;
  const marker = JSON.parse(reservation);
  expect(marker.state).toBe("absent");
  data.clear();
  events.length = 0;
  function leaveMarkerSpace() {
    const previous = data.get(key);
    const next = previous ? JSON.stringify({ ...marker, state: "cleared" }) : reservation;
    store.leaveSpace(Math.max(0, companion + next.length + (previous ? -previous.length : key.length)));
  }
  return { ...store, key, oldKey, companion, leaveMarkerSpace };
}

it.each([
  { member: undefined, cleared: false },
  { member: "member-a", cleared: false },
  { member: "member-a", cleared: true },
])("does not interrupt an old tab when only its empty record would fit ($member, cleared: $cleared)", ({ member, cleared }) => {
  const { data, events, leaveSpace, oldKey, companion } = firstSaveSize(member);
  if (cleared) expect(saveProgress(null, member)).toBe(true);
  const before = new Map(data);
  const sync = vi.fn();
  const off = listenForProgress(member, sync);
  events.length = 0;
  // Enough for v1 alone, but not for both v1 and the smallest v2 marker.
  leaveSpace(companion);
  expect(saveProgress(fresh(), member)).toBe(false);
  expect(data).toEqual(before);
  // Even a rolled-back write is visible to v1, which resets on any removal.
  expect(events.some(e => e.key === oldKey)).toBe(false);
  for (const event of events) window.dispatchEvent(event);
  expect(sync).not.toHaveBeenCalledWith(true);
  off();
});

it.each([undefined, "member-a"].flatMap(member =>
  ["absent", "cleared", "old clear"].map(initial => ({ member, initial }))))(
  "retains a marker when a full save does not fit ($member, $initial)", ({ member, initial }) => {
    const { data, events, leaveSpace, leaveMarkerSpace, oldKey, key } = firstSaveSize(member);
    if (initial === "cleared") expect(saveProgress(null, member)).toBe(true);
    if (initial === "old clear") {
      expect(saveProgress(fresh(), member)).toBe(true);
      data.delete(oldKey);
    }
    events.length = 0;
    leaveMarkerSpace();
    expect(saveProgress(fresh(), member)).toBe(false);
    expect(data.has(oldKey)).toBe(true);
    expect(events.some(event => event.key === oldKey && event.newValue === null)).toBe(false);
    const mark = JSON.parse(data.get(key)!);
    expect(mark.state).toBe(initial === "absent" ? "legacy" : "linked");
    if (member) expect(mark.historyId).toEqual(expect.any(String));
    expect(mark.generation).toBe(initial === "absent" ? "000000000000" : "000000000001");
    leaveSpace(Infinity);
    expect(saveProgress(fresh(), member)).toBe(true);
    const saved = JSON.parse(data.get(key)!);
    expect(saved.generation).toBe(mark.generation);
    expect(saved.historyId).toBe(mark.historyId);
  },
);

it.each(["reservation", "placeholder", "rollback"])(
  "consumes a browser-wide clear once during another tab's first save (%s)", async when => {
    const { data, events, leaveSpace } = limitedStore();
    const tab = createProgressWriter();
    const sync = vi.fn((reset: boolean) => { if (reset) tab.discard(); });
    data.set("dakenbu_training_layout", "us");
    const off = listenForProgress(undefined, sync, tab.history);
    leaveSpace(0);
    expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
    expect(tab.read().completed).toEqual(["intro"]);
    data.clear();
    leaveSpace(Infinity);
    // The browser's clear event is still queued when another tab reserves
    // space for its first record. Its rollback must not hide the real clear.
    const key = "dakenbu_training_v2";
    const oldKey = "dakenbu_training_v1";
    window.localStorage.setItem(key, JSON.stringify({ generation: "000000000000", state: "absent" }));
    if (when === "placeholder") window.localStorage.setItem(oldKey, JSON.stringify({
      guide: true, completed: [], resume: null, exams: {}, v2Placeholder: true,
    }));
    if (when === "rollback") window.localStorage.removeItem(key);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null, oldValue: null, newValue: null }));
    window.localStorage.removeItem(oldKey);
    window.localStorage.removeItem(key);
    for (const event of events) window.dispatchEvent(event);
    expect(sync.mock.calls).toEqual([[true]]);
    expect(tab.read().completed).toEqual([]);
    off();
  },
);

it.each(["new peer", "old peer", "partial peer", "observed peer", "no clear", "local save"])(
  "uses the history seen before a delayed browser clear when another record already exists (%s)", async action => {
    const { data, leaveSpace, leaveMarkerSpace } = firstSaveSize();
    data.set("dakenbu_training_layout", "us");
    const tab = createProgressWriter();
    const sync = vi.fn((reset: boolean) => { if (reset) tab.discard(); });
    const off = listenForProgress(undefined, sync, tab.history);
    if (action !== "local save") {
      leaveSpace(0);
      expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
      leaveSpace(Infinity);
    }
    if (action !== "no clear") data.clear();
    if (action === "local save") {
      expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(true);
    } else if (action === "partial peer") {
      leaveMarkerSpace();
      expect(saveProgress(fresh())).toBe(false);
      expect(JSON.parse(data.get("dakenbu_training_v2")!).state).toBe("legacy");
    } else if (action === "old peer") data.set("dakenbu_training_v1", JSON.stringify(fresh()));
    else expect(saveProgress(fresh())).toBe(true);
    if (action === "observed peer") expect(tab.checkForClear()).toBe(false);
    if (action !== "no clear") {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: null, newValue: null }));
    }
    // Report the clear even if an exercise has since been saved locally.
    // A completed save is still visible after the list updates.
    expect(sync.mock.calls).toEqual(action === "no clear" ? [] : [[true]]);
    expect(tab.read().completed).toEqual(action.endsWith("peer") ? [] : ["intro"]);
    off();
  },
);

it.each(["empty", "peer save", "local save"])(
  "does not discard new work when a previously observed browser clear arrives (%s)", async action => {
    const { data, leaveSpace } = limitedStore();
    expect(saveProgress(fresh())).toBe(true);
    const tab = createProgressWriter();
    const sync = vi.fn((reset: boolean) => { if (reset) tab.discard(); });
    const off = listenForProgress(undefined, sync, tab.history);
    data.clear();
    expect(tab.checkForClear()).toBe(true);
    if (action !== "local save") leaveSpace(0);
    expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(action === "local save");
    leaveSpace(Infinity);
    if (action === "peer save") expect(saveProgress(fresh())).toBe(true);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null, newValue: null }));
    expect(sync.mock.calls).toEqual([[true]]);
    expect(tab.read().completed).toEqual(["intro"]);
    // A later explicit clear is a different operation, even without any v1.
    data.set("dakenbu_training_layout", "jis");
    data.clear();
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null, newValue: null }));
    expect(sync.mock.calls).toEqual([[true], [true]]);
    expect(tab.read().completed).toEqual([]);
    off();
  },
);

it.each(["absent", "cleared"])("ignores a peer's temporary v1 when both v2 writes fail (%s)", initial => {
  const key = "dakenbu_training_v2";
  const oldKey = "dakenbu_training_v1";
  const data = new Map<string, string>();
  const tab = createProgressWriter();
  const sync = vi.fn();
  const waiting: Array<() => boolean> = [];
  let full = false;
  let observed = false;
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    navigator: { locks: { request: (_: string, write: () => boolean) => waiting.push(write) } },
    localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, value: string) => {
        // Simulate loss of write access after both small records were created.
        if (full && k === key && data.has(oldKey)) {
          if (!observed) {
            observed = true;
            tab.checkForClear();
          }
          throw new Error("quota");
        }
        data.set(k, value);
      },
      removeItem: (k: string) => data.delete(k),
    },
  }));
  if (initial === "cleared") expect(saveProgress(null)).toBe(true);
  const before = new Map(data);
  const off = listenForProgress(undefined, sync, tab.history);
  full = true;
  expect(saveProgress(fresh())).toBe(false);
  full = false;
  for (const write of waiting) write();
  expect(observed).toBe(true);
  expect(data.has(oldKey)).toBe(false);
  expect(data).toEqual(before);
  expect(tab.checkForClear()).toBe(false);
  expect(sync).not.toHaveBeenCalledWith(true);
  off();
});

it.each(["absent", "cleared"])("preserves the old import rule if the browser stops during a reservation (%s)", initial => {
  const oldKey = "dakenbu_training_v1";
  const key = "dakenbu_training_v2";
  const data = new Map<string, string>();
  let interrupted: Map<string, string> | undefined;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, value: string) => {
      data.set(k, value);
      if (k === oldKey) interrupted = new Map(data);
    },
    removeItem: (k: string) => data.delete(k),
  } }));
  if (initial === "cleared") expect(saveProgress(null)).toBe(true);
  expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(true);
  data.clear();
  for (const [k, v] of interrupted!) data.set(k, v);
  expect(JSON.parse(data.get(key)!).state).toBe(initial);
  expect(readProgress().completed).toEqual([]);
  // A v1 browser replaces the placeholder with real progress.
  data.set(oldKey, JSON.stringify({ ...fresh(), completed: ["intro"] }));
  expect(readProgress().completed).toEqual(initial === "absent" ? ["intro"] : []);
  const tab = createProgressWriter();
  const off = listenForProgress(undefined, vi.fn(), tab.history);
  data.delete(oldKey);
  expect(tab.checkForClear()).toBe(true);
  expect(tab.checkForClear()).toBe(false);
  off();
});

it.each(["saved", "cleared", "left", "read failed", "new settings", "no locks"])("手動の再保存は履歴と本人を再確認して結果だけを適用する %s", async outcome => {
  const data = new Map<string, string>();
  let blocked = false;
  let failRead = false;
  const locks = outcome === "no locks" ? undefined : { request: async (_key: string, write: () => boolean) => write() };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { navigator: { locks }, localStorage: {
    getItem(k: string) {
      if (failRead) { failRead = false; throw Error("unavailable"); }
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      if (blocked) throw Error("full");
      data.set(k, v);
    },
    removeItem(k: string) { data.delete(k); },
  } }));
  const member = { id: "learner", nickname: "部員", linkedUserId: null,
    training: { passes: [], bestGrade: null, notification: { target: "lab", provider: "slack" as const } } };
  expect(saveProgress({ ...fresh(), notifyTarget: "lab" }, member.id)).toBe(true);
  const writer = createProgressWriter();
  const off = listenForProgress(member.id, cleared => { if (cleared) writer.discard(); }, writer.history);
  blocked = true;
  expect(await writer.update(member, { lesson: "intro", pass: null, misses: 2 })).toBe(false);
  expect(writer.canRetry()).toBe(outcome !== "no locks");
  expect(await writer.retry(member, () => true)).toBe(false);
  blocked = false;
  const target = outcome === "new settings" ? "new" : undefined;
  expect(saveProgress(outcome === "cleared" ? null : {
    ...fresh(), guide: false, notifyTarget: target, danNotifyTarget: target,
  }, member.id)).toBe(true);
  failRead = outcome === "read failed";
  await writer.retry(member, () => outcome !== "left");
  if (target) member.training.notification.target = target;
  const after = readProgress(member);
  expect(after.completed).toEqual(outcome === "saved" || target ? ["intro"] : []);
  expect(after.notifyTarget).toBe(target);
  expect(after.danNotifyTarget).toBe(target);
  if (outcome !== "cleared") expect(after.guide).toBe(false);
  expect(writer.history.hasUnsaved?.()).toBe(["left", "read failed", "no locks"].includes(outcome));
  off();
});

it.each([
  { completed: ["intro", "nextEdition"] },
  { revisions: { intro: { revision: 999 } } },
  { revisions: { intro: { revision: 1, dismissed: 999 } } },
  { resumeLesson: "nextEdition" },
  { lastMisses: { nextEdition: 1 } },
  { exams: { futureExam: ["guided"] } },
  { generation: "broken" },
  { historyId: null },
  { state: "absent" }, { state: "cleared" }, { state: "linked" }, { state: "legacy" },
  { exams: { test5: ["guided", "broken"] } },
  { legacyHistory: { local: [null], exams: [] } },
  { legacyHistory: { local: [], exams: ["unknown"] } },
  { lastMisses: { intro: -1 } },
  { completed: ["intro", null] },
  { revisions: { intro: { revision: 0 } } },
])("旧画面からの再保存で内容や世代を確かめられない記録を上書きしない %j", async newer => {
  const data = new Map<string, string>();
  let blocked = false;
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    navigator: { locks: { request: async (_key: string, write: () => boolean) => write() } },
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem(key: string, value: string) {
        if (blocked) throw Error("full");
        data.set(key, value);
      },
    },
  }));
  const member = { id: "learner", nickname: "部員", linkedUserId: null,
    training: { passes: [], bestGrade: null, notification: null } };
  const key = "dakenbu_training_v2:learner";
  expect(saveProgress({ ...fresh(), completed: ["intro"] }, member.id)).toBe(true);
  const original = data.get(key)!;
  const writer = createProgressWriter();
  const off = listenForProgress(member.id, cleared => { if (cleared) writer.discard(); }, writer.history);
  blocked = true;
  expect(await writer.update(member, { lesson: "intro", pass: null, misses: 2 })).toBe(false);
  blocked = false;
  const changed = JSON.stringify({ ...JSON.parse(original), ...newer });
  data.set(key, changed);
  expect(await writer.retry(member, () => true)).toBe(false);
  expect(data.get(key)).toBe(changed);
  expect(writer.history.hasUnsaved?.()).toBe(true);
  data.set(key, original);
  expect(await writer.retry(member, () => true)).toBe(true);
  expect(readProgress(member).lastMisses.intro).toBe(2);
  expect(writer.history.hasUnsaved?.()).toBe(false);
  off();
});

it.each(["v1", "v2", "empty", "missing companion", "legacy broken"])("読取に失敗した後も元の記録を変えずに一覧を再確認できる %s", async kind => {
  const old = "dakenbu_training_v1";
  const key = "dakenbu_training_v2";
  const data = new Map<string, string>();
  let blocked = true;
  const write = vi.fn((k: string, value: string) => data.set(k, value));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (k: string) => {
      if (blocked && k === (kind === "v2" ? old : key)) throw new Error("unavailable");
      return data.get(k) ?? null;
    },
    setItem: write,
  } }));
  const previous = { ...fresh(), completed: ["intro"] };
  if (kind === "v1") data.set(old, JSON.stringify(previous));
  if (kind === "legacy broken") data.set(old, "{broken");
  if (kind === "v2" || kind === "missing companion") {
    data.set(key, JSON.stringify({ ...previous, generation: "000000000000" }));
    data.set(old, kind === "v2" ? "{broken" : JSON.stringify(fresh()));
    if (kind === "missing companion") data.delete(old);
  }
  const tab = createProgressWriter();
  expect(tab.inspect()).toBeUndefined();
  const off = listenForProgress(undefined, vi.fn(), tab.history);
  blocked = false;
  if (kind === "legacy broken") {
    expect(tab.inspect()).toBeUndefined();
    data.set(old, JSON.stringify(previous));
  }
  const before = new Map(data);
  expect(tab.inspect()?.completed).toEqual(["empty", "missing companion"].includes(kind) ? [] : ["intro"]);
  expect(data).toEqual(before);
  expect(write).not.toHaveBeenCalled();
  off();
});

it("消去済みの印と壊れた旧形式が並ぶときに補修せず、復旧したら保存できる", async () => {
  const key = "dakenbu_training_v2";
  const old = "dakenbu_training_v1";
  const erased = JSON.stringify({ generation: "000000000001", state: "cleared" });
  const data = new Map([[key, erased], [old, "{broken"]]);
  const write = vi.fn((k: string, v: string) => data.set(k, v));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (k: string) => data.get(k) ?? null, setItem: write,
  } }));
  const tab = createProgressWriter();
  const off = listenForProgress(undefined, vi.fn(), tab.history);
  expect(tab.inspect()?.completed).toEqual([]);
  expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(data.get(key)).toBe(erased);
  data.set(old, JSON.stringify(fresh()));
  expect(await tab.update(undefined, { guide: true })).toBe(true);
  expect(readProgress().completed).toEqual(["intro"]);
  off();
});

it.each(["打鍵中", "未保存"])("Web Locksがなくても旧形式を消した通知で破損した現行の記録は上書きしない %s", async phase => {
  const key = "dakenbu_training_v2";
  const old = "dakenbu_training_v1";
  const data = new Map<string, string>();
  let blocked = false;
  const write = vi.fn((k: string, v: string) => {
    if (blocked) throw Error("quota");
    data.set(k, v);
  });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: {
    getItem: (k: string) => data.get(k) ?? null, setItem: write,
  } }));
  expect(saveProgress(fresh())).toBe(true);
  const tab = createProgressWriter();
  const sync = vi.fn((cleared: boolean) => { if (cleared) tab.discard(); });
  const off = listenForProgress(undefined, sync, tab.history);
  if (phase === "未保存") {
    blocked = true;
    expect(await tab.update(undefined, { lesson: "intro", pass: null, misses: 0 })).toBe(false);
    blocked = false;
    expect(tab.history.hasUnsaved?.()).toBe(true);
  }
  const oldValue = data.get(old);
  data.delete(old);
  data.set(key, "{broken");
  write.mockClear();
  window.dispatchEvent(Object.assign(new Event("storage"), { key: old, oldValue, newValue: null }));
  expect(sync.mock.calls).toEqual([[true]]);
  expect(tab.history.hasUnsaved?.()).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(tab.inspect()).toBeUndefined();
  expect(data.get(key)).toBe("{broken");
  off();
});
