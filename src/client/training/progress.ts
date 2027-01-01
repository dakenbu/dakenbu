import type { Layout } from "../../shared/training-keyboard";
import { readCheerStyle, type CheerStyle } from "../../shared/training-cheers";
import type { RoomMemberInfo } from "../../shared/types";
import { voices } from "./cheer-voices";
import { lessons, ranked, stages, type Lesson } from "./lessons";
import type { Stage } from "./plan";
import { bindPendingRetries } from "./retry-storage";

export type Pass = "guided" | "solo";
export interface Progress {
  // One entry per lesson. Missing revision on a completed lesson means edition 1.
  revisions?: Partial<Record<Lesson, { revision: number; dismissed?: number }>>;
  guide: boolean;
  cheer: boolean;
  cheerStyle: CheerStyle;
  cheerVoice: string | null;
  lastMisses: Partial<Record<Lesson, number>>;
  layout: Layout;
  notifyTarget?: string;
  danNotifyTarget?: string;
  resume: Lesson | null;
  completed: Lesson[];
  exams: Record<Lesson, Pass[] | null>;
}
export function fresh(): Progress {
  return { guide: true, cheer: false, cheerStyle: "normal", cheerVoice: null, lastMisses: {}, layout: "jis", resume: null, completed: [],
    exams: Object.fromEntries(ranked.map(({ id }) => [id, null])) };
}

export function bestPass(exams: Progress["exams"]) {
  return ranked.find(item => exams[item.id]?.length);
}

export function achieved(p: Progress, stage: Stage) {
  return stage.exam ? !!p.exams[stage.exam.id]?.length : stage.lessons.every(item => p.completed.includes(item.id));
}

// Passing a later grade in an older version keeps that achievement valid.
// It opens earlier lessons without awarding the exams that were skipped.
export function lockedBy(p: Progress, stage: Stage) {
  const passed = stages.reduce((last, s, i) =>
    !s.branch && s.exam && achieved(p, s) ? i : last, -1);
  return stages.slice(passed + 1, stages.indexOf(stage)).find(s => !s.branch && !achieved(p, s));
}

export function nextStep(p: Progress, id: Lesson) {
  const item = lessons[id];
  if (item.exam && !achieved(p, item.stage)) return id;
  if (item.next && !lockedBy(p, lessons[item.next].stage)) return item.next;
  if (item.finalExam && !achieved(p, item.stage)) return item.finalExam;
  if (!item.stage.exam && !item.stage.branch) return item.stage.lessons.find(l => !p.completed.includes(l.id))?.id;
  return undefined;
}

export function finish(p: Progress, id: Lesson, pass: Pass | null): Progress {
  const item = lessons[id];
  if (lockedBy(p, item.stage)) return p;
  if (item.exam?.dan && pass === "guided") return p;
  const next = { ...p };
  if (item.exam) {
    const marks = p.exams[id] ?? [];
    const updated = pass && !marks.includes(pass) ? [...marks, pass] : marks;
    next.exams = { ...p.exams, [id]: updated };
  } else if (!p.completed.includes(id)) next.completed = [...p.completed, id];
  return { ...next, resume: nextStep(next, id) ?? item.stage.lessons[0].id };
}

// A v1 tab drops unrecognised exams and treats a new resume ID as an empty
// history. Keep its record separate, but use its lock during the transition.
const legacyKey = (memberId?: string) => "dakenbu_training_v1" + (memberId ? ":" + memberId : "");
const keyFor = (memberId?: string) => "dakenbu_training_v2" + (memberId ? ":" + memberId : "");
// Persist the last clear on both the empty record and every later save.
// A suspended peer can then observe the deletion even after another tab
// has started a new exercise. The shared lock serializes the increment.
const initialGeneration = "000000000000";
export type ProgressHistory = {
  generation?: string;
  historyId?: string;
  companion?: boolean;
  legacyOnly?: boolean;
  conflict?: boolean;
  clears?: number;
  check?: (current?: Snapshot, readOnly?: boolean) => boolean;
  hasUnsaved?: () => boolean;
};

// Invalidate writes queued before a reset, including a browser-wide clear.
function noteClear(history: ProgressHistory, conflict = false) {
  history.conflict = conflict;
  history.clears = (history.clears ?? 0) + 1;
}

function nextGeneration(previous: string) {
  return String(Number(previous) + 1).padStart(initialGeneration.length, "0").slice(-initialGeneration.length);
}

const emptyLegacy = { guide: true, completed: [], resume: null, exams: {} };
const placeholder = JSON.stringify({ ...emptyLegacy, v2Placeholder: true });
const layoutKey = "dakenbu_training_layout";

// v1 rewrites the whole record on a settings change, but only a reset can
// remove a completed exercise or an exam attempt. Keep those IDs, not a
// copy of the old preferences, scores or notification choices.
const legacyIds = Object.keys(lessons).filter(id => !lessons[id].stage.dan);
function legacyHistory(p: Progress) {
  return {
    local: legacyIds.filter(id => p.completed.includes(id) || Number.isSafeInteger(p.lastMisses?.[id])),
    exams: legacyIds.filter(id => Array.isArray(p.exams[id])),
  };
}

type Stored = Progress & { resumeLesson?: Lesson; legacyHistory?: ReturnType<typeof legacyHistory>; v2Linked?: boolean };

