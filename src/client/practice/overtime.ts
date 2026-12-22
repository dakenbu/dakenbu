import { formatAccuracy, practiceMetrics } from "../lib/practice";

export const initialSeconds = 30;
export const initialGoal = 15;

function goalFor(awards: number) {
  return Math.min(30, initialGoal + 5 * Math.floor(awards / 5));
}

export function timeLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + "分" : "") + seconds % 60 + "秒";
}

export function elapsedLabel(ms: number) {
  if (ms < 100) return "0.1秒未満";
  const tenths = Math.floor(ms / 100);
  const minutes = Math.floor(tenths / 600);
  return (minutes ? minutes + "分" : "") + (tenths % 600 / 10).toFixed(1) + "秒";
}

// The game reads seconds synchronously on every deadline check, including
// another key or Escape dispatched before React has rendered the award.
export function createOvertime() {
  let correctKeys = 0;
  let missKeys = 0;
  let hits = 0;
  let misses = 0;
  let doubles = 0;
  let singles = 0;
  let lastAward: { seconds: number; notice: string; until: number } | null = null;
  let announcement = "";
  let revision = 0;
  const goal = () => goalFor(doubles + singles);
  const award = () => Math.max(0, 2 - misses);
  const seconds = () => 2 * doubles + singles;

  function announce(text: string) {
    announcement = text;
    revision++;
  }

  function record(accepted: boolean, elapsedMs: number) {
    if (!accepted) {
      missKeys++;
      misses++;
      if (misses === 1) announce(`あと${goal() - hits}打で＋1秒`);
      if (misses === 2) announce("この区間は延長なし");
      return false;
    }
    correctKeys++;
    const target = goal();
    if (++hits < target) return false;

    const earned = award();
    hits = misses = 0;
    if (!earned) {
      lastAward = null;
      announce(`仕切り直し。あと${target}打で＋2秒`);
      return false;
    }
    if (earned === 2) doubles++;
    else singles++;
    const notice = `獲得 ＋${earned}秒` + (goal() > target ? `　次は${goal()}打` : "");
    lastAward = { seconds: earned, notice, until: elapsedMs + 800 };
    announce(notice);
    return true;
  }

  function progress(elapsedMs: number) {
    const target = goal();
    const possible = award();
    const recent = lastAward && elapsedMs < lastAward.until ? lastAward : null;
    return {
      hits, goal: target, seconds: seconds(), award: possible,
      hint: `あと${target - hits}打で` + (possible ? `＋${possible}秒` : "仕切り直し"),
      notice: recent?.notice ?? "", earned: recent?.seconds ?? 0,
      announcement, revision,
    };
  }

  function finish(durationMs: number, complete: boolean) {
    const { accuracy, score } = practiceMetrics(correctKeys, missKeys, durationMs);
    const remaining = goal() - hits;
    let hint = "";
    if (!correctKeys) hint = "半角英字で、最初のお題からもう一度";
    else if (complete && remaining <= 5 && award()) hint = `あと${remaining}打で＋${award()}秒でした`;
    // When the last key closed a failed interval the next one is still empty.
    else if (complete && !seconds() && (!award() || (!hits && !misses))) hint = "次は15打でミス1回以内を狙おう";
    return {
      durationMs, complete, correctKeys, missKeys, doubles, singles, extraSeconds: seconds(),
      accuracy: formatAccuracy(accuracy), score, hint, eligible: complete && correctKeys >= initialGoal,
    };
  }

  return {
    get seconds() { return seconds(); },
    record, progress, finish,
  };
}

export type OvertimeReport = ReturnType<ReturnType<typeof createOvertime>["finish"]>;
