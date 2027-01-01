import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { asyncPage } from "../lib/async-page";
import { useButtonActivation } from "./button-activation";
import type { KanaHeader } from "./kana/Course";
import type { KanaSlot } from "./kana/history";
import { openMethod, selectMethod, type MethodChoice } from "./input-method";
import { ArrowRight, Check, ChevronRight, LockKeyhole, LockKeyholeOpen } from "lucide-react";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { UsageNotice } from "../components/UsageNotice";
import { useUsage } from "../lib/usage";
import { Link } from "../lib/router";
import { readStoredMember } from "../lib/room-member";
import { scrollWithinPage } from "../lib/page-scroll";
import { CHALLENGES, CHALLENGE_IDS } from "../lib/challenges";
import { soundEngine } from "../lib/sound";
import { begin, first, layoutFromShortcut, lessons, stages, result, reviewLesson, type Lesson, type Run } from "./lessons";
import { examSize, stageLabel as label, type Stage } from "./plan";
import {
  achieved, applyChange, bestPass, checkErasure, checkSettings, createProgressWriter, listenForProgress, lockedBy,
  previousMisses, readProgress, syncHistory, type Progress, type ProgressChange, type ProgressHistory,
} from "./progress";
import { CourseReload, ResultSave, type SaveState } from "./CourseReload";
import { useCourseVersion } from "./version";
import { choose, nextLesson, updateLabel, updates, type Entry, type Selection } from "./review";
import { KeyboardDiagram, displayKeys, keyHint } from "./KeyboardDiagram";
import { LayoutPicker } from "./LayoutPicker";
import { createCheers, type Cheer } from "./cheers";
import { createCheerPlayer, voices } from "./cheer-voices";
import { Practice } from "./Practice";
import { TrainingSettings } from "./TrainingSettings";
import { TrainingShare } from "./TrainingShare";
import { RoomNotice, TrainingOptIn, useRoomPasses, type TrainingRoom } from "./RoomTraining";
import "./training.css";

export { GuideCheers } from "./GuideCheers";

const settingLabels = {
  guide: "ガイド", layout: "配列", cheer: "応援", cheerStyle: "応援のスタイル", cheerVoice: "応援の声",
};
type Setting = keyof typeof settingLabels;
const settingKeys = Object.keys(settingLabels) as Setting[];
type SettingIssue = "failed" | "sharedOnly" | "historyOnly";

type NoticeKey = "notifyTarget" | "danNotifyTarget";
type NoticeChange = { target?: string; pending: boolean };
const noticeKeys = ["notifyTarget", "danNotifyTarget"] as const;
type NoticeChanges = Partial<Record<NoticeKey, NoticeChange>>;
type NoticeWrites = {
  member?: string;
  history: ProgressHistory;
  changes: NoticeChanges;
  show?: (changes: NoticeChanges, saved?: NoticeKey, target?: string) => void;
};

// The room's pack list unmounts training without ending the admission.
// A stored opt-in must not override an opt-out that's still being saved.
const noticeWrites = new WeakMap<AbortSignal, NoticeWrites>();
function openNotices(room: TrainingRoom | undefined, history: ProgressHistory): NoticeWrites {
  const previous = room?.admissionSignal && !room.admissionSignal.aborted && noticeWrites.get(room.admissionSignal);
  if (previous && previous.member === room?.member.id && !previous.history.conflict) {
    const prior = previous.history;
    const same = prior.generation === history.generation &&
      (!prior.companion || (history.companion && prior.historyId === history.historyId));
    // While progress is unreadable, keep the opt-out in force.
    if (!history.generation || same) return previous;
  }
  return { member: room?.member.id, history, changes: {} };
}

type Session = Selection & {
  run: Run; done: boolean; cheer?: Cheer; opened?: string[];
};
const primary = "btn-keycap px-5 py-2.5 text-sm font-bold";
const secondary = "btn-keycap-light px-4 py-2 text-sm font-bold";
const basics = stages.filter(stage => !stage.dan);
const dans = stages.filter(stage => stage.dan);

function Rank({ exams }: { exams: Progress["exams"] }) {
  const best = bestPass(exams);
  if (!best) return null;
  return <p className="border-y border-pine py-1.5 text-sm font-bold text-pine">
    腕前　{label(best.stage)}（{exams[best.id]?.includes("solo") ? "ガイドなし" : "ガイドあり"}）
  </p>;
}

type Navigation = { progress: Progress; start: (id: Lesson, guide?: boolean, entry?: Entry) => void };
type ListNavigation = Navigation & { access: Progress; markStatus: ReturnType<typeof useRoomPasses>["markStatus"] };
function Section({ stage, progress, access, start, changed, markStatus }: ListNavigation & { stage: Stage; changed: Set<string> }) {
  const { grade, dan, exam, lessons: items } = stage;
  const marks = exam && progress.exams[exam.id];
  const mark = exam && markStatus(exam.id);
  const locked = !!lockedBy(access, stage);
  const needsRecord = locked && !lockedBy(progress, stage);
  const prerequisite = stages.slice(0, stages.indexOf(stage)).filter(s => !s.branch).at(-1);
  return (
    <section id={`stage-${items[0].id}`} className="drill-grade scroll-mt-24" data-locked={locked || undefined}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 tabIndex={-1} className="text-lg font-bold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-pine">
          {(grade || dan) && <span className="mr-3 text-pine">{label(stage)}</span>}{stage.title}
        </h3>
        {items.every(item => progress.completed.includes(item.id)) && <span className="text-xs text-pine">練習済み</span>}
        {achieved(progress, stage) && <span className="inline-flex items-center gap-1 text-xs font-bold text-pine">
          <Check size={15} />実績解除
        </span>}
        {locked && prerequisite && <p className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
          <LockKeyhole size={14} />{label(prerequisite)}{needsRecord ? "の合格をルームで確認すると開きます" : prerequisite.exam ? "の力だめしに合格すると開きます" : "を終えると開きます"}
        </p>}
      </div>
      {(stage.branch || dan) && <p className="drill-grade-info mt-2 text-sm text-ink-muted">{stage.note}</p>}
      <div className="my-3 grid gap-x-6 sm:grid-cols-2">
        {items.map(({ id, title }) => (
          <button className="drill-item" key={`${id}-${changed.has(id)}-${progress.completed.includes(id)}`} disabled={locked}
            onClick={() => start(id, undefined, "list")}>
            {title}
            {progress.completed.includes(id) ? <span className="flex shrink-0 items-center gap-2 text-pine">
              {changed.has(id) && <span className="text-xs font-bold">お題更新</span>}
              <Check size={17} aria-label="練習済み" />
            </span> : !locked && <ChevronRight size={16} />}
          </button>
        ))}
      </div>
      {exam && <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="drill-grade-info text-xs text-ink-muted">
          <p>{examSize(exam)}・{dan && "ガイドなし・"}正確率 {exam.threshold}% 以上で合格</p>
          <p className={locked ? "mt-1" : "mt-1 text-pine"}>{mark?.text ?? (marks?.length
            ? "合格　" + marks.map(m => m === "guided" ? "ガイドあり" : "ガイドなし").join(" ／ ")
            : marks === null ? "未受験" : "受験済み")}</p>
        </div>
        <button disabled={locked || mark?.wait} className={secondary} onClick={() => start(exam.id)}>{lessons[exam.id].title}</button>
      </div>}
    </section>
  );
}