// Reading an old record for display is deliberately forgiving. Deciding
// that work was deleted, or writing a replacement, needs lossless data.
function validResults(p: Stored) {
  const legacy = p.legacyHistory;
  if (legacy !== undefined && !(Array.isArray(legacy?.local) && Array.isArray(legacy.exams) &&
      legacy.local.every(id => legacyIds.includes(id)) &&
      legacy.exams.every(id => legacyIds.includes(id) && lessons[id]?.exam))) return false;
  if (!p.completed.every(id => typeof id === "string" && lessons[id]?.practice)) return false;
  if (p.resumeLesson !== undefined && !(typeof p.resumeLesson === "string" &&
      lessons[p.resumeLesson]?.practice?.resumeFallback === p.resume)) return false;

  if (!Object.entries(p.exams).every(([id, marks]) => {
    const exam = lessons[id]?.exam;
    return exam && (marks === null || (Array.isArray(marks) &&
      marks.every(mark => mark === "solo" || (!exam.dan && mark === "guided"))));
  })) return false;
  if (p.lastMisses !== undefined && (!p.lastMisses || typeof p.lastMisses !== "object" ||
      Array.isArray(p.lastMisses) || !Object.entries(p.lastMisses).every(([id, count]) =>
        Object.hasOwn(lessons, id) && Number.isSafeInteger(count) && count! >= 0))) return false;
  if (p.revisions === undefined) return true;
  return p.revisions && typeof p.revisions === "object" && !Array.isArray(p.revisions) &&
    Object.entries(p.revisions).every(([id, entry]) =>
      p.completed.includes(id) && entry && Number.isSafeInteger(entry.revision) && entry.revision > 0 &&
      (entry.dismissed === undefined || (Number.isSafeInteger(entry.dismissed) && entry.dismissed > entry.revision)));
}

// A v1 tab may have cleared and then re-created its key while v2 was closed.
function legacyCleared(saved: Stored | undefined, old: Stored | undefined) {
  const previous = saved?.legacyHistory;
  if (!previous || !old || !validResults(old)) return false;
  const current = legacyHistory(old);
  return previous.local.some(id => !current.local.includes(id)) ||
    previous.exams.some(id => !current.exams.includes(id));
}

// An observed v1 record always has a corresponding v2 entry. Before
// migration "legacy" still reads v1. After a clear "linked" tracks the
// existence of v1 without ever importing that old history again.
type Marker = "legacy" | "linked" | "cleared";
function marker(generation: string, state: Marker | "absent", historyId?: string) {
  return JSON.stringify({ generation, state, historyId });
}

// Removing v1 is the commit point. The original v2 entry stays readable
// until then. Every reader, including retries, sees the same generation
// even if no tab has yet compacted the erased record to a short marker.
function snapshot(memberId?: string) {
  const storage = window.localStorage;
  const raw = storage.getItem(keyFor(memberId));
  const companion = storage.getItem(legacyKey(memberId));
  const record = parseRecord(raw);
  const saved = validProgress(record);
  const numbered = typeof record?.generation === "string" && /^\d{12}$/.test(record.generation);
  let generation: string = numbered ? record.generation : initialGeneration;
  const stored: Marker | "active" | "absent" = raw == null || record?.state === "absent" ? "absent" :
    record?.state === "legacy" || record?.state === "linked" || record?.state === "cleared"
      ? record.state : "active";
  // Only a well-formed deletion marker or a comparison of intact
  // histories can establish that a v1 exercise disappeared.
  const malformed = (raw == null && companion === placeholder) ||
    (stored === "active" && (!saved || !validResults(saved))) ||
    (record?.state !== undefined && (stored === "active" || !numbered ||
      Object.keys(record).some(key => !["state", "generation", "historyId"].includes(key)))) ||
    (record?.generation !== undefined && !numbered) ||
    (record?.historyId !== undefined && (typeof record.historyId !== "string" || !record.historyId));
  // Ignore the temporary companion only during a valid reservation.
  // A damaged v2 with a stray marker does not prove v1 was removed.
  const reserved = !malformed && (stored === "absent" || stored === "cleared") && companion === placeholder;
  const legacy = reserved ? null : companion;
  const old = decodeRecord(legacy);
  let state: typeof stored = stored;
  if (stored === "absent" || stored === "cleared") {
    if (legacy != null) state = stored === "absent" ? "legacy" : "linked";
  } else if (legacy == null || (stored === "active" && !malformed && legacyCleared(saved, old))) {
    generation = nextGeneration(generation);
    state = legacy == null ? "cleared" : "linked";
  }
  const repair = state !== stored && state !== "active" && state !== "absent" &&
    (!malformed || companion == null) ? marker(generation, state) : undefined;
  const historyId = legacy != null && state === stored && typeof record?.historyId === "string" ? record.historyId : undefined;
  return { raw, legacy, old, saved, state, generation, historyId, repair, malformed, numbered };
}

type Snapshot = ReturnType<typeof snapshot>;

// A broken record can also lack an ID. Keep the last observation until
// the history can be identified, or we see an actual removal of v1.
function identifiable(history: ProgressHistory, current: Snapshot) {
  if (current.malformed) return history.companion === true && current.legacy == null;
  if ((current.state === "active" || current.state === "legacy") && history.companion) {
    if (history.historyId && !current.historyId) return false;
    if (history.generation !== initialGeneration && !current.numbered) return false;
  }
  return true;
}

