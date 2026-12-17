import type { Layout } from "../../shared/training-keyboard";
import type { RoomMemberInfo } from "../../shared/types";
import { voices } from "./cheer-voices";
import { lessons, ranked, stages, type Lesson } from "./lessons";
import type { Stage } from "./plan";

export type Pass = "guided" | "solo";
export interface Progress {
  guide: boolean;
  cheer: boolean;
  cheerVoice: string | null;
  lastMisses: Partial<Record<Lesson, number>>;
  layout: Layout;
  notifyTarget?: string;
  resume: Lesson | null;
  completed: Lesson[];
  exams: Record<Lesson, Pass[] | null>;
}
export function fresh(): Progress {
  return { guide: true, cheer: false, cheerVoice: null, lastMisses: {}, layout: "jis", resume: null, completed: [],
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
  const next = { ...p };
  if (item.exam) {
    const marks = p.exams[id] ?? [];
    const updated = pass && !marks.includes(pass) ? [...marks, pass] : marks;
    next.exams = { ...p.exams, [id]: updated };
  } else if (!p.completed.includes(id)) next.completed = [...p.completed, id];
  return { ...next, resume: nextStep(next, id) ?? item.stage.lessons[0].id };
}

const storageKey = "dakenbu_training_v1";
const keyFor = (memberId?: string) => memberId ? storageKey + ":" + memberId : storageKey;
const layoutKey = "dakenbu_training_layout";

export function saveLayout(layout: Layout) {
  try {
    window.localStorage.setItem(layoutKey, layout);
  } catch { /* The current screen still uses the selected layout. */ }
}

export function listenForProgress(memberId: string | undefined, sync: (cleared: boolean) => void) {
  const changed = (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    if (event.key !== null && event.key !== keyFor(memberId)) return;
    sync(event.key === null || event.newValue === null);
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}

// Keep the current exercise's controls stable. In particular, turning on the
// guide elsewhere must not silently turn an unassisted attempt into a guided one.
export function syncHistory(current: Progress, saved: Progress): Progress {
  const { completed, exams, lastMisses, resume } = saved;
  return { ...current, completed, exams, lastMisses, resume,
    notifyTarget: current.notifyTarget === saved.notifyTarget ? current.notifyTarget : undefined };
}

function readLocalProgress(memberId?: string, raw?: string | null): Progress {
  try {
    if (raw === undefined) raw = window.localStorage.getItem(keyFor(memberId));
    if (raw) {
      const p = JSON.parse(raw);
      if (typeof p.guide !== "boolean" || (p.resume !== null && (typeof p.resume !== "string" || !lessons[p.resume])) ||
          !Array.isArray(p.completed) || !p.exams || typeof p.exams !== "object" || Array.isArray(p.exams)) return fresh();
      const progress = fresh();
      progress.guide = p.guide;
      progress.cheer = p.cheer === true;
      progress.cheerVoice = voices.find(voice => voice.id === p.cheerVoice)?.id ?? null;
      for (const id of Object.keys(lessons)) {
        const count = p.lastMisses?.[id];
        if (Number.isSafeInteger(count) && count >= 0) progress.lastMisses[id] = count;
      }
      progress.resume = p.resume;
      progress.layout = p.layout === "us" ? "us" : "jis";
      if (memberId && typeof p.notifyTarget === "string") progress.notifyTarget = p.notifyTarget;
      progress.completed = p.completed.filter((id: unknown) => typeof id === "string" && lessons[id]?.practice);
      for (const { id } of ranked) {
        const marks = p.exams[id];
        if (Array.isArray(marks) && marks.every(m => m === "guided" || m === "solo")) progress.exams[id] = marks;
      }
      // The original version saved the last exercise as its own review shortcut.
      const item = progress.resume && lessons[progress.resume];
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
  } catch { /* Private browsing or corrupt data. */ }
  return fresh();
}

export function readProgress(member?: RoomMemberInfo, raw?: string | null): Progress {
  const progress = readLocalProgress(member?.id, raw);
  try {
    const layout = window.localStorage.getItem(layoutKey);
    if (layout === "jis" || layout === "us") progress.layout = layout;
    else if (member) progress.layout = readLocalProgress().layout;
  } catch { /* Storage is optional. */ }
  if (!member) return progress;
  if (progress.notifyTarget !== member.training.notification?.target) delete progress.notifyTarget;

  // A room can restore passes, never private exercises or another member's history.
  const previous = bestPass(progress.exams);
  for (const { examId, guided } of member.training.passes) {
    if (!lessons[examId]?.exam) continue;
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

export function saveProgress(p: Progress | null, memberId?: string) {
  try {
    if (p) window.localStorage.setItem(keyFor(memberId), JSON.stringify(p));
    else window.localStorage.removeItem(keyFor(memberId));
    return true;
  } catch {
    return false;
  }
}

// A tab contributes only the action it just performed, never its snapshot of
// the other lessons. Replaying finish also preserves both kinds of pass.
type LessonResult = { lesson: Lesson; pass: Pass | null; misses: number };
export type ProgressChange =
  | Partial<Pick<Progress, "guide" | "cheer" | "cheerVoice" | "layout" | "notifyTarget" | "resume">>
  | LessonResult;

export function applyChange(p: Progress, change: ProgressChange): Progress {
  if (!("lesson" in change)) return { ...p, ...change };
  const { lesson, pass, misses } = change;
  const next = finish(p, lesson, pass);
  if (next === p) return p;
  return { ...next, lastMisses: { ...p.lastMisses, [lesson]: misses } };
}

// One instance per mounted practice page. If storage is temporarily unavailable,
// retry just the results of this tab, never old preferences or notification consent.
export function createProgressWriter() {
  const unsaved: LessonResult[] = [];
  function discard() {
    unsaved.length = 0;
  }
  function read(member?: RoomMemberInfo, raw?: string | null) {
    return unsaved.reduce(applyChange, readProgress(member, raw));
  }
  async function update(member: RoomMemberInfo | undefined, change: ProgressChange | null) {
    const key = keyFor(member?.id);
    function write() {
      if (!change) return saveProgress(null, member?.id);
      // A failed read must not be mistaken for an empty history.
      const current = read(member, window.localStorage.getItem(key));
      if ("layout" in change && change.layout) saveLayout(change.layout);
      return saveProgress(applyChange(current, change), member?.id);
    }
    // Only the storage read/modify/write needs to be serialized across tabs.
    let saved = false;
    try {
      saved = window.navigator?.locks ? await window.navigator.locks.request(key, write) : write();
    } catch { /* Access to locks or local storage may be denied. */ }
    if (saved) discard();
    else if (change && "lesson" in change) unsaved.push(change);
    return saved;
  }
  return { read, update, discard };
}