// Focus moves automatically to these buttons. Let a fresh key press use
// native button activation, but ignore repeats carried over from the input.
function ignoreHeldKey(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}

function ReloadCourse({ children }: { children: ReactNode }) {
  return <section role="alert" className="my-6 text-center">
    <h2 className="text-lg font-bold">基礎練習のお題が更新されました</h2>
    {children}
  </section>;
}

function Summary({ session, start, exit, progress, access, receipt, recovery, saved }: Navigation & {
  access: Progress;
  session: Session; exit: () => void; receipt?: React.ReactNode; recovery: ReactNode; saved: boolean;
}) {
  const { id, run, opened, cheer, review: optional } = session;
  const blocked = !!recovery;
  const { accuracy, passed, speed } = result(id, run);
  const { stage, exam, practice, finalExam } = lessons[id];
  const candidate = nextLesson(progress, session);
  const waiting = !!candidate && !!lockedBy(access, lessons[candidate].stage);
  const next = waiting ? undefined : candidate;
  // Repeat an unassisted room attempt without changing the preference for other lessons.
  const repeatGuide = run.guided && progress.guide;
  const alt = lessons[id].alternative;
  const alternative = alt && !lockedBy(access, lessons[alt].stage) ? alt : undefined;
  const target = next ? lessons[next] : undefined;
  function actionLabel() {
    if (!target) return "練習一覧へ";
    if (optional) return "次のお題を復習する";
    if (next === id) return "もう一度挑戦する";
    if (target.practice?.startLabel) return target.practice.startLabel;
    if (target.stage === stage) return target.title;
    return target.stage.branch ? target.stage.title : `${label(target.stage)}の練習へ`;
  }
  const advance = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Restore focus after the next action changes, unless the user has tabbed away.
  useEffect(() => {
    if (document.activeElement === document.body || document.activeElement === heading.current)
      (advance.current ?? heading.current)?.focus({ preventScroll: true });
  }, [next, blocked]);
  const missed = run.reviewKey;
  const review = missed && reviewLesson(stage, missed);
  const message = practice?.done ?? (exam ? passed ? `${label(stage)}に合格しました` : "力だめしの記録"
    : "最後まで打てました");
  return (
    <section className="drill-sheet text-center">
      <p className="text-sm font-bold text-pine">{lessons[id].title}</p>
      <h2 id="training-result" ref={heading} tabIndex={-1} aria-live="polite" className="outline-none my-4 text-xl font-bold sm:text-2xl">{message}</h2>
      {passed && !candidate && stage.dan && <p className="mb-4 font-bold text-pine">基礎練習の最高段位です。お疲れさまでした！</p>}
      {cheer && <p className="font-bold text-pine">{cheer.text}</p>}
      {id !== first && <div className="my-6 flex flex-wrap justify-center gap-5 border-y border-rule py-4 text-sm">
        <span>正確率 <strong className="font-mono">{accuracy.toFixed(stage.dan ? 2 : 1)}%</strong></span>
        <span>ミス <strong className="font-mono">{run.misses}</strong> 回</span>
        {exam && <span>速度（参考） <strong className="font-mono">{speed === null ? "—" : speed.toFixed(2) + " 打/秒"}</strong></span>}
      </div>}
      {exam && <p className="text-sm">{run.guided ? "ガイドあり" : "ガイドなし"}　・　合格ライン {exam.threshold}%</p>}
      {exam && !passed && missed && (
        <p className="mt-4 text-sm">
          {keyHint(missed, progress.layout)}
          {!blocked && review && <button className="drill-link ml-3" onClick={() => start(review.id)}>このキーを復習する</button>}
        </p>
      )}
      {waiting && <p className="mt-4 text-sm" role="status">ルームで合格を確認すると、次の練習に進めます。</p>}
      {saved && !waiting && opened && (opened.length > 0 || stage.branch) && <p className="mt-4 inline-flex items-center gap-2 font-bold text-pine" role="status">
        <LockKeyholeOpen size={18} />実績解除　{opened.length ? opened.join("と") + "が開きました" : label(stage)}
      </p>}
      {optional && progress.resume && <p className="mt-4 text-sm text-ink-muted">
        「前回の続き」は「{lessons[progress.resume].title}」のままです。
      </p>}
      {!optional && next && next === finalExam && <p className="mt-4 text-sm">
        {stage.dan ? "力だめしでは、キーと指のガイドが消えます。" :
          lessons[id].next ? "力だめしに合格すると、次の練習が開きます。" : "力だめしに合格すると、腕前に記録されます。"}
      </p>}
      {blocked ? recovery : <div className="my-6 flex flex-wrap items-center justify-center gap-4">
        {passed && !candidate && stage.dan && <Link className={primary} to="/practice">自主練へ<PageLinkIcon /></Link>}
        {(next || optional) && <button key={next} ref={advance} onKeyDown={ignoreHeldKey} aria-describedby="training-result"
          className={primary + (optional && next ? " max-w-full flex-col gap-1 max-sm:px-2" : "")}
          onClick={next ? () => start(next, next === id ? repeatGuide : undefined, "next") : exit}>
          <span className="inline-flex items-center gap-2 text-balance">
            <kbd aria-hidden="true" className="keycap-badge-on-pine">Space</kbd>
            {actionLabel()}{next && <ArrowRight size={15} />}
          </span>
          {optional && target && <span className="text-balance text-xs font-medium">{label(target.stage)}　{target.title}</span>}
        </button>}
        {!optional && next && alternative && <button className="action-link" onClick={() => start(alternative)}>
          <span>{label(lessons[alternative].stage)}　{lessons[alternative].stage.title}</span>
        </button>}
        {!optional && finalExam && next !== finalExam && <button className="action-link" onClick={() => start(finalExam)}>
          <span>{lessons[finalExam].title}</span>
        </button>}
        {exam && <button className="action-link" onClick={() => start(stage.lessons[0].id)}>
          <span>{label(stage)}を復習する</span>
        </button>}
        {next !== id && <button className="action-link" onClick={() => start(id, repeatGuide)}><span>もう一度</span></button>}
      </div>}
      {passed && <><div className="mb-4">{receipt}</div><TrainingShare examId={id} guided={run.guided} /></>}
      {!blocked && (!optional || next) && <button className="action-link" onClick={exit}><span>練習一覧へ</span></button>}
    </section>
  );
}