function remember(history: ProgressHistory, current: Snapshot) {
  history.generation = current.generation;
  history.historyId = current.historyId;
  history.companion = current.legacy != null;
  history.legacyOnly = current.raw == null && history.companion;
}

function wasCleared(history: ProgressHistory, current: Snapshot) {
  // A migrated v1 history has a companion but no ID. A new ID replaces it.
  // Only an empty history can acquire its first ID without a reset.
  return history.generation != null && (history.generation !== current.generation ||
    (history.companion === true && (current.legacy == null || history.historyId !== current.historyId)));
}

// A retry can be staged before the first successful save in this tab.
// Share its identity with that save, but never reuse it for a later history.
const startingIds = new Map<string, string>();
function startingId(memberId: string) {
  const id = startingIds.get(memberId) ?? globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  startingIds.set(memberId, id);
  return id;
}

// A pre-migration retry has no number. It stays valid until the first clear.
const retryGeneration = (generation?: string) => generation === initialGeneration ? undefined : generation;

export function retryHistory(memberId: string, observed?: ProgressHistory) {
  try {
    const current = observed?.generation ? observed : snapshot(memberId);
    const { generation } = current;
    const unbound = "legacy" in current ? current.legacy == null : current.companion === false;
    const historyId = unbound ? startingId(memberId) : current.historyId;
    return { generation: retryGeneration(generation), historyId };
  } catch { return undefined; }
}

export function saveLayout(layout: Layout) {
  try {
    const storage = window.localStorage;
    if (storage.getItem(layoutKey) !== layout) storage.setItem(layoutKey, layout);
    return true;
  } catch { return false; }
}

async function withProgressLock(memberId: string | undefined, write: () => boolean, requireLock = false) {
  try {
    const locks = window.navigator?.locks;
    return locks ? await locks.request(legacyKey(memberId), write) : !requireLock && write();
  } catch { return false; }
}

