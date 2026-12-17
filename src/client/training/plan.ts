import type { TrainingCourse } from "../../shared/training-course";
import { physicalKey } from "../../shared/training-keyboard";

export type Stage = TrainingCourse[number];
export type Lesson = string;
type Exam = NonNullable<Stage["exam"]>;
export interface Activity {
  id: Lesson;
  title: string;
  stage: Stage;
  keys: string;
  practice?: Stage["lessons"][number];
  exam?: Exam;
  next?: Lesson;
  alternative?: Lesson;
  finalExam?: Lesson;
}

export function makePlan(stages: TrainingCourse) {
  const activities: Record<Lesson, Activity> = Object.create(null);
  const exams: Activity[] = [];
  for (const [index, stage] of stages.entries()) {
    const { lessons, exam } = stage;
    const following = stages[index + 1];
    const next = following?.lessons[0].id;
    const alternative = following?.branch
      ? stages.slice(index + 2).find(s => !s.branch)?.lessons[0].id : undefined;
    for (const [i, lesson] of lessons.entries()) {
      const { id, title, keys } = lesson;
      const within = lessons[i + 1]?.id;
      activities[id] = {
        id, title, keys, stage, practice: lesson, next: within ?? next,
        alternative: within ? undefined : alternative,
        finalExam: within ? undefined : exam?.id,
      };
    }
    if (exam) {
      const activity = {
        id: exam.id, title: `${stage.grade}級の力だめし`, stage, keys: exam.keys, exam, next, alternative,
      };
      exams.push(activity);
      activities[exam.id] = activity;
    }
  }
  const ranked = exams.sort((a, b) => a.stage.grade! - b.stage.grade!);
  return { activities, ranked, first: stages[0].lessons[0].id };
}

// Rotate which keys receive the remainder, separately for each hand. Every
// configured key appears at least once, even in the shortest valid exam.
export function makeExamDraw() {
  const history = new Map<Lesson, { draw: string; round: number }>();
  return (exam: Exam) => {
    const last = history.get(exam.id);
    const round = last?.round ?? 0;
    const count = exam.length / 2;
    const halves = [false, true].map(right => {
      const keys = [...exam.keys].filter(k => physicalKey(k, "jis").right === right);
      return Array.from({ length: count }, (_, i) => keys[(round + i) % keys.length]);
    });
    const alternating = halves[0].flatMap((k, i) => [k, halves[1][i]]);
    const keys = [...alternating];
    let draw = "";
    for (let attempt = 0; attempt < 32; attempt++) {
      for (let i = keys.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [keys[i], keys[j]] = [keys[j], keys[i]];
      }
      draw = keys.join("");
      if (draw !== last?.draw && !/(.)\1\1/.test(draw)) break;
      if (attempt === 31) {
        draw = alternating.join("");
        if (draw === last?.draw) draw = draw.slice(1) + draw[0];
      }
    }
    history.set(exam.id, { draw, round: round + 1 });
    return draw.match(/.{1,5}/g)!;
  };
}