function UpdateNotice({ progress, start, store }: Navigation & { store: (change: ProgressChange) => void }) {
  const shown = updates(progress, true);
  if (!shown.length) return null;
  const first = lessons[shown[0]];
  const drills = shown.some(id => lessons[id].practice?.pairs)
    ? "2往復したら、続くお題で同じ動きを試します。"
    : shown.some(id => lessons[id].practice?.pairedDrills) ? "2往復したら、続けて単語を打ちます。" : "";
  return <aside aria-label="練習の更新" className="mt-4 border-b border-rule pb-4 text-sm">
    <div className="flex items-start justify-between gap-4">
      <h2 className="text-balance py-1 font-bold text-pine">{updateLabel(shown)}。</h2>
      <button key={shown.join(" ")} className="shrink-0 py-1 text-ink-muted underline underline-offset-4" onClick={() => store({ close: shown })}>閉じる</button>
    </div>
    <p className="my-2 leading-6">{drills}合格と「前回の続き」はそのままです。</p>
    <button key={first.id} className="drill-link py-1 text-left text-balance" onClick={() => start(first.id, undefined, "notice")}>
      <span className="whitespace-nowrap">新しいお題を試す</span>　<span className="inline-block underline underline-offset-4">{label(first.stage)}　{first.title}</span>
    </button>
  </aside>;
}

function CourseList({ progress, access, start, store, startButton, inRoom, settings, markStatus }: ListNavigation & {
  store: (change: ProgressChange) => void; startButton: React.Ref<HTMLButtonElement>; inRoom: boolean;
  settings: React.ReactNode;
}) {
  const [pickedByKey, setPickedByKey] = useState<Progress["layout"]>();
  useEffect(() => {
    const pick = (e: KeyboardEvent) => {
      const layout = layoutFromShortcut(e);
      if (!layout || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable ||
          e.target.closest("input:not([type=range]), textarea, select"))) return;
      setPickedByKey(layout);
      store({ layout });
    };
    window.addEventListener("keydown", pick);
    return () => window.removeEventListener("keydown", pick);
  }, [store]);
  // A manual change in the settings dialog supersedes the shortcut notice.
  useEffect(() => {
    if (pickedByKey && pickedByKey !== progress.layout) setPickedByKey(undefined);
  }, [pickedByKey, progress.layout]);
  const { resume } = progress;
  const changed = new Set(updates(access));
  const item = lessons[resume ?? first];
  const { id, stage, exam, practice } = item;
  const mark = markStatus(id);
  const required = lockedBy(access, stage);
  const last = stage.lessons.at(-1)!.id;
  const review = !lessons[last].next &&
    id === stage.lessons[0].id && (progress.completed.includes(last) ||
      !!(stage.exam && progress.exams[stage.exam.id]?.length));
  // A shuffled sentence test has no first prompt until the learner starts it.
  const examples = exam?.dan ? "fj" : practice?.add || practice?.pairs?.join("") || practice?.words[0].guide || item.keys;
  const keyboard = practice?.pairs ? practice.words.map(w => w.guide).join("") : examples;
  return <>
    <section className="drill-sheet @container grid grid-cols-1 items-center gap-x-7 md:grid-cols-[4fr_5fr]">
      <div className="drill-heading col-span-full @max-[14rem]:flex-wrap">
        <p className="text-sm font-bold text-pine">{resume ? `前回の続き　／　${label(stage)}`
          : `${label(stage)}　／　最初の${practice!.words.map(w => w.guide).join("").length}文字`}</p>
        {settings}
      </div>
      <div>
        <h2 className="mt-2 text-xl font-bold">{item.title}</h2>
        <p className="my-4 text-sm leading-7">
          {exam ? `${examSize(exam)}の力だめしです。${exam.dan ? "ガイドなしで" : ""}正確率 ${exam.threshold}% 以上で合格。速度は合否に関係ありません。`
            : stage.note}
        </p>
        <LayoutPicker layout={progress.layout} onLayout={layout => {
          setPickedByKey(undefined);
          store({ layout });
        }} />
        <p role="status" className="mb-4 mt-2 text-xs text-ink-muted">
          {pickedByKey === progress.layout
            ? (progress.layout === "jis" ? "「\"」が出たので JIS を選びました。" : "「@」が出たので US を選びました。")
            : <>半角英数で <kbd className="font-mono font-bold text-ink">Shift + 2</kbd> を押すと自動で選べます。</>}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          {mark?.wait && <p role="status" className="w-full text-sm text-pine">{mark.text}</p>}
          {required?.exam && <p role="status" className="w-full text-sm text-pine">
            {label(required)}の合格をルームで確認すると、続きから練習できます。
          </p>}
          <button key={id} ref={startButton} disabled={!!required || mark?.wait} onKeyDown={ignoreHeldKey} className={`${primary} max-w-full flex-wrap`} onClick={() => start(id, undefined, "resume")} aria-describedby={inRoom ? "drill-room-info" : "drill-personal-info"}>
            <kbd aria-hidden="true" className="keycap-badge-on-pine">Space</kbd>
            {resume ? review ? `${label(stage)}を復習する` : "続きから練習する" : `${label(stage)}を始める`}
            <ArrowRight size={16} />
          </button>
          {resume && resume !== first && (
            <button className={secondary} onClick={() => start(first)}>最初から練習する</button>
          )}
        </div>
      </div>
      <div className="max-md:mt-7">
        <KeyboardDiagram active={examples} keys={keyboard} layout={progress.layout} />
        <p className="mt-4 text-center text-xs text-ink-muted">
          {practice?.pairs ? <>
            {practice.add && <>新しいキー　<span className="font-mono font-bold text-pine">{[...practice.add].join("　")}</span><br /></>}
            2往復するキー　<span className="font-mono font-bold">
              {practice.pairs.map(pair => displayKeys(pair).split("").join(" ↔ ")).join("　／　")}
            </span>
          </> : "左手の人差し指は F　／　右手の人差し指は J"}
        </p>
      </div>
    </section>
    <UpdateNotice start={start} progress={access} store={store} />
    <p className="mt-4 text-sm text-ink-muted">時間制限はありません。パソコンか、外付けキーボードをつないだ端末で練習してください。</p>
    <h2 className="mt-8 text-lg font-bold">練習一覧</h2>
    <p className="my-3 text-sm text-ink-muted">
      {label(stages[0])}を終えたら、力だめしに合格して次の級・段に進みます。1級まではガイドを使っても合格できます。
    </p>
    <nav aria-label="練習を選ぶ" className="divide-y divide-rule border-y border-ink">
      {[basics, dans].filter(group => group.length).map(group => <div key={group[0].lessons[0].id} className="flex flex-wrap gap-x-2 gap-y-1 py-2">
        {group.map(s => <button key={s.lessons[0].id} className="inline-flex items-center gap-1 px-2 py-1 text-sm font-bold text-pine hover:underline"
          onClick={() => {
            const section = document.getElementById(`stage-${s.lessons[0].id}`);
            section?.querySelector("h3")?.focus({ preventScroll: true });
            scrollWithinPage(section);
          }}>
          {lockedBy(access, s) ? <LockKeyhole size={13} aria-label="未解除" /> : achieved(progress, s) && <Check size={15} />}
          {label(s)}
        </button>)}
      </div>)}
    </nav>
    {basics.map(s => <Section key={s.lessons[0].id} stage={s} access={access} markStatus={markStatus} progress={progress} start={start} changed={changed} />)}
    {dans.length > 0 && <>
      <h2 className="mt-9 border-l-4 border-pine pl-3 text-lg font-bold">段位に挑戦</h2>
      <p className="mt-3 text-sm leading-6 text-ink-muted">
        1級に合格すると初段が開きます。ふだんの練習ではガイドを使えます。段位の力だめしでは、キーと指のガイドが消えます。
      </p>
    </>}
    {dans.map(s => <Section key={s.lessons[0].id} stage={s} access={access} markStatus={markStatus} progress={progress} start={start} changed={changed} />)}
  </>;
}