export function listenForProgress(memberId: string | undefined, sync: (cleared: boolean) => void,
  history: ProgressHistory = {}, track?: (write: Promise<boolean>) => void, initiallyUnreadable = false) {
  const key = keyFor(memberId);
  const oldKey = legacyKey(memberId);
  let revision = 0;
  let listening = true;
  // A browser-wide clear leaves no durable generation. A synchronous
  // check can see the empty store before its storage event is delivered.
  let removalObserved: "all" | "legacy" | "either" | undefined;
  // Stop on a detected removal. Its companion marker is part of the
  // same operation, even if the storage read temporarily failed.
  let awaitingMarker = false;
  let erasedRecord: string | null = null;
  let area: Storage | undefined;
  try { area = window.localStorage; } catch { /* The first read is blocked. */ }
  function cleared(conflict = false) {
    if (memberId) startingIds.delete(memberId);
    noteClear(history, conflict);
    sync(true);
  }

  // These repairs can be queued from inside a write. Track them without
  // awaiting a second acquisition of the lock we already hold.
  function maintain(write: () => boolean) {
    const result = withProgressLock(memberId, () => !history.conflict && write());
    track?.(result);
    return result;
  }

  function needsRepair(current: Snapshot) {
    return !current.malformed && current.repair && (current.legacy == null || (current.old && validResults(current.old)));
  }

  function observe(current: Snapshot, removal = false, readOnly = false) {
    if (!listening || !identifiable(history, current)) return false;
    const { generation } = current;
    // A removal observed while reads failed can be resolved by an
    // empty store. An old v1 page need not send a separate marker.
    if (history.conflict && !current.malformed && current.legacy == null &&
        (current.state === "absent" || current.state === "cleared")) {
      history.conflict = false;
      awaitingMarker = false;
    }
    // Record v1's presence even before the first full v2 save. Re-read
    // under the shared lock so we cannot clobber a newer exercise.
    if (!history.conflict && !readOnly && needsRepair(current)) void maintain(() => {
      const latest = snapshot(memberId);
      if (needsRepair(latest) && identifiable(history, latest)) window.localStorage.setItem(key, latest.repair!);
      return true;
    });
    // If even a small marker could not be written, an open tab still
    // observes a real removal. Consume it once, also on localStorage.clear().
    if (current.raw !== erasedRecord) erasedRecord = null;
    if (current.state === "cleared" && current.repair) erasedRecord = current.raw;
    const conflict = current.state === "active" && erasedRecord !== null;
    const reset = wasCleared(history, current) || (conflict && !history.conflict);
    if (reset && !removal) {
      removalObserved = generation === initialGeneration ? history.legacyOnly ? "either" : "all"
        : history.companion ? "legacy" : undefined;
    }
    remember(history, current);
    if (reset) cleared(conflict);
    return reset;
  }

  function check(current?: Snapshot, readOnly = false) {
    try { return observe(current ?? snapshot(memberId), false, readOnly); } catch { return false; }
  }

  function legacyChanged(event: StorageEvent, current: Snapshot) {
    const { raw, legacy, state } = current;
    if (history.conflict || current.malformed || !identifiable(history, current) ||
        (state !== "legacy" && state !== "active")) return;
    // Personal practice reads v2, but saving a retained result also needs v1.
    if (event.newValue === null || (state === "active" && !memberId && !history.hasUnsaved?.())) return;

    // v1 drops the link on every write. Only renew it for an observed
    // direct edit of the linked record, never a deletion or a re-creation.
    const next = decodeRecord(legacy);
    const before = decodeRecord(event.oldValue);
    if (!memberId || legacy !== event.newValue || !next || !validResults(next) || next.v2Linked ||
        !before?.v2Linked || !validResults(before) || !decodeRecord(raw)?.danNotifyTarget) {
      sync(false);
      return;
    }
    // A deletion followed by an identical value also invalidates this edit.
    const observed = revision;
    void maintain(() => {
      const storage = window.localStorage;
      if (observed === revision && identifiable(history, current) &&
          storage.getItem(key) === raw && storage.getItem(oldKey) === legacy) {
        storage.setItem(oldKey, JSON.stringify({ ...next, v2Linked: true }));
      }
      return true;
    }).then(() => { if (observed === revision) sync(false); });
  }

  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== key && event.key !== oldKey) return;
    if (area && event.storageArea && event.storageArea !== area) return;
    revision++;
    const removed = event.key === oldKey && event.newValue === null && event.oldValue != null;
    const acknowledged = removalObserved === "either" ? event.key === null || removed
      : event.key === null ? removalObserved === "all" : removed && removalObserved === "legacy";
    if (acknowledged) removalObserved = undefined;
    const record = event.key === key && parseRecord(event.newValue);
    const previous = event.key === key && parseRecord(event.oldValue);
    const marker = record?.state === "cleared" && typeof record.generation === "string" &&
      /^\d{12}$/.test(record.generation) && Object.keys(record).length === 2 &&
      record.generation !== previous?.generation;
    const paired = marker && event.oldValue != null && previous?.state !== "cleared" &&
      previous?.state !== "absent" && record.generation === nextGeneration(previous?.generation ?? initialGeneration);
    // Both the creation and the removal may arrive after v1 has gone.
    // Only an uncommitted reservation can disappear without a real clear.
    const lostCompanion = removed && !acknowledged && (history.companion || event.oldValue !== placeholder);
    let current;
    try { current = snapshot(memberId); } catch { /* Use the deletion signal below. */ }
    if (paired && awaitingMarker) {
      awaitingMarker = false;
      // The removal already stopped the exercise. A second notice
      // cannot resolve a conflict with the record still on disk.
      if (!current || current.malformed || current.generation !== record.generation || !identifiable(history, current)) return;
      history.generation = record.generation;
      history.conflict = false;
    }
    // A valid clear is authoritative even if the latest record cannot
    // be read or identified. Damage by itself never proves a deletion.
    if (!current || !identifiable(history, current)) {
      if (acknowledged) return;
      if (event.key === null || lostCompanion || (marker && record.generation !== history.generation)) {
        awaitingMarker = !!lostCompanion;
        removalObserved = paired ? "legacy" : undefined;
        // Stop now but retain the last confirmed identity. Forgetting
        // it would let the next inspection accept a damaged record.
        if (current || history.companion) return cleared(true);
        history.generation = marker ? record.generation : event.key === null ? initialGeneration : history.generation;
        history.historyId = undefined;
        history.companion = false;
        cleared(!!lostCompanion);
      } else sync(false);
      return;
    }
    const rollback = event.key === key && event.newValue == null && previous?.state === "absent";
    const removal = event.newValue == null && !rollback;
    // With no prior v1 even an empty-store clear is observable. For a
    // known record, an unrelated older marker cannot invalidate it.
    const signalled = marker && (!history.companion || paired);
    if (observe(current, removal, !!signalled)) {
      if (paired && record.generation === current.generation) removalObserved = "legacy";
      awaitingMarker = false;
      return;
    }
    // A subsequent browser-wide reset can leave generation zero again,
    // with or without new records. Never replay past the clear we saw.
    if (signalled && record.generation !== history.generation) return cleared(current.legacy != null);
    if (lostCompanion) {
      // A deleted and recreated v1 with the same generation cannot
      // validate old marks. Wait for a readable replacement.
      awaitingMarker = true;
      return cleared(current.state === "active" || current.state === "legacy");
    }
    if (event.key === oldKey) return legacyChanged(event, current);
    if (rollback || acknowledged) return;
    if (removal) {
      if (event.key === null || current.state === "absent") cleared();
    } else if (current.state === "active" || marker) sync(false);
  };
  if (!initiallyUnreadable) check();
  history.check = check;
  window.addEventListener("storage", changed);
  return () => {
    revision++;
    listening = false;
    if (memberId) startingIds.delete(memberId);
    delete history.check;
    window.removeEventListener("storage", changed);
  };
}

// Keep the current exercise's controls stable. In particular, turning on the
// guide elsewhere must not silently turn an unassisted attempt into a guided one.
export function syncHistory(current: Progress, saved: Progress): Progress {
  const { completed, exams, lastMisses, resume, revisions } = saved;
  return { ...current, completed, exams, lastMisses, resume, revisions,
    notifyTarget: current.notifyTarget === saved.notifyTarget ? current.notifyTarget : undefined,
    danNotifyTarget: current.danNotifyTarget === saved.danNotifyTarget ? current.danNotifyTarget : undefined };
}

function parseRecord(raw: string | null) {
  if (!raw) return;
  try { return JSON.parse(raw); } catch { /* Corrupt data. */ }
}

function validProgress(p: Partial<Stored> | undefined): Stored | undefined {
  if (typeof p?.guide === "boolean" && (p.resume === null || (typeof p.resume === "string" && lessons[p.resume])) &&
      Array.isArray(p.completed) && p.exams && typeof p.exams === "object" && !Array.isArray(p.exams)) return p as Stored;
}

