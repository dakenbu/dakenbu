import type { Course, KanaTask, Lesson } from "../../../shared/kana-training";

export type Stamp = "guided" | "solo";
export interface Preferences {
  guide: boolean;
  cheer: boolean;
}
export interface Progress extends Preferences {
  generation: number;
  completed: Record<string, { revision: number; misses: number }>;
  exams: Record<string, Stamp[]>;
  dismissed: Record<string, number>;
  resume: string | null;
  // Concurrency markers, never times, scores or attempt histories.
  resumeEpoch?: number;
  editionEpoch?: Record<string, number>;
  updateBounds?: Bounds;
  noticeBounds?: Bounds;
}

export function initialProgress(generation = 0): Progress {
  return { generation, completed: {}, exams: {}, resume: null, guide: true, cheer: false, dismissed: {} };
}

export function storageKey(memberId?: string) {
  return "dakenbu_training_jis_kana_v1" + (memberId ? ":" + memberId : "");
}

const id = (value: unknown) => typeof value === "string" && /^jk-[a-z0-9-]+$/.test(value);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown) => count(value) && value !== 0;
function entries<T>(object: Record<string, T>, valid: (value: T) => boolean) {
  return object && typeof object === "object" && !Array.isArray(object) &&
    Object.entries(object).every(([k, v]) => id(k) && valid(v));
}

// Keep unknown task IDs: a newer tab may have appended lessons.
export function parseProgress(raw: string | null): Progress {
  if (raw === null) return initialProgress();
  const p: Progress = JSON.parse(raw);
  if (p && count(p.generation) && typeof p.guide === "boolean" && typeof p.cheer === "boolean" &&
      (p.resumeEpoch === undefined || positive(p.resumeEpoch)) &&
      (p.editionEpoch === undefined || entries(p.editionEpoch, positive)) &&
      (p.updateBounds === undefined || validBounds(p.updateBounds)) &&
      (p.noticeBounds === undefined || validBounds(p.noticeBounds)) &&
      (p.resume === null || id(p.resume)) && entries(p.completed, v => v && positive(v.revision) && count(v.misses)) &&
      entries(p.exams, stamps => Array.isArray(stamps) && stamps.length > 0 &&
        new Set(stamps).size === stamps.length && stamps.every(s => s === "guided" || s === "solo")) &&
      entries(p.dismissed, positive)) return p;
  throw new Error("かな入力の記録を読めません");
}

export function passed(course: Course, p: Progress, stage: number) {
  return stage === 0 ? !!p.completed[course[0].lessons[0].id] : !!p.exams[course[stage].exam!.id]?.length;
}

// The index of the first open stage without a pass. A completed course
// returns course.length, so no completed stage can become a resume target.
export function frontier(course: Course, p: Progress) {
  const stage = course.findIndex((_, i) => !passed(course, p, i));
  return stage < 0 ? course.length : stage;
}

export function resumeTask(course: Course, p: Progress): KanaTask | undefined {
  const stage = course[frontier(course, p)];
  if (!stage) return;
  if (stage.exam?.id === p.resume) return stage.exam;
  return stage.lessons.find(t => t.id === p.resume) ?? stage.lessons[0];
}

export function updated(p: Progress, lesson: Lesson) {
  return p.completed[lesson.id]?.revision < lesson.revision;
}

export function updates(course: Course, p: Progress, noticesOnly = false) {
  return course.slice(0, frontier(course, p) + 1).flatMap(s => s.lessons)
    .filter(t => updated(p, t) && (!noticesOnly || (p.dismissed[t.id] ?? 0) < t.revision));
}

export type Entry =
  | { task: KanaTask; from: "resume" | "new" | "retry" | "exam" | "review" | "mistake" | "repeatReview" }
  | { task: Lesson; from: "notice" | "updates" | "remaining"; targets: Lesson[] };

export function optional(entry: Entry) {
  return "targets" in entry || entry.from === "review" || entry.from === "mistake" || entry.from === "repeatReview";
}

export function remaining(entry: Entry, p: Progress): Entry | undefined {
  if (!("targets" in entry)) return;
  // Only permanently remove the lessons finished in this series. Another
  // tab can write an older edition back before the next start is confirmed.
  const targets = entry.targets.filter(t => t.id !== entry.task.id);
  const task = targets.find(t => updated(p, t));
  if (task) return { from: "remaining", task, targets };
}

export function selectable(course: Course, p: Progress, entry: Entry) {
  const { task, from } = entry;
  if (task.stage > frontier(course, p)) return false;
  const stage = course[task.stage];
  if (task.kind === "exam" ? stage.exam !== task : !stage.lessons.includes(task)) return false;
  const done = p.completed[task.id];
  switch (from) {
    case "resume": return resumeTask(course, p) === task;
    case "new": return task.kind === "lesson" && !done;
    case "exam": return task.kind === "exam";
    case "retry": return true;
    case "review": return task.kind === "lesson" && !!done && !updated(p, task);
    case "mistake": return task.kind === "lesson";
    case "repeatReview": return task.kind === "lesson" && done?.revision === task.revision;
    case "notice": return updates(course, p, true)[0] === task;
    case "updates":
    case "remaining": {
      const current = updates(course, p).filter(t => entry.targets.includes(t));
      return from === "updates" ? current.includes(entry.task) : current[0] === task;
    }
  }
}

