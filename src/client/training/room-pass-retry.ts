import type { RoomMemberInfo, TrainingPass } from "../../shared/types";
import { lessons, stages } from "./lessons";
import type { Progress } from "./progress";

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

const keyFor = (memberId: string, examId: string) => `dakenbu_training_retry:${memberId}:${examId}`;

export function keepRetry(memberId: string, pass: TrainingPass) {
  const { examId, correctKeys, missKeys, guided, notifyTarget } = pass;
  try {
    window.sessionStorage.setItem(keyFor(memberId, examId), JSON.stringify({ correctKeys, missKeys, guided, notifyTarget }));
  } catch { /* The in-memory retry button still works without storage. */ }
}

export function forgetRetry(memberId: string, examId: string) {
  try {
    window.sessionStorage.removeItem(keyFor(memberId, examId));
  } catch { /* Storage is optional. */ }
}

function readRetry(memberId: string, examId: string, guided: boolean): TrainingPass | undefined {
  try {
    const raw = window.sessionStorage.getItem(keyFor(memberId, examId));
    if (!raw) return;
    const saved = JSON.parse(raw);
    const exam = lessons[examId].exam!;
    if (saved.guided !== guided || saved.correctKeys !== exam.length ||
        !Number.isSafeInteger(saved.missKeys) || saved.missKeys < 0 ||
        100 * exam.length / (exam.length + saved.missKeys) < exam.threshold) return;
    return { examId, guided, correctKeys: saved.correctKeys, missKeys: saved.missKeys,
      notifyTarget: typeof saved.notifyTarget === "string" ? saved.notifyTarget : undefined };
  } catch { return; }
}

export interface UnsavedPass {
  status: "error";
  error?: string;
  retry?: TrainingPass;
}

export function unsavedPasses(member: RoomMemberInfo, progress: Progress) {
  const records: Record<string, UnsavedPass> = {};
  for (const examId of examIds) {
    const marks = progress.exams[examId];
    if (!marks?.length) continue;
    const guided = !marks.includes("solo");
    const saved = member.training.passes.find(p => p.examId === examId);
    if (coversPass(saved?.guided, guided)) continue;
    // Old browser history stores only the pass flag. Do not invent a score for it.
    records[examId] = { status: "error", retry: readRetry(member.id, examId, guided) };
  }
  return records;
}