function decodeRecord(raw: string | null) {
  return validProgress(parseRecord(raw));
}

function parseProgress(p: Stored | undefined, memberId?: string): Progress {
  if (!p) return fresh();
  const progress = fresh();
  progress.guide = p.guide;
  progress.cheer = p.cheer === true;
  progress.cheerStyle = readCheerStyle(p.cheerStyle);
  progress.cheerVoice = voices.find(voice => voice.id === p.cheerVoice)?.id ?? null;
  for (const id of Object.keys(lessons)) {
    const count = p.lastMisses?.[id];
    if (count !== undefined && Number.isSafeInteger(count) && count >= 0) progress.lastMisses[id] = count;
  }
  progress.resume = p.resume && p.resumeLesson && lessons[p.resumeLesson]?.practice?.resumeFallback === p.resume
    ? p.resumeLesson : p.resume;
  progress.layout = p.layout === "us" ? "us" : "jis";
  if (memberId && typeof p.notifyTarget === "string") progress.notifyTarget = p.notifyTarget;
  if (memberId && typeof p.danNotifyTarget === "string") progress.danNotifyTarget = p.danNotifyTarget;
  progress.completed = p.completed.filter((id: unknown) => typeof id === "string" && lessons[id]?.practice);
  for (const id of progress.completed) {
    const entry = p.revisions?.[id];
    if (!entry) continue;
    const revision = Number.isSafeInteger(entry.revision) && entry.revision > 0 ? entry.revision : 1;
    const { dismissed } = entry;
    const hidden = dismissed !== undefined && Number.isSafeInteger(dismissed) && dismissed > revision;
    (progress.revisions ??= {})[id] = hidden ? { revision, dismissed } : { revision };
  }
  for (const { id, exam } of ranked) {
    const marks = p.exams[id];
    if (Array.isArray(marks) && marks.every(m => m === "guided" || m === "solo"))
      progress.exams[id] = exam?.dan ? marks.filter(m => m === "solo") : marks;
  }
  const item = progress.resume && lessons[progress.resume];
  // A former final exam automatically resumed at its first lesson. Only
  // move that old shortcut forward once, never a deliberate later review.
  const nextStage = item && item.stage.exam && lessons[item.stage.exam.id].next;
  if (item && item.id === item.stage.lessons[0].id && achieved(progress, item.stage) && nextStage) {
    const nextExam = lessons[nextStage].stage.exam;
    if (nextExam?.dan && !(nextExam.id in p.exams)) progress.resume = nextStage;
  }
  // Before layout selection was added, the final exercise was its own review shortcut.
  if (!p.layout && item && item.finalExam && item.next &&
      (progress.completed.includes(item.id) || progress.exams[item.finalExam]?.length)) {
    progress.resume = nextStep(progress, item.id) ?? item.id;
  }
  if (progress.resume) {
    const gate = lockedBy(progress, lessons[progress.resume].stage);
    if (gate) progress.resume = gate.lessons.find(l => !progress.completed.includes(l.id))?.id
      ?? gate.exam?.id ?? gate.lessons[0].id;
  }
  return progress;
}

// Read v1 only until the first v2 save. A cleared v2 record also counts as a
// save, so a late write from an old tab cannot resurrect deleted history.
function storedProgress(memberId?: string, source = snapshot(memberId)) {
  const { old, saved, state } = source;
  if (state !== "legacy" && state !== "active") return fresh();
  const p = parseProgress(state === "legacy" ? old : saved, memberId);
  const trusted = old && validResults(old);
  if (!trusted || p.notifyTarget !== old.notifyTarget) delete p.notifyTarget;
  // Even identical grades and exercises may have been restored after deletion.
  // An unobserved v1 rewrite requires fresh consent.
  if (!saved || !trusted || old.v2Linked !== true) delete p.danNotifyTarget;
  return p;
}

export function readProgress(member?: RoomMemberInfo, raw?: string | null): Progress {
  try {
    return restoreProgress(raw === undefined ? storedProgress(member?.id) : parseProgress(decodeRecord(raw), member?.id), member);
  } catch { return restoreProgress(fresh(), member); }
}

function restoreProgress(progress: Progress, member?: RoomMemberInfo) {
  try {
    const layout = window.localStorage.getItem(layoutKey);
    if (layout === "jis" || layout === "us") progress.layout = layout;
    else if (member) progress.layout = storedProgress().layout;
  } catch { /* Storage is optional. */ }
  if (!member) return progress;
  if (progress.notifyTarget !== member.training.notification?.target) delete progress.notifyTarget;
  if (progress.danNotifyTarget !== member.training.notification?.target) delete progress.danNotifyTarget;

  // A room can restore passes, never private exercises or another member's history.
  const previous = bestPass(progress.exams);
  for (const { examId, guided } of member.training.passes) {
    const exam = lessons[examId]?.exam;
    if (!exam || (exam.dan && guided)) continue;
    const marks = progress.exams[examId] ?? [];
    const pass = guided ? "guided" : "solo";
    if (!marks.includes(pass)) progress.exams[examId] = [...marks, pass];
  }
  const best = bestPass(progress.exams);
  if (best && (!progress.resume || previous !== best)) {
    progress.resume = nextStep(progress, best.id) ?? best.stage.lessons[0].id;
  }
  return progress;
}

