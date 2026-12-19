import type { RoomTraining } from "./types";

export const danNames = ["初段", "二段", "三段", "四段", "五段"] as const;

export interface TrainingRank {
  grade?: number;
  dan?: number;
}

export function rankName({ grade, dan }: TrainingRank) {
  return dan ? danNames[dan - 1] : grade ? `${grade}級` : "";
}

type Best = Pick<RoomTraining, "bestGrade" | "bestDan">;

export function includeRank(best: Best, { grade, dan }: TrainingRank): Best {
  const bestGrade = grade ? Math.min(best.bestGrade ?? grade, grade) : best.bestGrade;
  const bestDan = dan ? Math.max(best.bestDan ?? 0, dan) : best.bestDan;
  return bestDan ? { bestGrade, bestDan } : { bestGrade };
}

// The build emits only these rules for the Worker. Count ranges preserve
// alternate spellings, including gaps, without sending typed text to the API.
export interface ExamRule extends TrainingRank {
  id: string;
  branch: boolean;
  threshold: number;
  counts: { min: number; max: number }[];
}

export function passesExam(exam: ExamRule, correct: number, misses: number, guided: boolean) {
  return !(exam.dan && guided) && Number.isSafeInteger(correct) && Number.isSafeInteger(misses) && misses >= 0
    && exam.counts.some(({ min, max }) => correct >= min && correct <= max)
    && 100 * correct / (correct + misses) >= exam.threshold;
}
