import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, LockKeyhole, LockKeyholeOpen } from "lucide-react";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { UsageNotice } from "../components/UsageNotice";
import { useUsage } from "../lib/usage";
import { Link } from "../lib/router";
import { scrollWithinPage } from "../lib/page-scroll";
import { CHALLENGES, CHALLENGE_IDS } from "../lib/challenges";
import { soundEngine } from "../lib/sound";
import { begin, first, layoutFromShortcut, lessons, stages, result, reviewLesson, type Lesson, type Run } from "./lessons";
import { examSize, stageLabel as label, type Stage } from "./plan";
import {
  achieved, applyChange, bestPass, createProgressWriter, listenForProgress, lockedBy, nextStep,
  readProgress, syncHistory, type Progress, type ProgressChange,
} from "./progress";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { LayoutPicker } from "./LayoutPicker";
import { createCheers, type Cheer } from "./cheers";
import { createCheerPlayer, voices } from "./cheer-voices";
import { Practice } from "./Practice";
import { TrainingSettings } from "./TrainingSettings";
import { TrainingShare } from "./TrainingShare";
import { RoomNotice, TrainingOptIn, useRoomPasses, type TrainingRoom } from "./RoomTraining";
import "./training.css";

export { GuideCheers } from "./GuideCheers";

type Session = { id: Lesson; run: Run; done: boolean; cheer?: Cheer; opened?: string[] };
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

type Navigation = { progress: Progress; start: (id: Lesson, guide?: boolean) => void };
function Section({ stage, progress, start }: Navigation & { stage: Stage }) {
  const { grade, dan, exam, lessons: items } = stage;
  const marks = exam && progress.exams[exam.id];
  const locked = !!lockedBy(progress, stage);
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
          <LockKeyhole size={14} />{label(prerequisite)}{prerequisite.exam ? "の力だめしに合格すると開きます" : "を終えると開きます"}
        </p>}
      </div>
      {(stage.branch || dan) && <p className="drill-grade-info mt-2 text-sm text-ink-muted">{stage.note}</p>}
      <div className="my-3 grid gap-x-6 sm:grid-cols-2">
        {items.map(({ id, title }) => (
          <button className="drill-item" key={id} disabled={locked} onClick={() => start(id)}>
            {title}
            {progress.completed.includes(id) ? <Check size={17} aria-label="練習済み" /> : !locked && <ChevronRight size={16} />}
          </button>
        ))}
      </div>
      {exam && <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="drill-grade-info text-xs text-ink-muted">
          <p>{examSize(exam)}・{dan && "ガイドなし・"}正確率 {exam.threshold}% 以上で合格</p>
          <p className={locked ? "mt-1" : "mt-1 text-pine"}>{marks?.length
            ? "合格　" + marks.map(m => m === "guided" ? "ガイドあり" : "ガイドなし").join(" ／ ")
            : marks === null ? "未受験" : "受験済み"}</p>
        </div>
        <button disabled={locked} className={secondary} onClick={() => start(exam.id)}>{lessons[exam.id].title}</button>
      </div>}
    </section>
  );
}