// A grade notification can be turned off in either version. Mirror only
// explicit changes to that choice. Never copy dan results or targets to v1.
function saveGradeChoice(memberId: string, target?: string) {
  const key = legacyKey(memberId);
  const previous = decodeRecord(window.localStorage.getItem(key));
  if (previous?.notifyTarget === target) return;
  const legacy = previous ?? emptyLegacy;
  window.localStorage.setItem(key, JSON.stringify({ ...legacy, notifyTarget: target }));
}

// Return the generation actually written. Reading it back could fail
// independently, after both the removal and its marker have succeeded.
// A failed clear can still have removed the companion. Check whether
// the queued maintenance write has since removed the remaining data.
export function checkErasure(memberId?: string, resetGeneration?: string) {
  try {
    const current = snapshot(memberId);
    if (current.malformed) return "unknown";
    // A new numbered record in the reset generation has replaced
    // the old data, even if we never saw the intermediate marker.
    if (current.numbered && current.generation === resetGeneration &&
        !current.repair && (current.state === "active" || current.state === "linked")) return "done";
    if (current.state !== "cleared") return "failed";
    return current.repair ? "partial" : "done";
  } catch { return "unknown"; }
}

function eraseProgress(source: Snapshot, memberId?: string) {
  const storage = window.localStorage;
  const key = keyFor(memberId);
  if (source.legacy != null) {
    // Check write access and track v1 before its removal. If removal
    // fails, the old data and all retry numbers are still valid.
    storage.setItem(key, source.repair ?? source.raw!);
    storage.removeItem(legacyKey(memberId));
  }
  const generation = nextGeneration(source.generation);
  storage.setItem(key, marker(generation, "cleared"));
  if (memberId) startingIds.delete(memberId);
  return generation;
}

export function saveProgress(p: Progress | null, memberId?: string, gradeChoice = true, pendingId?: string,
  onCommit?: (historyId?: string) => void) {
  try {
    const storage = window.localStorage;
    const key = keyFor(memberId);
    const oldKey = legacyKey(memberId);
    const source = snapshot(memberId);
    if (!p) {
      eraseProgress(source, memberId);
      return true;
    }
    const { raw, legacy: companion, generation, repair, state, historyId: previousId } = source;
    // Publish an earlier v1 deletion before re-creating its key. Otherwise
    // a suspended tab could miss the intervening clear on its next read.
    if (repair) storage.setItem(key, repair);
    // Clearing all localStorage resets the counter, but sessionStorage can
    // outlive it. Give each newly created room history its own identity.
    // A migrated v1 history keeps its original, untagged retries.
    const historyId = memberId && companion == null ? startingId(memberId) : previousId;
    // A v1 tab treats any removal as a reset. Reserve enough space for the
    // smallest v2 record *before* creating v1. "absent" and "cleared" take
    // at least as much space as "legacy" and "linked" respectively, without
    // exposing an uncommitted change to a reader.
    const reservation = companion == null
      ? marker(generation, state === "absent" ? "absent" : "cleared", historyId) : undefined;
    function releaseReservation() {
      if (storage.getItem(key) !== reservation) return;
      const previous = repair ?? raw;
      if (previous == null) storage.removeItem(key);
      else if (previous !== reservation) storage.setItem(key, previous);
    }
    if (reservation) {
      storage.setItem(key, reservation);
      try { storage.setItem(oldKey, placeholder); }
      catch {
        releaseReservation();
        return false;
      }
    }
    // Require both records for an opt-in. If the second write fails, neither
    // version should acquire consent from the partial update.
    if (memberId && gradeChoice && !p.notifyTarget) saveGradeChoice(memberId, undefined);
    const legacy = decodeRecord(storage.getItem(oldKey));
    const history = legacy && legacyHistory(legacy);
    try {
      // Older pages reject the entire record if they don't recognise resume.
      const fallback = p.resume && lessons[p.resume]?.practice?.resumeFallback;
      const resume = fallback ? { resume: fallback, resumeLesson: p.resume } : undefined;
      storage.setItem(key, JSON.stringify({ ...p, ...resume, generation, historyId, legacyHistory: history }));
      if (memberId) startingIds.delete(memberId);
    } catch {
      // Full progress may not fit. Preserve the fact that v1 exists so
      // its next removal is visible even when followed by a new save.
      if (reservation) {
        try {
          storage.setItem(key, marker(generation, state === "absent" ? "legacy" : "linked", historyId));
          if (memberId) startingIds.delete(memberId);
        } catch {
          // Never leave an untracked v1 created by this failed save.
          if (storage.getItem(key) === reservation && storage.getItem(oldKey) === placeholder) {
            storage.removeItem(oldKey);
            releaseReservation();
          }
        }
      }
      return false;
    }
    // The results are durable now, even if mirroring a notification choice
    // to v1 fails. The retry must follow the ID actually stored with them.
    onCommit?.(historyId);
    if (memberId && pendingId) bindPendingRetries(memberId, pendingId, retryGeneration(generation), historyId);
    if (memberId && p.danNotifyTarget && !legacy?.v2Linked) {
      // v1 drops unknown fields on its next write. This flag contains no
      // notification target and cannot opt a member in by itself.
      storage.setItem(oldKey, JSON.stringify({ ...(legacy ?? emptyLegacy), v2Linked: true }));
    }
    if (memberId && gradeChoice && p.notifyTarget) saveGradeChoice(memberId, p.notifyTarget);
    return true;
  } catch {
    return false;
  }
}