const kanaPage = asyncPage("かな入力の基礎練習", () => import("./kana/Course"), {
  getGuard: props => props.slot.checkMember,
  reloadAction: props => props.reloadAction("load"),
  retryTarget: () => document.querySelector<HTMLButtonElement>('#training-methods button[aria-pressed="true"]'),
});

const methods = [["roman", "英字・ローマ字"], ["kana", "かな入力（JIS）"]] as const;

function currentMember(room?: TrainingRoom) {
  return !room || (!!room.member.id?.trim() && !room.admissionSignal?.aborted && (room.kanaSlot?.checkMember?.() ?? true));
}

function canFinishWrite(room?: TrainingRoom) {
  if (room?.admissionSignal?.reason === "left-room") {
    return !!room.anonymousToken && readStoredMember(room.slug)?.anonymousToken === room.anonymousToken;
  }
  return currentMember(room);
}

export default function TrainingPage({ room, personal }: { room?: TrainingRoom; personal?: KanaSlot }) {
  return <TrainingVisit key={JSON.stringify([room?.slug, room?.member.id])} room={room} slot={room ? room.kanaSlot : personal} />;
}

function TrainingVisit({ room, slot }: { room?: TrainingRoom; slot?: KanaSlot }) {
  // Static markup has no tab. In a browser defer both lists until the
  // confirmed visit has read its own choice, before the first paint.
  const [choice, setChoice] = useState<MethodChoice | undefined>(
    typeof document === "undefined" ? { method: "roman" } : undefined,
  );
  const opened = useRef(false);
  const [local] = useState<KanaSlot>({});
  // Pin the tab once per confirmed visit, including in Strict Mode. Never
  // mount the Roman list or focus its start button on the way to kana.
  useLayoutEffect(() => {
    if (opened.current || !currentMember(room)) return;
    opened.current = true;
    setChoice(openMethod(room ? room.member : "personal"));
  }, [room]);
  useLayoutEffect(() => () => local.current?.leave(), [local]);
  if (!choice) return null;
  const kana = choice.method === "kana";
  const description = choice.notice ? "training-method-notice" : undefined;
  const modes = <div className="mb-4 text-sm">
    <div id="training-methods" className="flex flex-wrap gap-1 font-bold" role="group" aria-label="入力方式">
      {methods.map(([method, label]) => <button type="button" key={method}
        className="border-b-2 border-rule px-3 py-2 text-ink-muted hover:bg-pine-tint aria-pressed:border-pine aria-pressed:text-pine"
        aria-describedby={choice.method === method ? description : undefined}
        aria-pressed={choice.method === method} onClick={event => {
          if (!currentMember(room)) return;
          if (choice.method !== method) event.currentTarget.focus({ preventScroll: true });
          setChoice(selectMethod(room ? room.member : "personal", method));
        }}>{label}</button>)}
    </div>
    <p id="training-method-notice" role="status" aria-atomic="true" className="text-shu not-empty:mt-2">{choice.notice}</p>
  </div>;
  const from = globalThis.window?.history.state?.trainingFrom;
  const returnTo = room?.returnTo ?? (typeof from === "string" && /^\/r\/[a-zA-Z0-9_-]+(?:\?packId=[\w%.-]+)?$/.test(from) ? from : null);
  // Keep the Roman course's writer and any unsaved progress alive. Only
  // the visible course renders its controls and handles start requests.
  return <TrainingCourses room={room} modes={modes} returnTo={returnTo} kana={kana} slot={slot ?? local} />;
}

