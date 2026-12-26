import { useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, LockKeyhole } from "lucide-react";
import course from "virtual:kana-training";
import { guideLocked, type Exam, type KanaTask } from "../../../shared/kana-training";
import { scrollWithinPage } from "../../lib/page-scroll";
import { KeyCheck, blanks, spoken } from "./Guide";
import { Settings, StartButton, type RequestStart, type SaveSettings } from "./Controls";
import { frontier, resumeTask, updated, updates, type Change, type Entry, type Progress, type Stamp } from "./progress";
import type { Plan } from "./run";

export const stampName = (stamp: Stamp) => stamp === "solo" ? "ガイドなし" : "ガイドあり";
export function Rank({ progress }: { progress: Progress }) {
  const stage = course[frontier(course, progress) - 1];
  if (!stage?.exam) return null;
  const stamps = progress.exams[stage.exam.id];
  return <strong className="text-sm text-pine">かな入力　{stage.label}（{stampName(stamps.includes("solo") ? "solo" : "guided")}）</strong>;
}

export function taskName(task: KanaTask) {
  return course[task.stage].label + "　" + task.title;
}

function examLabel(exam: Exam) {
  return exam.hits + "打　正確率 " + exam.threshold / 10 + "% 以上" + (guideLocked(exam) ? "　ガイドなし" : "");
}

interface Props {
  progress: Progress;
  save: SaveSettings;
  store: (op: Change) => void;
  stopped: boolean;
  start: RequestStart;
  preview?: Plan;
  showPreview: (exam?: Exam) => void;
  reload: boolean;
  clearing: boolean;
  clear: () => void;
  canClear: boolean;
}