// A tab contributes only the action it just performed, never its snapshot of
// the other lessons. Replaying finish also preserves both kinds of pass.
type LessonResult = { lesson: Lesson; pass: Pass | null; misses: number; review?: boolean };
export type ProgressChange =
  | Partial<Pick<Progress, "guide" | "cheer" | "cheerStyle" | "cheerVoice" | "layout" | "notifyTarget" | "danNotifyTarget" | "resume">>
  | { close: Lesson[] }
  | LessonResult;

export function completedEdition(p: Progress, id: Lesson) {
  return p.completed.includes(id) ? p.revisions?.[id]?.revision ?? 1 : 0;
}

export function previousMisses(p: Progress, id: Lesson) {
  const { practice } = lessons[id];
  if (practice && practice.revision !== completedEdition(p, id)) return;
  return p.lastMisses[id];
}

export function applyChange(p: Progress, change: ProgressChange): Progress {
  if ("close" in change) {
    const revisions = { ...p.revisions };
    for (const id of change.close) {
      const revision = lessons[id].practice?.revision;
      const done = completedEdition(p, id);
      if (done && revision && done < revision)
        revisions[id] = { revision: done, dismissed: revision };
    }
    return { ...p, revisions };
  }
  if (!("lesson" in change)) return { ...p, ...change };
  const { lesson, pass, misses, review } = change;
  const { practice, stage } = lessons[lesson];
  if (review && (!practice || !p.completed.includes(lesson) || lockedBy(p, stage))) return p;
  const next = review ? { ...p } : finish(p, lesson, pass);
  if (next === p) return p;
  // Replace the version and its score in the same progress write.
  if (practice) next.revisions = { ...p.revisions, [lesson]: { revision: practice.revision } };
  return { ...next, lastMisses: { ...p.lastMisses, [lesson]: misses } };
}

// An older page can display the parts of a newer curriculum it knows,
// but must not drop the other tab's new lessons or roll back an edition.
function canResave(p: Stored | undefined) {
  if (!p) return true;
  return Object.entries(p.revisions ?? {}).every(([id, entry]) => {
    const edition = lessons[id]?.practice?.revision;
    return edition && entry && entry.revision <= edition && (entry.dismissed ?? 0) <= edition;
  });
}

// The two layout destinations can succeed independently.
type SettingsSave = { shared: boolean; history: boolean };
function recordedSettings(source: Snapshot) {
  return source.state === "active" ? source.saved : source.state === "legacy" ? source.old : undefined;
}

// Check each destination without applying defaults or trying to repair
// the history. Even an unsuccessful lock request can leave both intact.
export function checkSettings(memberId?: string) {
  let shared: string | null = null;
  try { shared = window.localStorage.getItem(layoutKey); } catch { /* Cannot confirm the shared value. */ }
  try {
    const source = snapshot(memberId);
    return { shared, history: source.malformed ? undefined : recordedSettings(source) };
  } catch { return { shared, history: undefined }; }
}

