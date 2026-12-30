import { useLayoutEffect, useRef } from "react";
import course from "virtual:kana-training";
import { reviewTarget } from "../../../shared/kana-training";
import { missHint } from "./Guide";
import { StartButton, type RequestStart } from "./Controls";
import { stampName, taskName } from "./List";
import { optional, remaining, resumeTask, type Entry, type Progress } from "./progress";
import type { KanaRun } from "./run";

export function Summary({ run, progress, start, exit, reload, cheer }: {
  run: KanaRun;
  progress: Progress;
  start: RequestStart;
  exit: () => void;
  reload: boolean;
  cheer?: string;
}) {
  const { task, firstMiss, plan } = run;
  const result = run.result();
  const exam = task.kind === "exam" ? task : undefined;
  const stamp = result?.stamp;
  const review = exam && firstMiss && result && !stamp ? reviewTarget(course, exam, firstMiss.character) : undefined;
  const repeat = optional(plan.entry);
  const resume = resumeTask(course, progress);
  const next: Entry | undefined = repeat ? remaining(plan.entry, progress)
    : resume && resume !== task && (!exam || stamp) ? { task: resume, from: "resume" } : undefined;
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus({ preventScroll: true }), []);
  return <section className="drill-sheet text-center">
    <p className="text-sm font-bold text-ink-muted">{taskName(task)}</p>
    <h2 className="my-4 text-2xl font-bold text-pine" tabIndex={-1} ref={title}>
      {!result ? "打数を確認できませんでした" : exam ? stamp ? "合格" : "不合格" : repeat ? "復習完了" : "練習済み"}
    </h2>
    {!result ? <p>記録は付きません。もう一度やり直してください。</p> : <>
      {cheer && <p className="my-2 font-bold text-pine">{cheer}</p>}
      <dl className="kana-score">
        <div><dt>正打数</dt><dd>{run.correct}</dd></div>
        <div><dt>ミス数</dt><dd>{run.misses}</dd></div>
        <div><dt>正確率</dt><dd>{result.accuracy.toFixed(1)}%</dd></div>
      </dl>
      {exam && <div className="text-sm leading-7">
        <p>合格ライン　正確率 {plan.threshold! / 10}% 以上　{stampName(run.guided ? "guided" : "solo")}</p>
        <p>参考速度　{result.speed === null ? "参考値なし" : result.speed.toFixed(2) + " 打／秒"}</p>
      </div>}
      {exam && !stamp && firstMiss && <aside className="my-5 bg-paper-sub p-4 text-left text-sm leading-7">
        <h3 className="font-bold">最初に間違えたところ</h3>
        <p>{missHint(firstMiss)}</p>
        {review && <StartButton className="drill-link mt-2" start={start} disabled={reload}
          entry={{ task: review, from: "mistake" }}>{review.title}を復習する</StartButton>}
      </aside>}
      {stamp && exam?.stage === course.length - 1 && <p className="mt-3 font-bold text-pine">五段合格　コース完了</p>}
    </>}
    <div className="mt-6 flex flex-wrap items-center justify-center gap-4 text-sm">
      {next && result && <StartButton start={start} entry={next} disabled={reload}>
        <span>{repeat ? "次のお題を復習する" : "次へ"}</span><span>{taskName(next.task)}</span>
      </StartButton>}
      <StartButton start={start} entry={!result ? plan.entry : repeat ? { task, from: "repeatReview" } : { task, from: "retry" }}
        disabled={reload || (!!result && repeat && task.kind === "lesson" && progress.completed[task.id]?.revision !== task.revision)}
        className="action-link"><span>{exam ? "もう一度受ける" : "もう一度"}</span></StartButton>
      <button type="button" className="action-link" onClick={exit}><span>練習一覧へ</span></button>
    </div>
  </section>;
}