function Summary({ session: { id, run, opened, cheer }, start, exit, progress, receipt }: Navigation & {
  session: Session; exit: () => void; receipt?: React.ReactNode;
}) {
  const { accuracy, passed, speed } = result(id, run);
  const { stage, exam, practice, finalExam } = lessons[id];
  const next = nextStep(progress, id);
  // Repeat an unassisted room attempt without changing the preference for other lessons.
  const repeat = () => start(id, run.guided && progress.guide);
  const alt = lessons[id].alternative;
  const alternative = alt && !lockedBy(progress, lessons[alt].stage) ? alt : undefined;
  const nextStage = next ? lessons[next].stage : null;
  const advance = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Let the focused button handle Space natively, including after Tab navigation.
  useEffect(() => {
    (advance.current ?? heading.current)?.focus({ preventScroll: true });
  }, []);
  const missed = run.reviewKey;
  const review = missed && reviewLesson(stage, missed);
  const message = practice?.done ?? (exam ? passed ? `${label(stage)}に合格しました` : "力だめしの記録"
    : "最後まで打てました");
  return (
    <section className="drill-sheet text-center">
      <p className="text-sm font-bold text-pine">{lessons[id].title}</p>
      <h2 id="training-result" ref={heading} tabIndex={-1} aria-live="polite" className="outline-none my-4 text-xl font-bold sm:text-2xl">{message}</h2>
      {passed && !next && stage.dan && <p className="mb-4 font-bold text-pine">基礎練習の最高段位です。お疲れさまでした！</p>}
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
          {review && <button className="drill-link ml-3" onClick={() => start(review.id)}>このキーを復習する</button>}
        </p>
      )}
      {opened && (opened.length > 0 || stage.branch) && <p className="mt-4 inline-flex items-center gap-2 font-bold text-pine" role="status">
        <LockKeyholeOpen size={18} />実績解除　{opened.length ? opened.join("と") + "が開きました" : label(stage)}
      </p>}
      {next && next === finalExam && <p className="mt-4 text-sm">
        {stage.dan ? "力だめしでは、キーと指のガイドが消えます。" :
          lessons[id].next ? "力だめしに合格すると、次の練習が開きます。" : "力だめしに合格すると、腕前に記録されます。"}
      </p>}
      <div className="my-6 flex flex-wrap justify-center gap-4">
        {passed && !next && stage.dan && <Link className={primary} to="/practice">自主練へ<PageLinkIcon /></Link>}
        {next && nextStage && (
          <button ref={advance} className={primary} aria-describedby="training-result" onClick={next === id ? repeat : () => start(next)}>
            <kbd aria-hidden="true" className="keycap-badge-on-pine">Space</kbd>
            {next === id ? "もう一度挑戦する" : lessons[next].practice?.startLabel ?? (nextStage === stage ? lessons[next].title
              : nextStage.branch ? nextStage.title : `${label(nextStage)}の練習へ`)}
            <ArrowRight size={15} />
          </button>
        )}
        {next && alternative && <button className={secondary} onClick={() => start(alternative)}>
          {label(lessons[alternative].stage)}　{lessons[alternative].stage.title}
        </button>}
        {finalExam && next !== finalExam && <button className={secondary} onClick={() => start(finalExam)}>{lessons[finalExam].title}</button>}
        {exam && <button className={secondary} onClick={() => start(stage.lessons[0].id)}>{label(stage)}を復習する</button>}
        {next !== id && <button className={secondary} onClick={repeat}>もう一度</button>}
      </div>
      {passed && <><div className="mb-4">{receipt}</div><TrainingShare examId={id} guided={run.guided} /></>}
      <button className="drill-link" onClick={exit}>練習一覧へ</button>
    </section>
  );
}

function CourseList({ progress, start, store, startButton, inRoom, settings }: Navigation & {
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
  const item = lessons[resume ?? first];
  const { id, stage, exam } = item;
  const last = stage.lessons.at(-1)!.id;
  const review = !lessons[last].next &&
    id === stage.lessons[0].id && (progress.completed.includes(last) ||
      !!(stage.exam && progress.exams[stage.exam.id]?.length));
  // A shuffled sentence test has no first prompt until the learner starts it.
  const examples = exam?.dan ? "fj" : item.practice?.add || item.practice?.words[0].guide || item.keys;
  return <>
    <section className="drill-sheet @container grid grid-cols-1 items-center gap-x-7 md:grid-cols-[4fr_5fr]">
      <div className="drill-heading col-span-full @max-[14rem]:flex-wrap">
        <p className="text-sm font-bold text-pine">{resume ? `前回の続き　／　${label(stage)}`
          : `${label(stage)}　／　最初の${item.practice!.words.map(w => w.guide).join("").length}文字`}</p>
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
          <button ref={startButton} className={`${primary} max-w-full flex-wrap`} onClick={() => start(id)} aria-describedby={inRoom ? "drill-room-info" : "drill-personal-info"}>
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
        <KeyboardDiagram active={examples} layout={progress.layout} />
        <p className="mt-4 text-center text-xs text-ink-muted">左手の人差し指は F　／　右手の人差し指は J</p>
      </div>
    </section>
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
          {lockedBy(progress, s) ? <LockKeyhole size={13} aria-label="未解除" /> : achieved(progress, s) && <Check size={15} />}
          {label(s)}
        </button>)}
      </div>)}
    </nav>
    {basics.map(s => <Section key={s.lessons[0].id} stage={s} progress={progress} start={start} />)}
    {dans.length > 0 && <>
      <h2 className="mt-9 border-l-4 border-pine pl-3 text-lg font-bold">段位に挑戦</h2>
      <p className="mt-3 text-sm leading-6 text-ink-muted">
        1級に合格すると初段が開きます。ふだんの練習ではガイドを使えます。段位の力だめしでは、キーと指のガイドが消えます。
      </p>
    </>}
    {dans.map(s => <Section key={s.lessons[0].id} stage={s} progress={progress} start={start} />)}
  </>;
}