// One instance per mounted practice page. If storage is temporarily unavailable,
// retry just the results of this tab, never old preferences or notification consent.
export function createProgressWriter() {
  const unsaved: LessonResult[] = [];
  let verified = false;
  const history: ProgressHistory = { hasUnsaved: () => unsaved.length > 0 };
  function checkForClear(current?: Snapshot) {
    return history.check?.(current) ?? false;
  }
  function discard() {
    unsaved.length = 0;
  }
  function replay(member: RoomMemberInfo | undefined, source: Snapshot, retry = false) {
    // Even an unreadable v1 must be tracked for a later deletion, but
    // never use it as a source of empty progress or consent.
    if (!identifiable(history, source) ||
        (source.legacy != null && (!source.old || !validResults(source.old)))) return;
    const stored = storedProgress(member?.id, source);
    let progress = restoreProgress({ ...stored }, member);
    if (retry) {
      // Another tab may have chosen a new destination since this visit.
      // Keep its settings on disk even if this view cannot use them.
      progress.notifyTarget = stored.notifyTarget;
      progress.danNotifyTarget = stored.danNotifyTarget;
    }
    // The shared layout is a display preference. Saving another item
    // must not replace the layout recorded in this history.
    progress.layout = stored.layout;
    return replayResults(progress, unsaved);
  }
  function replayResults(progress: Progress, results: LessonResult[]) {
    for (const result of results) {
      const next = applyChange(progress, result);
      // Missing prerequisites or an ineligible review must not turn a
      // successful storage write into the loss of a completed lesson.
      if (next === progress) return;
      progress = next;
    }
    return progress;
  }
  // The list, an explicit refresh and the start button all use this
  // read-only view. A damaged v1 cannot invalidate a readable v2.
  function inspect(member?: RoomMemberInfo, forRetry = false) {
    try {
      const source = snapshot(member?.id);
      if (!identifiable(history, source)) return;
      if (history.check) history.check(source, true);
      if (history.conflict || source.malformed || (source.state === "legacy" && (!source.old || !validResults(source.old)))) return;
      if (!history.check) remember(history, source);
      if (forRetry) {
        if (!canResave(source.state === "legacy" ? source.old : source.saved)) return;
        return replay(member, source, true);
      }
      const stored = restoreProgress(storedProgress(member?.id, source), member);
      return replayResults(stored, unsaved);
    } catch { return undefined; }
  }
  function read(member?: RoomMemberInfo) {
    return inspect(member) ?? unsaved.reduce(applyChange, readProgress(member));
  }
  function canRetry() {
    try { return !!unsaved.length && !!history.check && history.generation != null && !!window.navigator?.locks?.request; }
    catch { return false; }
  }
  async function erase(member: RoomMemberInfo | undefined, currentMember?: () => boolean) {
    const clears = history.clears;
    let unreadable = false;
    let partial = false;
    let unknown = false;
    const saved = await withProgressLock(member?.id, () => {
      if ((currentMember && !currentMember()) || clears !== history.clears) return false;
      let source: Snapshot;
      try { source = snapshot(member?.id); }
      catch { unreadable = true; return false; }
      if (source.malformed || !identifiable(history, source) ||
          (source.state === "legacy" && (!source.old || !validResults(source.old)))) {
        unreadable = true;
        return false;
      }
      if (history.check?.(source, true)) return false;
      if (history.conflict) { unreadable = true; return false; }
      try {
        history.generation = eraseProgress(source, member?.id);
      } catch {
        // A v1 removal can commit before its marker. This tab receives
        // no event for its own removal.
        try {
          const current = snapshot(member?.id);
          unknown = current.malformed;
          // A repeated clear may find the same unremoved record, with
          // no further change to the history generation.
          partial = current.state === "cleared" && !!current.repair;
          checkForClear(current);
        } catch { unknown = true; }
        return false;
      }
      noteClear(history);
      history.historyId = undefined;
      history.companion = false;
      history.legacyOnly = false;
      discard();
      return true;
    });
    if (saved) return "cleared";
    if (unreadable) return "unreadable";
    if (unknown) return "unknown";
    if (partial) return "partial";
    if (clears !== history.clears) return "changed";
    return "failed";
  }
  async function commit(member: RoomMemberInfo | undefined, change: ProgressChange, currentMember?: () => boolean,
    retry = false, settings?: SettingsSave) {
    const clears = history.clears;
    const listening = !!history.check;
    const pendingId = member && startingIds.get(member.id);
    let checked = false;
    function write() {
      if (currentMember && !currentMember()) return false;
      if (clears !== history.clears) return false;
      if (history.conflict) return false;
      // Do not replay private attempts from before an unseen peer clear.
      // On explicit retry, revalidate the visit and require a successful
      // generation check inside the lock, even after a transient read failure.
      if (retry && (!history.check || !unsaved.length || history.generation == null)) return false;
      const source = snapshot(member?.id);
      if (!identifiable(history, source)) return false;
      if (checkForClear(source) || clears !== history.clears) return true;
      // A queued write can outlive the page and its storage listener.
      if (listening && !history.check && wasCleared(history, source)) return true;
      if ((unsaved.length || "lesson" in change) && !canResave(source.state === "legacy" ? source.old : source.saved)) return false;
      // A settings write, like an explicit result retry, must leave
      // preferences for a different notification target untouched.
      const current = replay(member, source, retry || !!settings);
      if (!current) return false;
      const next = applyChange(current, change);
      if ("lesson" in change && next === current) return false;
      checked = true;
      if ("layout" in change && change.layout && !settings?.shared) {
        const shared = saveLayout(change.layout);
        if (settings) settings.shared = shared;
      }
      if (settings?.history) {
        if (!unsaved.length && Object.keys(change).length === 1) return true;
        next.layout = current.layout;
      }
      // A later read or a failed notification preference mirror cannot
      // turn a committed result into an attempt that needs replay.
      let committed = false;
      const saved = saveProgress(next, member?.id, "notifyTarget" in change, pendingId, historyId => {
        committed = true;
        history.companion = true;
        history.historyId = historyId;
      });
      if (committed) return saved || retry || !!settings || "lesson" in change;
      // This tab receives no event for its own writes. Even a failed v2
      // save can have created v1, so its next removal is a new clear.
      const latest = snapshot(member?.id);
      history.companion = latest.legacy != null;
      history.historyId = latest.historyId;
      return saved;
    }
    // Only the storage read/modify/write needs to be serialized across tabs.
    const saved = await withProgressLock(member?.id, write, !!retry);
    if (clears !== history.clears) return true;
    if ("lesson" in change || retry) verified = checked;
    if (saved) discard();
    else if ("lesson" in change) unsaved.push(change);
    return saved;
  }
  function update(member: RoomMemberInfo | undefined, change: ProgressChange | null, currentMember?: () => boolean,
    settings?: SettingsSave) {
    return change ? commit(member, change, currentMember, false, settings) : erase(member, currentMember).then(result => result === "cleared");
  }
  function retry(member: RoomMemberInfo | undefined, current: () => boolean) {
    // An empty patch replays just the results, with no old preference changes.
    return commit(member, {}, current, true);
  }
  // A failed check (including a refused lock) is not a failed write.
  // Verify access separately, without committing the retained result.
  async function verify(member: RoomMemberInfo | undefined, current: () => boolean) {
    verified = await withProgressLock(member?.id, () =>
      current() && canRetry() && !!inspect(member, true) && !!unsaved.length, true);
    return verified;
  }
  return { read, inspect, update, erase, retry, canRetry, verify, verified: () => verified,
    discard, history, checkForClear };
}