// A completion at v (or a dismissal through v for notices) hides an
// update in editions <= v. Changing that bound from 1 to 3 affects
// clients at v2 and v3 only. Record the two endpoints of the range so a
// large gap between editions takes constant work and an A→B→A is visible.
// The sums identify changes in eligibility, never individual attempts.
type Bounds = Record<string, Record<string, number>>;
function validBounds(bounds: Bounds) {
  return entries(bounds, marks => !!marks && typeof marks === "object" && !Array.isArray(marks) &&
    Object.entries(marks).every(([k, n]) => positive(+k) && String(+k) === k && Number.isSafeInteger(n)));
}

function mark(bounds: Bounds | undefined, id: string, a: number, b: number) {
  if (a === b) return bounds;
  const marks = { ...bounds?.[id] };
  const lo = Math.min(a, b), hi = Math.max(a, b);
  marks[lo] = ((marks[lo] ?? 0) + 1) | 0;
  marks[hi] = ((marks[hi] ?? 0) - 1) | 0;
  if (!marks[lo]) delete marks[lo];
  if (!marks[hi]) delete marks[hi];
  return { ...bounds, [id]: marks };
}

function crossing(bounds: Bounds | undefined, t: Lesson) {
  let result = 0;
  for (const [v, change] of Object.entries(bounds?.[t.id] ?? {})) {
    if (+v < t.revision) result = (result + change) | 0;
  }
  return result;
}

function noticeBound(p: Progress, id: string) {
  return Math.max(p.completed[id].revision, p.dismissed[id] ?? 0);
}

// A → B → A between a click and a version response must not revive
// the request, even if both storage events are still queued. Only track
// the fields that can change the destination of this particular button.
export function entryChanged(course: Course, entry: Entry, before: Progress, now: Progress) {
  const { task, from } = entry;
  if (from === "resume") return before.resumeEpoch !== now.resumeEpoch;
  if (task.kind !== "lesson" || from === "new" || from === "retry" || from === "mistake") return false;
  if (from === "review" && task.revision === 1) return false;
  if (from === "repeatReview") return before.editionEpoch?.[task.id] !== now.editionEpoch?.[task.id];
  const bounds = from === "notice" ? "noticeBounds" : "updateBounds";
  const changed = (t: Lesson) => crossing(before[bounds], t) !== crossing(now[bounds], t);
  if (changed(task)) return true;
  if (from !== "notice" && from !== "remaining") return false;
  // An earlier lesson can become the first item; later additions cannot.
  const ordered = from === "notice" ? course.flatMap(s => s.lessons) : entry.targets;
  for (const t of ordered) {
    if (t === task) break;
    if (t.revision <= 1) continue;
    if (changed(t)) return true;
  }
  return false;
}

export type Change =
  | { type: "settings"; patch: Partial<Preferences> }
  | { type: "dismiss"; tasks: Lesson[] }
  | { type: "start"; entry: Entry }
  | { type: "finish"; entry: Entry; misses: number; stamp?: Stamp };

const advance = (n = 0) => n === Number.MAX_SAFE_INTEGER ? 1 : n + 1;

export function applyChange(course: Course, saved: Progress, change: Change): Progress {
  const p = apply(course, saved, change);
  if (resumeTask(course, p) !== resumeTask(course, saved)) p.resumeEpoch = advance(saved.resumeEpoch);
  if (change.type === "finish") {
    const id = change.entry.task.id;
    if (saved.completed[id] && saved.completed[id].revision !== p.completed[id].revision) {
      p.editionEpoch = { ...saved.editionEpoch, [id]: advance(saved.editionEpoch?.[id]) };
      p.updateBounds = mark(saved.updateBounds, id, saved.completed[id].revision, p.completed[id].revision);
      p.noticeBounds = mark(saved.noticeBounds, id, noticeBound(saved, id), noticeBound(p, id));
    }
  } else if (change.type === "dismiss") {
    for (const { id } of change.tasks) {
      if (saved.completed[id] && p.dismissed[id] !== saved.dismissed[id])
        p.noticeBounds = mark(p.noticeBounds, id, noticeBound(saved, id), noticeBound(p, id));
    }
  }
  return p;
}

function apply(course: Course, saved: Progress, change: Change): Progress {
  const p = { ...saved };
  if (change.type === "settings") return { ...p, ...change.patch };
  if (change.type === "dismiss") {
    p.dismissed = { ...p.dismissed };
    for (const { id, revision } of change.tasks) {
      if (p.completed[id]?.revision < revision) p.dismissed[id] = Math.max(p.dismissed[id] ?? 0, revision);
    }
    return p;
  }

  const { entry } = change;
  const { task } = entry;
  const { id, stage } = task;
  // Decide against the latest locked record, before this operation changes
  // its pass status. An older tab cannot roll back another tab's promotion.
  const advancing = !optional(entry) && stage === frontier(course, saved);
  if (change.type === "start") {
    if (advancing) p.resume = id;
    return p;
  }

  if (task.kind === "lesson") {
    p.completed = { ...p.completed, [id]: { revision: task.revision, misses: change.misses } };
    if (p.dismissed[id] <= task.revision) {
      p.dismissed = { ...p.dismissed };
      delete p.dismissed[id];
    }
    if (advancing) {
      const s = course[stage];
      p.resume = stage === 0 ? course[1].lessons[0].id
        : s.lessons[s.lessons.findIndex(t => t.id === id) + 1]?.id ?? s.exam!.id;
    }
  } else {
    if (change.stamp) {
      const stamps = new Set(p.exams[id]);
      stamps.add(change.stamp);
      p.exams = { ...p.exams, [id]: [...stamps] };
    }
    if (advancing) p.resume = change.stamp ? course[stage + 1]?.lessons[0].id ?? null : id;
  }
  return p;
}
