import { first, lessons, stages, type Lesson } from "./lessons";
import { stageLabel } from "./plan";
import { completedEdition, lockedBy, nextStep, type Progress } from "./progress";

export type Entry = "resume" | "list" | "notice" | "next";
// One document has one immutable course. IDs suffice until the required reload.
export type Selection = { id: Lesson; review?: Lesson[] };

export function updates(p: Progress, notice = false) {
  return stages.filter(s => !lockedBy(p, s)).flatMap(s => s.lessons
    .filter(({ id, revision }) => {
      const done = completedEdition(p, id);
      return done && done < revision && (!notice || p.revisions?.[id]?.dismissed !== revision);
    }).map(item => item.id));
}

export function nextLesson(p: Progress, { id, review }: Selection) {
  return review ? updates(p).find(item => review.includes(item)) : nextStep(p, id);
}

export function updateLabel(items: Lesson[]) {
  const selected = [...new Set(items.map(id => lessons[id].stage))];
  const ranges: string[] = [];
  for (let i = 0; i < selected.length; i++) {
    const first = selected[i];
    while (i + 1 < selected.length &&
      ((selected[i].grade && selected[i + 1].grade === selected[i].grade! - 1) ||
       (selected[i].dan && selected[i + 1].dan === selected[i].dan! + 1))) i++;
    ranges.push(first === selected[i] ? stageLabel(first) : stageLabel(first) + "〜" + stageLabel(selected[i]));
  }
  return `${ranges.join("・")}の${items.length}課題を更新しました`;
}

// Validate the button the user actually saw. Never substitute a different lesson.
// No review means normal progress. An empty queue means a single optional review.
export function choose(shown: Progress, current: Progress, id: Lesson, entry: Entry | undefined, from: Selection | null):
  { review?: Lesson[] } | undefined {
  if (lockedBy(current, lessons[id].stage)) return;
  if (entry === "resume" && (current.resume ?? first) !== id) return;
  if (entry === "next" && (!from || nextLesson(current, from) !== id)) return;

  const done = current.completed.includes(id);
  if (entry === "list" && shown.completed.includes(id) !== done) return;
  const notice = entry === "notice";
  const queue = from?.review ?? (notice || (entry === "list" && done) ? updates(shown, notice) : undefined);
  if (!queue) return {};
  if (!done) return;

  const available = updates(current, notice);
  if (!from?.review) {
    if (queue.includes(id) !== available.includes(id)) return;
    if (!queue.includes(id)) return { review: [] };
  }
  return { review: queue.filter(item => item !== id && available.includes(item)) };
}
