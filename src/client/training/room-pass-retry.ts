import type { RoomMemberInfo, TrainingPass } from "../../shared/types";
import { passesExam } from "../../shared/training-rank";
import { lessons, stages } from "./lessons";
import { retryHistory, type Pass, type Progress, type ProgressHistory } from "./progress";
import { retryKey } from "./retry-storage";

// Keep the course order, including when several grades were completed offline.
export const examIds = stages.flatMap(stage => stage.exam ? [stage.exam.id] : []);

export function missingPrerequisite(examId: string, known: ReadonlyMap<string, boolean>) {
  if (known.has(examId)) return;
  const previous = examIds.slice(0, examIds.indexOf(examId)).filter(id => !lessons[id].stage.branch).at(-1);
  if (previous && !known.has(previous)) return previous;
}

// A solo pass covers both cases. Never replace it with a guided review.
export function coversPass(stored: boolean | undefined, guided: boolean) {
  return stored === false || (stored === true && guided);
}

export function keepRetry(memberId: string, pass: TrainingPass, observed?: ProgressHistory) {
  const { examId, correctKeys, missKeys, guided, notifyTarget } = pass;
  try {
    // A concurrent clear between checking the page and writing this retry
    // must not turn an earlier result into an attempt in the new history.
    const history = retryHistory(memberId, observed);
    if (!history) return;
    const key = retryKey(memberId, examId);
    // A failed read must not let a guided run replace an unseen solo pass.
    if (guided) {
      const previous = window.sessionStorage.getItem(key);
      if (previous) {
        const saved = JSON.parse(previous);
        if (saved?.guided === false && saved.generation === history.generation && saved.historyId === history.historyId &&
          passesExam(lessons[examId].exam!, saved.correctKeys, saved.missKeys, false)) return;
      }
    }
    const raw = JSON.stringify({ correctKeys, missKeys, guided, notifyTarget, ...history });
    window.sessionStorage.setItem(key, raw);
    return raw;
  } catch { /* The in-memory retry button still works without storage. */ }
}

export function forgetRetry(memberId: string, examId: string, expected?: string) {
  try {
    const key = retryKey(memberId, examId);
    if (expected !== undefined && window.sessionStorage.getItem(key) !== expected) return;
    window.sessionStorage.removeItem(key);
  } catch { /* Storage is optional. */ }
}

export interface UnsavedPass {
  status: "error";
  error?: string;
  retry?: TrainingPass;
  // Only a score restored from this tab needs revalidation before a retry.
  stored?: string;
  unreadable?: boolean;
  solo?: boolean;
}

export function readRetry(memberId: string, examId: string, marks: Pass[], observed?: ProgressHistory, known?: boolean): UnsavedPass {
  const solo = marks.includes("solo");
  let raw;
  try {
    raw = window.sessionStorage.getItem(retryKey(memberId, examId));
  } catch { return { status: "error", unreadable: true, solo }; }
  const missing = { status: "error" } as const;
  if (raw === null) return missing;
  const history = retryHistory(memberId, observed);
  if (!history) return { status: "error", unreadable: true, solo };
  try {
    const saved = JSON.parse(raw);
    if (saved.generation !== history.generation || saved.historyId !== history.historyId) return missing;
    const exam = lessons[examId].exam!;
    // A previous solo pass and a new guided pass can both be in the history.
    const { guided } = saved;
    if (typeof guided !== "boolean" || !marks.includes(guided ? "guided" : "solo") || coversPass(known, guided) ||
        !passesExam(exam, saved.correctKeys, saved.missKeys, guided)) return missing;
    return { status: "error", stored: raw, retry: {
      examId, guided, correctKeys: saved.correctKeys, missKeys: saved.missKeys,
      notifyTarget: typeof saved.notifyTarget === "string" ? saved.notifyTarget : undefined,
    } };
  } catch { return { status: "error", unreadable: true, solo }; }
}

export function unsavedPasses(member: RoomMemberInfo, progress: Progress, observed?: ProgressHistory) {
  const records: Record<string, UnsavedPass> = {};
  for (const examId of examIds) {
    const marks = progress.exams[examId];
    if (!marks?.length) continue;
    const guided = !marks.includes("solo");
    const saved = member.training.passes.find(p => p.examId === examId);
    if (coversPass(saved?.guided, guided)) continue;
    // Old browser history stores only the pass flag. Do not invent a score for it.
    records[examId] = readRetry(member.id, examId, marks, observed, saved?.guided);
  }
  return records;
}