export default function TrainingPage({ room }: { room?: TrainingRoom }) {
  const [writer] = useState(createProgressWriter);
  const [progress, setProgress] = useState(() => readProgress(room?.member));
  const [cheers] = useState(() => createCheers());
  const [player] = useState(createCheerPlayer);
  const voice = voices.find(item => item.id === progress.cheerVoice);
  const passes = useRoomPasses(room, progress, start, writer.history);
  const [warning, setWarning] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    soundEngine.preload();
    const silence = () => {
      if (document.hidden) {
        soundEngine.stopPreview();
        player.stop();
      }
    };
    document.addEventListener("visibilitychange", silence);
    return () => {
      document.removeEventListener("visibilitychange", silence);
      soundEngine.stopPreview();
      player.stop();
    };
  }, [player]);
  const pending = useRef(0);
  const onStorage = useEffectEvent((cleared: boolean) => {
    if (cleared) {
      resetHistory();
      return;
    }
    const saved = writer.read(room?.member);
    setProgress(prev => syncHistory(prev, saved));
  });
  useEffect(() => listenForProgress(room?.member.id, onStorage, writer.history), [room?.member.id, writer]);
  useEffect(() => {
    if (!session) startButton.current?.focus({ preventScroll: true });
  }, [session]);

  const active = session && !session.done;
  const exam = session && !!lessons[session.id].exam;
  const usage = useUsage(!session ? null : room ? (exam ? "roomExam" : "roomLesson") : (exam ? "exam" : "lesson"),
    session?.id, !!active);
  const from = window.history.state?.trainingFrom;
  const returnTo = room?.returnTo ?? (typeof from === "string" && /^\/r\/[a-zA-Z0-9_-]+(?:\?packId=[\w%.-]+)?$/.test(from) ? from : null);

  function store(change: ProgressChange) {
    setProgress(prev => applyChange(prev, change));
    pending.current++;
    void writer.update(room?.member, change).then(saved => {
      pending.current--;
      if (pending.current) return;
      if (saved) {
        const latest = readProgress(room?.member);
        setProgress(prev => syncHistory(prev, latest));
      }
      setWarning(saved ? "" : "このブラウザに進捗を保存できません。練習は続けられます。");
    });
  }

  function start(id: Lesson, guide?: boolean) {
    const current = writer.checkForClear() ? restoredProgress() : progress;
    if (lockedBy(current, lessons[id].stage)) return;
    void soundEngine.prepare();
    // A room retry can start without a guide. Only the settings switch changes the preference.
    store({ resume: id });
    player.stop();
    cheers.resetRun();
    setSession({ id, run: begin(id, guide ?? current.guide), done: false });
    window.scrollTo(0, 0);
  }
  function exit() {
    player.stop();
    setSession(null);
    window.scrollTo(0, 0);
  }
  function restoredProgress() {
    return readProgress(room && {
      ...room.member, training: { ...room.member.training, passes: passes.savedPasses() },
    });
  }
  function resetHistory() {
    player.stop();
    setSession(null);
    writer.discard();
    passes.clearRetries();
    setProgress(restoredProgress());
    setWarning("");
  }
  async function clearHistory() {
    const message = room ? "このブラウザでの練習履歴と通知の選択を消しますか？ ルームに記録した合格は残ります。"
      : "このブラウザの基礎練習の進捗と腕前を消しますか？";
    if (!window.confirm(message)) return;
    const before = writer.history.clears;
    if (await writer.update(room?.member, null)) resetHistory();
    else if (writer.history.clears !== before) {
      setWarning("履歴をリセットしましたが、端末からの削除は完了していません。保存できる状態でもう一度消去してください。");
    } else setWarning("保存済みの記録を消去できませんでした。");
  }

  return (
    <div className="drill mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-9">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <h1 className="border-l-4 border-pine pl-3 text-xl font-bold sm:text-2xl">基礎練習</h1>
        {!active && <Rank exams={progress.exams} />}
      </header>
      {warning && <p role="alert" className="mb-3 text-sm text-shu">{warning}</p>}
      {!session && !room && <p id="drill-personal-info" className="mb-4 text-sm leading-6 text-ink-muted">
        <strong className="text-pine">個人練習</strong>　記録はこのブラウザだけに残り、チームには通知されません。
        {returnTo && <> <Link className="drill-link" to={returnTo}>ルームに入室する</Link></>}
      </p>}
      {!session && room && <>
        <RoomNotice room={room} storageRestored={passes.storageRestored} target={progress.notifyTarget}
          danTarget={progress.danNotifyTarget} changeDan={danNotifyTarget => store({ danNotifyTarget })}
          change={notifyTarget => store({ notifyTarget })} />
        {passes.status()}
      </>}
      {session ? session.done ? <Summary session={session} progress={progress} start={start} exit={exit}
        receipt={passes.status(session.id)} /> :
        <Practice id={session.id} initial={session.run} storageError={!!warning} layout={progress.layout}
          examNotice={room?.member.training.notification && !passes.isSaved(session.id) &&
            (lessons[session.id].exam?.dan
              ? <TrainingOptIn room={room} dan target={progress.danNotifyTarget} change={danNotifyTarget => store({ danNotifyTarget })} />
              : <TrainingOptIn room={room} target={progress.notifyTarget} change={notifyTarget => store({ notifyTarget })} />)}
          cheers={cheers} cheer={progress.cheer} cheerStyle={progress.cheerStyle} voice={voice} player={player} onCheer={store}
          onGuide={guide => store({ guide })}
          onLayout={layout => store({ layout })}
          onExit={exit}
          onStart={() => usage("start", session.id)}
          onDone={run => {
            usage("finish", session.id);
            if (writer.checkForClear()) return;
            const { passed } = result(session.id, run);
            if (passed) passes.report(session.id, run);
            const change: ProgressChange = {
              lesson: session.id, pass: passed ? run.guided ? "guided" : "solo" : null, misses: run.misses,
            };
            const next = applyChange(progress, change);
            const stage = lessons[session.id].stage;
            const opened = !achieved(progress, stage) && achieved(next, stage)
              ? stages.filter(s => lockedBy(progress, s) && !lockedBy(next, s)).map(label) : undefined;
            const cheer = progress.cheer ? cheers.finish(run.misses, progress.lastMisses[session.id], progress.cheerStyle) : undefined;
            player.play(cheer && voice?.clips.get(cheer.id), { kind: "result" });
            store(change);
            setSession({ ...session, run, done: true, opened, cheer });
            window.scrollTo(0, 0);
          }} />
        : <CourseList progress={progress} store={store} start={start} startButton={startButton} inRoom={!!room}
            settings={<TrainingSettings storageError={!!warning} guide={progress.guide} layout={progress.layout}
              cheer={progress.cheer} cheerStyle={progress.cheerStyle} voice={voice} player={player} onCheer={store}
              onGuide={guide => store({ guide })} onLayout={layout => store({ layout })} />} />}
      <UsageNotice page="practice" />
      {!active && <>
        <nav className="my-6 flex flex-wrap items-center gap-4 text-sm" aria-label="練習後の移動">
          {returnTo && <Link className={secondary} to={returnTo}>元のルームに戻る</Link>}
          <span>公開コースへ</span>
          {CHALLENGE_IDS.map(id => <Link className="drill-link" key={id} to={CHALLENGES[id].path}>{CHALLENGES[id].label}</Link>)}
        </nav>
        {!session && <div className="border-t border-rule pt-4 text-xs leading-6 text-ink-muted">
          {room ? "練習履歴を消してもルームの合格記録は残ります。番付への登録はありません。"
            : "練習の記録はこのブラウザだけに保存します。番付への登録や自動通知はありません。"}
          共有端末ではほかの人にも見えます。{" "}
          <button className="drill-link" onClick={clearHistory}>
            {room ? "このブラウザの練習履歴を消す" : "基礎練習の記録を消す"}
          </button>
        </div>}
      </>}
    </div>
  );
}