export function List({ progress, save, store, stopped, start, preview, showPreview, reload, clearing, clear, canClear }: Props) {
  const [testing, setTesting] = useState(false);
  const testButton = useRef<HTMLButtonElement>(null);
  const resume = resumeTask(course, progress);
  const open = frontier(course, progress);
  const changes = updates(course, progress);
  const notices = updates(course, progress, true);
  const stop = reload || clearing;
  const previousStage = useRef<number>(undefined);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (preview) {
      previousStage.current = preview.entry.task.stage;
      window.scrollTo({ top: 0, behavior: "instant" });
      previewTitle.current?.focus({ preventScroll: true });
    } else if (previousStage.current !== undefined) {
      const section = document.getElementById("kana-stage-" + previousStage.current);
      const target = section?.querySelector<HTMLElement>("[data-preview]:enabled") ?? section?.querySelector("h3");
      target?.focus({ preventScroll: true });
      scrollWithinPage(section);
      previousStage.current = undefined;
    }
  }, [preview]);

  if (preview) {
    const { task } = preview.entry;
    const first = preview.words[0];
    return <section className="drill-sheet" id={"kana-stage-" + task.stage}>
      <div className="drill-heading flex-wrap">
        <h2 ref={previewTitle} tabIndex={-1} className="font-bold text-pine">{taskName(task)}</h2>
        <Settings values={progress} save={save} stopped={stopped} locked={guideLocked(task)} />
      </div>
      <div className="my-6 text-center leading-7 wrap-anywhere">
        <p className="text-sm text-ink-muted">第1問</p>
        <span className="sr-only">{spoken(first)}</span>
        {first.display !== first.reading && <p aria-hidden>{blanks(first.display)}</p>}
        <p aria-hidden className="my-2 text-lg font-bold">{blanks(first.reading)}</p>
        {first.reading.includes(" ") && <p className="text-xs text-ink-muted">␣ は空白です</p>}
        {task.kind === "exam" && <p className="mt-4 text-sm">{examLabel(task)}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-5 text-sm">
        <StartButton start={start} entry={preview.entry} plan={preview} disabled={stop || task.stage > open}>この順で受ける</StartButton>
        <button type="button" className="drill-link" onClick={() => showPreview()}>予告を閉じる</button>
      </div>
    </section>;
  }
  return <>
    <section className="drill-sheet kana-intro">
      <div className="drill-heading">
        <h2 className="font-bold text-pine">かな入力（JIS）</h2>
        {!clearing && <Settings values={progress} save={save} stopped={stopped} />}
      </div>
      <div className="mt-3 grid items-center gap-5 md:grid-cols-[1fr_auto]">
        <div>
          <h3 className="text-xl font-bold">{resume ? taskName(resume) : "五段合格　コース完了"}</h3>
          <p className="my-3 text-sm leading-7">日本語配列のキーボードを使います。<br />
            パソコンは英数の直接入力のままにしてください。<br />「は」は F を1回押します。</p>
          {resume && <>
            <p className="mb-3 text-sm text-ink-muted">{resume.kind === "exam" ? examLabel(resume) :
              resume.words.length + "問　" + resume.hits + "打　時間制限なし"}</p>
            <StartButton start={start} entry={{ task: resume, from: "resume" }} disabled={stop}>
              {open ? "続きから練習する" : "仮入部を始める"} <ArrowRight size={16} aria-hidden />
            </StartButton>
          </>}
        </div>
        <div className="kana-home text-center">
          <div className="flex justify-center gap-3" aria-hidden="true">
            {["は", "ま"].map((letter, i) => <kbd key={letter}><small>{i === 0 ? "F" : "J"}</small>{letter}</kbd>)}
          </div>
          <p className="mt-3 text-xs">左の人差し指は F　右の人差し指は J</p>
          <button ref={testButton} type="button" className="drill-link mt-3 text-sm" aria-expanded={testing}
            onClick={() => setTesting(!testing)}>キーの位置を確かめる</button>
        </div>
      </div>
      {testing && <KeyCheck close={() => { setTesting(false); testButton.current?.focus(); }} />}
    </section>
    {notices.length > 0 && <aside className="mt-6 border-l-4 border-pine bg-pine-tint p-4 text-sm">
      <h2 className="font-bold">お題が新しくなりました</h2>
      <p className="my-2">{notices.map(taskName).join("、")}</p>
      <div className="flex flex-wrap gap-5">
        <StartButton className="drill-link" start={start} disabled={stop}
          entry={{ from: "notice", task: notices[0], targets: notices }}>新しいお題を復習する</StartButton>
        <button type="button" disabled={clearing} onClick={() => store({ type: "dismiss", tasks: notices })}>この案内を閉じる</button>
      </div>
    </aside>}
    <section className="mt-8">
      <h2 className="text-lg font-bold">練習一覧</h2>
      <p className="my-2 text-sm leading-6">初めての方は上から順にどうぞ。練習は最後まで打てば完了です。
        仮入部を終えると5級から始められます。力だめしはその級や段の練習を飛ばして受けてもかまいません。
        速さは合否に関係ありません。</p>
      <nav aria-label="かな入力の段階" className="flex flex-wrap gap-1 border-b border-ink pb-3">
        {course.map(({ label }, i) => <button type="button" key={label} className="px-2 py-1.5 text-sm font-bold text-pine hover:underline"
          onClick={() => scrollWithinPage(document.getElementById("kana-stage-" + i))}>{label}</button>)}
      </nav>
      {course.map(({ label, title, lessons, exam }, stage) => {
        const locked = stage > open;
        const completed = lessons.filter(t => progress.completed[t.id]).length;
        const stamps = exam && progress.exams[exam.id];
        return <section key={label} className="drill-grade scroll-mt-20" id={"kana-stage-" + stage} data-locked={locked || undefined}>
          <h3 tabIndex={-1} className="flex flex-wrap items-center gap-2 font-bold">
            <span className="text-lg text-pine">{label}</span> {title}
            {locked && <span className="flex items-center gap-1 text-xs font-medium">
              <LockKeyhole size={14} aria-hidden />{course[stage - 1].label}{stage === 1 ? "を終えると" : "に合格すると"}開きます
            </span>}
            {!locked && <span className="ml-auto text-sm text-ink-muted">
              {completed === lessons.length ? "練習済み" : completed + " / " + lessons.length + " 課題"}
            </span>}
          </h3>
          <div className="mt-2 grid gap-x-5 sm:grid-cols-2">
            {lessons.map(task => {
              const done = !!progress.completed[task.id];
              const update = !locked && updated(progress, task);
              const entry: Entry = update ? { task, from: "updates", targets: changes }
                : { task, from: done ? "review" : "new" };
              return <StartButton key={task.id} className="drill-item" start={start} entry={entry} disabled={stop || locked}>
                <span>{task.title}</span>
                <span className="flex shrink-0 items-center gap-1 text-xs">
                  {done && <><Check aria-hidden size={14} /><span className="sr-only">練習済み</span></>}
                  {update ? "お題更新" : done ? "復習" : task.hits + "打"}
                  {!locked && <ChevronRight size={14} aria-hidden />}
                </span>
              </StartButton>;
            })}
          </div>
          {exam && <>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <StartButton className="drill-link" start={start} entry={{ task: exam, from: "exam" }}
                disabled={stop || locked}>{label}の力だめし</StartButton>
              <span className="text-xs text-ink-muted">{examLabel(exam)}</span>
              {stamps?.map(s => <span className="text-xs font-bold text-pine" key={s}>合格（{stampName(s)}）</span>)}
              {!locked && <button type="button" data-preview disabled={stop} className="ml-auto text-xs underline underline-offset-4"
                onClick={() => { setTesting(false); showPreview(exam); }}>第1問を見る</button>}
            </div>
          </>}
        </section>;
      })}
    </section>
    <div className="mt-6 text-sm">
      <button type="button" disabled={!canClear} onClick={clear} className="drill-link">かな入力の履歴と設定を消す</button>
    </div>
  </>;
}