function TrainingCourses({ room, modes, returnTo, kana, slot }: {
  room?: TrainingRoom; modes: ReactNode; returnTo: string | null; kana: boolean; slot: KanaSlot;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [kanaHeader, setKanaHeader] = useState<KanaHeader>();
  const { reload, check, outdated } = useCourseVersion(true, !kana);
  const starting = useRef<symbol | null>(null);
  const [writer] = useState(createProgressWriter);
  const [initial] = useState(() => writer.inspect(room?.member));
  const [stored, setProgress] = useState(() => initial ?? readProgress(room?.member, null));
  const [notices] = useState(() => openNotices(room, writer.history));
  const [noticeChanges, setNoticeChanges] = useState(notices.changes);
  useLayoutEffect(() => {
    notices.show = (changes, saved, target) => {
      setNoticeChanges(changes);
      if (saved && currentMember(room)) {
        const current = writer.inspect(currentRecord());
        setProgress(prev => ({ ...prev, [saved]: current?.[saved] === target ? target : undefined }));
      }
    };
    return () => { notices.show = undefined; };
  }, [notices]);
  // A refresh may bring back a previous opt-in when saving the opt-out failed.
  // Keep it off here, including retries and the first pass of a new lesson.
  const progress = room ? { ...stored,
    notifyTarget: noticeChanges.notifyTarget ? undefined : stored.notifyTarget,
    danNotifyTarget: noticeChanges.danNotifyTarget ? undefined : stored.danNotifyTarget,
  } : stored;
  const [readError, setReadError] = useState<boolean | "cleared" | "kept">(!initial && typeof document !== "undefined");
  const [cheers] = useState(() => createCheers());
  const [player] = useState(createCheerPlayer);
  const voice = voices.find(item => item.id === progress.cheerVoice);
  const [changed, setChanged] = useState(false);
  const [warning, setWarning] = useState("");
  const [issues, setIssues] = useState<Partial<Record<Setting, SettingIssue>>>({});
  const unsavedSettings = settingKeys.filter(key => issues[key]);
  const selected = Object.fromEntries(unsavedSettings.map(key => [key, stored[key]]));
  const [erasure, setErasure] = useState<ReturnType<typeof checkErasure> | "changed" | null>(null);
  // Keep the clicked choice, but use settings changed while checking the course.
  // Starting a lesson must not replace a pending opt-in with the
  // temporary off state used when reporting a pass.
  const latest = useRef(stored);
  useLayoutEffect(() => { latest.current = stored; }, [stored]);
  const [session, setSession] = useState<Session | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const startButton = useRef<HTMLButtonElement>(null);
  const visible = !kana;
  const cancelPending = () => {
    starting.current = null;
    if (kana) kanaHeader?.cancel();
  };
  const cancelStart = (event: React.SyntheticEvent) => {
    if (event.target instanceof Element && event.target.closest("button")) cancelPending();
  };
  const modeKeys = useButtonActivation(cancelPending);
  useLayoutEffect(() => {
    // Move on entry, never when the download finishes under the pointer.
    if (kana) window.scrollTo({ top: 0, behavior: "instant" });
  }, [kana]);
  useLayoutEffect(() => () => { starting.current = null; }, [visible]);
  useEffect(() => {
    if (!visible) return;
    soundEngine.preload();
    const silence = () => {
      if (document.hidden) {
        soundEngine.stopPreview();
        player.stop();
      }
    };
    document.addEventListener("visibilitychange", silence);
    return () => {
      starting.current = null;
      document.removeEventListener("visibilitychange", silence);
      soundEngine.stopPreview();
      player.stop();
    };
  }, [player, visible]);
  const pending = useRef(0);
  const erasing = useRef(false);
  const maintenance = useRef(0);
  const [roman, setRoman] = useState<SaveState>("saved");
  const [checkFirst, setCheckFirst] = useState(false);
  const blockedResult = !!session?.done && roman !== "saved";
  const passes = useRoomPasses(room, progress, reload || readError || blockedResult ? undefined : start,
    writer.history, !readError, verifyPass, () => {
      if (!pending.current && !erasing.current && currentMember(room)) syncLatest();
    });
  // Keep the local marks and resume position intact. Only room-confirmed
  // passes may unlock a dependent lesson, regardless of its entry point.
  const access = passes.confirmedProgress(progress);
  function saveState(): SaveState {
    if (erasing.current) return "clearing";
    if (pending.current || maintenance.current) return "saving";
    return writer.history.hasUnsaved?.() ? "unsaved" : "saved";
  }
  // A delayed write can finish on a different screen. Check the list
  // that's visible now, not the screen that queued the write.
  const listVisible = useRef(visible && !session);
  useLayoutEffect(() => {
    const wasVisible = listVisible.current;
    listVisible.current = visible && !session;
    // watchSave syncs after the last write. Reading earlier would
    // compare an opt-in against the old value and cancel it on screen.
    if (listVisible.current && !wasVisible && !readError && !pending.current) syncLatest();
  }, [visible, session, readError]);
  function sameMember() {
    return !room || room.member.sessionOnly === true || readStoredMember(room.slug)?.anonymousToken === room.anonymousToken;
  }
  useLayoutEffect(() => {
    if (readError || roman !== "saved" || !Object.keys(issues).length) return;
    // Compare the selected values after the write settles. A later save
    // can resolve an issue even when the original request never ran.
    const { history, shared } = checkSettings(room?.member.id);
    const next = { ...issues };
    for (const key of settingKeys) {
      const issue = issues[key];
      if (!issue) continue;
      const recorded = issue === "historyOnly" || history?.[key] === stored[key];
      if (key === "layout") {
        const common = issue === "sharedOnly" || shared === stored.layout;
        if (!common || !recorded) {
          next.layout = common ? "sharedOnly" : recorded ? "historyOnly" : "failed";
          continue;
        }
      }
      if (recorded) delete next[key];
    }
    if (settingKeys.some(key => issues[key] !== next[key])) setIssues(next);
  }, [issues, stored, readError, roman, room?.member.id]);
  function syncLatest() {
    const retained = writer.canRetry();
    const saved = writer.inspect(currentRecord(), retained);
    setCheckFirst(retained && (!saved || !writer.verified() || !sameMember()));
    // A later read failure must preserve what we know about a clear.
    if (listVisible.current && !saved) setReadError(previous => previous || true);
    if (saved) {
      latest.current = syncHistory(latest.current, saved);
      setProgress(prev => syncHistory(prev, saved));
    }
  }
  function reread() {
    if (pending.current || erasing.current || !currentMember(room)) return;
    starting.current = null;
    const before = writer.history.clears;
    const saved = writer.inspect(currentRecord());
    if (!saved || !currentMember(room)) return;
    setProgress(before === writer.history.clears ? { ...saved, ...selected } : saved);
    setReadError(false);
    setChanged(false);
  }
  const onStorage = useEffectEvent((cleared: boolean) => {
    if (cleared) {
      resetHistory(!erasing.current);
      return;
    }
    // The writer only knows which results need replay after the lock
    // settles. Until then keep the on-screen completions intact.
    if (!pending.current) {
      syncLatest();
      setRoman(saveState());
    }
  });
  const trackMaintenance = useEffectEvent((write: Promise<boolean>) => {
    maintenance.current++;
    setRoman(saveState());
    void write.then(() => {
      maintenance.current--;
      setRoman(saveState());
    });
  });
  useEffect(() => listenForProgress(room?.member.id, onStorage, writer.history, trackMaintenance, !initial),
    [room?.member.id, writer, initial]);
  useEffect(() => {
    if (!session && !readError) startButton.current?.focus({ preventScroll: true });
  }, [session, readError]);

  const active = session && !session.done;
  const exam = session && !!lessons[session.id].exam;
  const usage = useUsage(!session ? null : room ? (exam ? "roomExam" : "roomLesson") : (exam ? "exam" : "lesson"),
    session?.id, !!active);

  function store(change: ProgressChange, retrySettings = false) {
    setProgress(prev => applyChange(prev, change));
    const keys = settingKeys.filter(key => key in change);
    const before = writer.history.clears;
    const settings = {
      shared: retrySettings && issues.layout === "sharedOnly",
      history: retrySettings && issues.layout === "historyOnly",
    };
    const result = writer.update(room?.member, change, () => canFinishWrite(room), keys.length ? settings : undefined);
    if (room && "lesson" in change && change.pass && !change.review) passes.trackMark(change.lesson, result);
    watchSave(result, keys.length ? "setting" : "resume" in change ? "position" : "result");
    if (!keys.length) return;
    void result.then(saved => {
      if (before !== writer.history.clears) return;
      setIssues(prev => {
        const next = { ...prev };
        for (const key of keys) {
          const recorded = saved || (key === "layout" && settings.history);
          if (key === "layout" && settings.shared !== recorded) {
            next.layout = settings.shared ? "sharedOnly" : "historyOnly";
          } else if (recorded) delete next[key];
          else next[key] = "failed";
        }
        return next;
      });
    });
  }

  const positionWarning = "進捗を保存できませんでした。今回の開始位置は記録されていません。";
  function requested(key: NoticeKey) {
    const change = noticeChanges[key];
    return change?.pending ? change.target : progress[key];
  }

  function changeNotice(key: NoticeKey, target?: string) {
    if (!room || !currentMember(room) || erasing.current || blockedResult || readError || reload) return;
    if (target && target !== room.member.training.notification?.target) return;
    const choice = { target, pending: true };
    notices.history = writer.history;
    notices.changes = { ...notices.changes, [key]: choice };
    if (room.admissionSignal) noticeWrites.set(room.admissionSignal, notices);
    const original = notices.show;
    setNoticeChanges(notices.changes);
    setProgress(prev => ({ ...prev, [key]: target }));
    const result = writer.update(room.member, { [key]: target }, () => canFinishWrite(room));
    watchSave(result, "setting");
    void result.then(saved => {
      if (notices.changes[key] !== choice) return;
      notices.changes = { ...notices.changes, [key]: saved ? undefined : { target, pending: false } };
      // watchSave already refreshes the original view. A reopened one
      // needs to read the confirmed choice before it can send a notice.
      notices.show?.(notices.changes, saved && notices.show !== original ? key : undefined, target);
    });
  }

  function watchSave(result: Promise<boolean>, kind: "position" | "result" | "check" | "setting") {
    const checking = kind === "check";
    const position = kind === "position";
    pending.current++;
    setRoman(checking ? "checking" : "saving");
    void result.then(saved => {
      pending.current--;
      if (pending.current) {
        if (!saved && position) setWarning(positionWarning);
        return;
      }
      setRoman(saveState());
      syncLatest();
      // A read-only check never failed to save a result. It may have
      // ended the run after noticing the history was cleared.
      if (checking || kind === "setting") return;
      setWarning(saved ? "" : position ? positionWarning :
        "このブラウザに進捗を保存できません。画面を離れると、未保存の変更は失われます。");
    });
  }

  async function start(id: Lesson, guide?: boolean, entry?: Entry) {
    if (!visible || readError || writer.history.conflict || starting.current || reload || !currentMember(room) ||
        erasing.current || passes.markStatus(id)?.wait || (session?.done && saveState() !== "saved")) return;
    // Unlock audio during the gesture, before awaiting the version check.
    void soundEngine.prepare();
    const ticket = Symbol();
    starting.current = ticket;
    const ready = await check();
    if (ticket !== starting.current) return;
    starting.current = null;
    if (!ready || outdated() || !currentMember(room)) return;
    const before = writer.history.clears;
    const saved = writer.inspect(currentRecord());
    if (!currentMember(room) || before !== writer.history.clears) return;
    if (!saved) {
      setReadError(true);
      exit();
      return;
    }
    // A settings write may have exposed a read error during the
    // version check. The fresh read above has confirmed the history.
    setReadError(false);
    const live = latest.current;
    const current = pending.current ? live : syncHistory(live, saved);
    const allowed = passes.confirmedProgress(current);
    const choice = !lockedBy(allowed, lessons[id].stage) && choose(progress, current, id, entry, session);
    setChanged(!choice);
    if (!choice) {
      setProgress(current);
      exit();
      return;
    }
    player.stop();
    cheers.resetRun();
    // Retire the list in the same turn as the accepted start. A delayed
    // commit would leave its mode buttons active behind the new session.
    flushSync(() => {
      setInterrupted(false);
      setProgress(current);
      if (!choice.review) store({ resume: id });
      // A room retry without a guide does not change the preference.
      setSession({ id, review: choice.review, run: begin(id, guide ?? current.guide), done: false });
    });
    window.scrollTo(0, 0);
  }
  function exit() {
    starting.current = null;
    player.stop();
    setSession(null);
    window.scrollTo(0, 0);
  }
  function verifyPass(restored: boolean): Progress | null | undefined {
    const check = restored && room?.checkRetryMember ? room.checkRetryMember : () => currentMember(room);
    const member = check();
    if (member !== true) return member === false ? null : undefined;
    const before = writer.history.clears;
    const saved = writer.inspect(currentRecord());
    const after = check();
    if (after === false || before !== writer.history.clears) return null;
    return after ? saved : undefined;
  }
  function currentRecord() {
    return room && { ...room.member, training: { ...room.member.training, passes: passes.savedPasses() } };
  }
  function resetHistory(external: boolean, cleared = false) {
    // Any read (including a settings sync) may first detect our own
    // removal after lost access. A reset alone does not mean deletion.
    const partial = external && erasure === "unknown" && checkErasure(room?.member.id) === "partial";
    setInterrupted(external && !partial);
    setErasure(partial ? "partial" : cleared ? "done" : null);
    notices.changes = {};
    if (room?.admissionSignal && noticeWrites.get(room.admissionSignal) === notices) noticeWrites.delete(room.admissionSignal);
    setNoticeChanges(notices.changes);
    setIssues({});
    starting.current = null;
    player.stop();
    setSession(null);
    setChanged(false);
    writer.discard();
    setRoman(saveState());
    const member = currentRecord();
    const restored = writer.inspect(member);
    passes.clearRetries(cleared || !!restored);
    setProgress(restored ?? readProgress(member, null));
    setReadError(!restored && (cleared ? "cleared" : true));
    setWarning("");
  }
  async function clearHistory() {
    const message = room ? "このブラウザでの練習履歴と通知の選択を消しますか？ ルームに記録した合格は残ります。"
      : "このブラウザの基礎練習の進捗と腕前を消しますか？";
    if (erasing.current || !window.confirm(message + " 新しい記録も消えます。入力方式の選択は残ります。")) return;
    setInterrupted(false);
    erasing.current = true;
    setRoman("clearing");
    const result = await writer.erase(room?.member, () => canFinishWrite(room));
    erasing.current = false;
    setRoman(saveState());
    if (result === "cleared") resetHistory(false, true);
    else if (result === "unreadable") setReadError("kept");
    else {
      setErasure(result);
      if (result === "unknown") setReadError(true);
    }
  }
  useEffect(() => {
    if (erasure === "done" && !kana && !reload && !session) setErasure(null);
    if ((erasure !== "partial" && erasure !== "unknown") || readError || roman === "clearing") return;
    const reset = erasure === "partial" && !writer.history.conflict ? writer.history.generation : undefined;
    const current = checkErasure(room?.member.id, reset);
    if (current === "done") setErasure("done");
    else if (current === "partial") setErasure(current);
  }, [erasure, roman, readError, room?.member.id, stored, kana, reload, session, writer]);

  const retry = roman === "unsaved" && writer.canRetry() ? {
    checkFirst,
    refresh() {
      if (currentMember(room) && saveState() === "unsaved") syncLatest();
    },
    run() {
      if (!currentMember(room) || saveState() !== "unsaved") return;
      const current = () => currentMember(room) && sameMember();
      watchSave(checkFirst ? writer.verify(room?.member, current) : writer.retry(room?.member, current), checkFirst ? "check" : "result");
    },
  } : undefined;
  function discardResult() {
    // Checking for a clear must not itself queue a repair and turn
    // the confirmation into a pending write.
    const valid = () => {
      if (saveState() !== "unsaved" || !currentMember(room)) return false;
      // Refresh the options that will remain visible on cancellation.
      syncLatest();
      return saveState() === "unsaved";
    };
    if (!valid()) return;
    if (!window.confirm("今回の未保存の結果を破棄して、練習一覧に戻りますか？")) {
      retry?.refresh();
      return;
    }
    if (!valid()) return;
    writer.discard();
    setRoman(saveState());
    const before = writer.history.clears;
    const restored = writer.inspect(currentRecord());
    const remaining = restored ?? readProgress(currentRecord(), null);
    setProgress(before === writer.history.clears ? { ...remaining, ...selected } : remaining);
    setReadError(!restored);
    setWarning("");
    exit();
  }
  function reloadAction(context: "roman" | "kana" | "load") {
    const current = () => currentMember(room) && saveState() === roman;
    return <CourseReload context={context} slot={slot} roman={roman} current={current}
      sessionOnly={room?.member.sessionOnly} retry={retry} />;
  }
  const update = reload && <ReloadCourse>{reloadAction("roman")}</ReloadCourse>;
  const recovery = blockedResult && <ResultSave roman={roman} retry={retry} discard={discardResult} />;

  // Keep the actual buttons above the lazy page. Replacing them even with
  // focused copies loses a Space or pointer press spanning a download.
  const frame = "drill mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-9";
  const inSession = kana ? kanaHeader?.inSession : !!session && !blockedResult;
  const heading = <header className="flex flex-wrap items-center justify-between gap-x-2">
    <h1 ref={title} tabIndex={kana ? -1 : undefined} className="mb-5 border-l-4 border-pine pl-3 text-xl font-bold sm:text-2xl">基礎練習</h1>
    {/* On narrow screens the arriving kana rank must not move the buttons. */}
    <div className={kana ? "order-last mb-4 empty:hidden sm:order-none sm:mb-5" : "mb-5 empty:hidden"}>
      {kana ? kanaHeader?.rank : !active && !readError && !blockedResult && <Rank exams={progress.exams} />}
    </div>
    {!inSession && <div className="w-full" {...modeKeys}
      onPointerDownCapture={cancelStart} onFocusCapture={cancelStart} onClick={cancelStart}>
      {modes}
    </div>}
  </header>;
  const notifications = room && noticeKeys.map(key => {
    const choice = noticeChanges[key];
    if (!choice) return null;
    const label = key === "notifyTarget" ? "各級" : "各段";
    const value = choice.target ? "オン" : "オフ";
    if (choice.pending) return <p key={key} role="status" className="mb-3 text-sm">
      {label}の初合格通知を保存しています。保存が済むまで通知はオフです。
    </p>;
    return <p key={key} role="alert" className="mb-3 text-pretty text-sm text-shu">
      {label}の初合格通知を{value}で保存できたか確認できませんでした。
      この画面ではオフです。入り直すと、以前の設定に戻る場合があります。{" "}
      {kana || reload || readError || blockedResult
        ? "英字・ローマ字の一覧に戻ったら、通知の設定を確認してください。"
        : <button type="button" className="drill-link" disabled={erasing.current}
        onMouseDown={e => e.preventDefault()} onClick={() => changeNotice(key, choice.target)}>
        {label}の通知を{value}で保存し直す
      </button>}
    </p>;
  });
  const readProblem = readError === "cleared" ? "履歴を消去しましたが、進捗を読み込めませんでした。"
    : readError === "kept" ? "進捗を読み込めなかったため、履歴は消去していません。"
    : "進捗を読み込めませんでした。";
  const readReminder = readError && kana && "英字・ローマ字の" + readProblem + "「英字・ローマ字」に切り替えて、進捗を読み直してください。";
  const interruption = interrupted && <p role="alert" className="mb-3 text-pretty text-sm text-shu">
    英字・ローマ字の練習履歴が消去されました。英字・ローマ字の未保存の結果は残りません。
    {readReminder}
    {!readError && !reload && !kana && "一覧から練習を始め直してください。"}
  </p>;
  const passReminder = kana && !interrupted && (
    readReminder || (room && !inSession && (
      room.member.training.unavailable ? "入室時に英字・ローマ字の合格記録を確認できませんでした。時間をおいて同じタブでルームに入り直すと、もう一度確認できます。"
        : passes.unreadable ? "英字・ローマ字の打数を確認できませんでした。「英字・ローマ字」に切り替えて、打数を確認してください。"
        : null
    ))
  );
  const receipt = erasure === "done" && !readError && <p role="status" className="mb-3 text-sm">
    このブラウザから英字・ローマ字の以前の履歴を消去しました。{room && "ルームに記録した合格は残ります。"}
    {kana && session && "「英字・ローマ字」に戻って今回の結果を確認してください。"}
    {session && roman === "unsaved" && "今回の結果は未保存です。破棄すると失われます。"}
    {reload ? "教材の更新後、「英字・ローマ字」で一覧を確認できます。"
      : kana && !session && "「英字・ローマ字」に戻って記録を確認してください。"}
  </p>;
  const eraseLabel = room ? "このブラウザの練習履歴を消す" : "基礎練習の記録を消す";
  const eraseNotice = erasure && erasure !== "done" && roman !== "clearing" && <p role="alert" className="mb-3 text-pretty text-sm text-shu">
    英字・ローマ字　{erasure === "partial" ? "履歴をリセットしましたが、端末からの削除は完了していません。前の記録が残っている場合があります。"
      : erasure === "failed" ? "保存済みの記録を消去できませんでした。"
      : erasure === "changed" ? "練習履歴が変わったため、消去を中止しました。現在の記録を確認してください。"
      : "履歴の消去を確認できませんでした。前の記録が残っている場合があります。"}
    {room && "ルームに記録した合格は残ります。"}
    {erasure !== "changed" && !readError && <>
      {(kana || session) && "英字・ローマ字の一覧で記録を確認してください。"}
      再び「{eraseLabel}」を選んで消去すると、新しい記録も消えます。
    </>}
  </p>;
  const labels = unsavedSettings.filter(key => issues[key] === "failed").map(key => settingLabels[key]).join("・");
  const settingsError = unsavedSettings.length > 0 && <div role="alert" className="mb-3 text-pretty text-sm text-shu">
    {labels && <p>{labels}を保存できませんでした。この画面では選んだ設定で練習できます。</p>}
    {issues.layout === "sharedOnly" && <p>共通の配列は保存しました。練習履歴には保存できませんでした。次回は共通の配列を使います。</p>}
    {issues.layout === "historyOnly" && <p>配列は練習履歴にだけ保存しました。次回は共通の配列が読み取れれば、そちらを使います。
      {room ? "共通の設定がなければ個人練習の配列（初期値はJIS）、読み取りに失敗したらこのルームの履歴を使います。"
        : "共通の設定がないか、読み取れなければ練習履歴の配列を使います。"}
    </p>}
    {kana ? <p>「英字・ローマ字」に戻って、未保存の設定を確認してください。</p>
      : readError ? <p>進捗を確認できたら、設定を保存し直せます。</p>
      : blockedResult ? <p>先に今回の練習結果を確認してください。</p>
      : <button type="button" className="drill-link" disabled={roman !== "saved"}
        onMouseDown={e => e.preventDefault()} onClick={() => {
          if (currentMember(room) && saveState() === "saved") store(selected, true);
        }}>練習設定を保存し直す</button>}
  </div>;
  const header = <>{heading}{interruption}{notifications}{eraseNotice}{receipt}{settingsError}</>;
  // A short error page must not clamp the scroll position and move a
  // pressed button before pointerup. Keep room until the list is ready.
  if (kana) return <div className={frame + " kana-course" + (kanaHeader ? "" : " min-h-svh")}>
    {header}
    {passReminder && <p role="alert" className="mb-3 text-pretty text-sm text-shu">{passReminder}</p>}
    <kanaPage.Page reloadAction={reloadAction} slot={slot} member={room?.member} returnTo={returnTo} heading={title} setHeader={setKanaHeader} />
  </div>;
  const erase = <button className="drill-link" onClick={clearHistory}
    disabled={roman === "clearing" || (reload && roman === "saving")}>{eraseLabel}</button>;
  if (!session && readError) return <div className={frame}>
    {header}
    <section className="drill-sheet text-center">
      <p role="alert" className="mb-4 text-pretty text-shu">
        {readProblem}
        {reload ? "練習を始めるには、進捗の確認と教材の更新が必要です。" : "進捗を確認できたら、一覧から練習を始められます。"}
      </p>
      <button className={primary} type="button" onClick={reread} disabled={roman === "saving" || roman === "clearing"}>
        進捗を読み直す
      </button>
    </section>
    {update}
  </div>;
  if (reload && !session) return <div className={frame}>
    {header}{eraseNotice && erasure !== "changed" && erase}
    {update}
  </div>;

  return (
    <div className={frame}>
      {header}
      {warning && ((!blockedResult && !(reload && session?.done)) || (roman === "saving" && warning === positionWarning)) &&
        <p role="alert" className="mb-3 text-sm text-shu">{warning}</p>}
      {changed && <p role="status" className="mb-3 text-sm text-shu">練習の記録が変わりました。一覧から選び直してください。</p>}
      {!session && !room && <p id="drill-personal-info" className="mb-4 text-sm leading-6 text-ink-muted">
        <strong className="text-pine">個人練習</strong>　{warning ? "チームには通知されません。" : "記録はこのブラウザだけに残り、チームには通知されません。"}
        {returnTo && <> <Link className="drill-link" to={returnTo}>ルームに入室する</Link></>}
      </p>}
      {!session && room && <>
        <RoomNotice room={room} storageRestored={passes.storageRestored} target={requested("notifyTarget")}
          gradePending={noticeChanges.notifyTarget?.pending} danPending={noticeChanges.danNotifyTarget?.pending}
          danTarget={requested("danNotifyTarget")} changeDan={target => changeNotice("danNotifyTarget", target)}
          change={target => changeNotice("notifyTarget", target)} />
        {passes.status()}
      </>}
      {session ? session.done ? <Summary session={session} progress={progress} access={access} start={start} exit={exit}
        recovery={update || recovery} saved={!blockedResult} receipt={passes.status(session.id)} /> :
        <Practice id={session.id} initial={session.run} reload={reload} checkVersion={check}
          storageError={!!settingsError} layout={progress.layout}
          examNotice={room?.member.training.notification && !passes.isSaved(session.id) &&
            (lessons[session.id].exam?.dan
              ? <TrainingOptIn room={room} dan target={requested("danNotifyTarget")} change={target => changeNotice("danNotifyTarget", target)} />
              : <TrainingOptIn room={room} target={requested("notifyTarget")} change={target => changeNotice("notifyTarget", target)} />)}
          cheers={cheers} cheer={progress.cheer} cheerStyle={progress.cheerStyle} voice={voice} player={player} onCheer={store}
          onGuide={guide => store({ guide })}
          onLayout={layout => store({ layout })}
          onExit={exit}
          onStart={() => usage("start", session.id)}
          onDone={run => {
            usage("finish", session.id);
            if (!currentMember(room) || writer.checkForClear()) return;
            const { passed } = result(session.id, run);
            if (passed && !session.review) passes.report(session.id, run);
            const change: ProgressChange = {
              lesson: session.id, review: !!session.review, pass: passed ? run.guided ? "guided" : "solo" : null, misses: run.misses,
            };
            const next = applyChange(progress, change);
            const stage = lessons[session.id].stage;
            const opened = !achieved(progress, stage) && achieved(next, stage)
              ? stages.filter(s => lockedBy(progress, s) && !lockedBy(next, s)).map(label) : undefined;
            const cheer = progress.cheer ? cheers.finish(run.misses, previousMisses(progress, session.id), progress.cheerStyle) : undefined;
            player.play(cheer && voice?.clips.get(cheer.id), { kind: "result" });
            store(change);
            // A synchronous write can discover a clear and end this run.
            setSession(current => current === session ? { ...session, run, done: true, opened, cheer } : current);
            window.scrollTo(0, 0);
          }} />
        : <CourseList progress={progress} access={access} markStatus={passes.markStatus} store={store} start={start} startButton={startButton} inRoom={!!room}
            settings={<TrainingSettings storageError={!!settingsError} guide={progress.guide} layout={progress.layout}
              cheer={progress.cheer} cheerStyle={progress.cheerStyle} voice={voice} player={player} onCheer={store}
              onGuide={guide => store({ guide })} onLayout={layout => store({ layout })} />} />}
      <UsageNotice page="practice" />
      {!active && <>
        <nav className="my-6 flex flex-wrap items-center gap-4 text-sm" aria-label="練習後の移動">
          {returnTo && <Link className="action-link" to={returnTo}><span>元のルームに戻る</span></Link>}
          <span>公開コースへ</span>
          {CHALLENGE_IDS.map(id => <Link className="action-link" key={id} to={CHALLENGES[id].path}>
            <span>{CHALLENGES[id].label}</span>
          </Link>)}
        </nav>
        {!session && <div className="border-t border-rule pt-4 text-xs leading-6 text-ink-muted">
          {room ? "練習履歴を消してもルームの合格記録は残ります。番付への登録はありません。"
            : warning ? "番付への登録や自動通知はありません。" : "練習の記録はこのブラウザだけに保存します。番付への登録や自動通知はありません。"}
          共有端末ではほかの人にも見えます。{" "}
          {erase}
        </div>}
      </>}
    </div>
  );
}
