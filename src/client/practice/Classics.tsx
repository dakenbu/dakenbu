import { useEffect, useRef, useState, type RefObject } from "react";
import { ogura, type OguraPoem } from "../../shared/ogura";
import { karutaPath, oguraStoryPath } from "../../shared/page-routes";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { keepTypingFocus } from "../components/TypingGame";
import { keyCodeForSound } from "../components/useTypingInput";
import { Link } from "../lib/router";
import { soundEngine } from "../lib/sound";
import { AutoReading, Listen, useOguraAudio, type OguraAudio } from "./OguraAudio";
import { OguraSources } from "./OguraSources";
import { OguraMenu, kimariNote } from "./OguraMenu";
import { OguraPaper, OguraTyping } from "./OguraTyping";
import { loadProgress, openedProgress, progressDeleted, readProgress, refreshProgress, saveCurrent, saveProgress, selectPoems, type Filters } from "./ogura-progress";
import { kanaRequirements, PracticeMethod, type PersonalMethod } from "../components/PracticeMethod";
import { authorReadings, modes, type Action, start, update, type Mode, type Round } from "./classics.ts";
import "./classics.css";

function title(item: OguraPoem, mode: Mode, visible: boolean) {
  if (!visible && mode === "kimari") return "小倉百人一首";
  const author = !visible && mode === "author" ? "" : "　" + item.author;
  return `小倉百人一首　第${item.number}番${author}`;
}

function Exercise({ round, completed, dispatch, next, close, audio, startedByClick }: {
  round: Round; completed: number; dispatch: (action: Action) => void; next: () => void; close: () => void;
  audio?: OguraAudio;
  startedByClick: RefObject<boolean>;
}) {
  const [vertical, setVertical] = useState(false);
  const { item, mode, status, usedModel, answer } = round;
  const done = status === "done";
  const finished = mode === "hundred" && item.number === ogura.length && completed === ogura.length;
  const visible = usedModel || done;

  // The input unmounts on the final press. Keep its keyup through the result.
  useEffect(() => {
    const release = (event: KeyboardEvent) => {
      if (event.code && event.code !== "Unidentified") soundEngine.release(event.code);
      else if (/^[ -~]$/.test(event.key)) soundEngine.release(keyCodeForSound(event.key));
    };
    const cancel = () => soundEngine.cancelPending();
    window.addEventListener("keyup", release);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);

  return <article className={done ? "classic-sheet ogura-result" : "classic-sheet"} onMouseDownCapture={e => {
    // Start/retry/next can move a control or link under the second press. Keep
    // focus before the browser blurs the new input, then cancel the click.
    if (e.detail === 1) startedByClick.current = false;
    else if (e.detail > 1 && startedByClick.current) keepTypingFocus(e);
  }} onClickCapture={e => {
    if (e.detail <= 1) {
      startedByClick.current = false;
      return;
    }
    if (startedByClick.current) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // A second click can change direction or stop a reading immediately.
    if (e.target instanceof Element && e.target.closest("button:not([aria-pressed], [data-listening])")) {
      e.stopPropagation();
    }
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{title(item, mode, visible)}
        {done && mode === "author" &&
          <span className="block text-balance font-normal text-ink-muted">{authorReadings(item).join("／")}</span>}
        <span className="block text-sm text-pine">{modes[mode]}</span>
      </h3>
      <div role="group" aria-label="書字方向" className="flex gap-2">
        {[false, true].map(value => <button key={String(value)} type="button" aria-pressed={vertical === value}
          className={vertical === value ? "btn-scissor" : "btn-scissor-light"}
          onMouseDown={done ? undefined : keepTypingFocus}
          onClick={() => setVertical(value)}><span>{value ? "縦書き" : "横書き"}</span></button>)}
      </div>
    </div>
    {mode === "kimari" && <p className="text-sm">{kimariNote}</p>}
    {mode === "hundred" && <p>{completed} / 100首 完了</p>}
    {done ? <>
      <OguraPaper round={round} vertical={vertical} />
      {answer && !("kana" in answer) && answer.missedOnFinish &&
        <p aria-live="polite" className="font-bold text-shu">最後の入力にミスがありました。</p>}
      <p role="status" className="mb-3 text-lg font-bold text-pine">{usedModel ? "手本使用" : "自力で正解"}</p>
      {finished && <p>百首通しを完走しました</p>}
    </> : <OguraTyping round={round} vertical={vertical} close={close} player={audio?.player}
      complete={answer => dispatch({ type: "complete", answer })} />}
    <div className={`flex flex-wrap items-center gap-x-3 ${audio ? "ogura-actions" : "mb-3 gap-y-3"}`}>
      {done && !finished &&
        <button type="button" className="btn-keycap min-h-11 px-4 py-2"
          onClick={e => {
            startedByClick.current = e.detail === 1;
            if (mode === "hundred") next();
            else dispatch({ type: "retry" });
          }}>
          {mode === "hundred" ? "次へ" : "もう一度"}
        </button>}
      {!visible && <button type="button" className="action-link" onMouseDown={keepTypingFocus}
        onClick={() => dispatch({ type: "show" })}><span>答えを見る</span></button>}
      <button type="button" className="action-link" onMouseDown={!done && round.method === "kana" ? keepTypingFocus : undefined}
        onClick={close}><span>練習を閉じる</span></button>
      {audio && <Listen audio={audio} round={round} />}
    </div>
    <OguraSources item={mode === "kimari" && !visible ? undefined : item} />
  </article>;
}

export default function Classics({ choice }: { choice: PersonalMethod }) {
  const [round, setRound] = useState<Round | { status: "stopped"; mode: Mode; retried?: boolean }>();
  const [session, setSession] = useState(loadProgress);
  const opened = useRef<ReturnType<typeof openedProgress>>({ lap: null, recordId: undefined });
  const [open, setOpen] = useState(false);
  const audio = useOguraAudio();
  const startedByClick = useRef(false);
  const { progress } = session;

  // Adopt the first identified record once, including after a failed
  // initial write. Never follow a later replacement for this question.
  function bindRecord(current: typeof session) {
    if (current.screenOnly || opened.current.screenOnly || opened.current.recordId || opened.current.lap === "deleted") return;
    opened.current = openedProgress(current);
  }

  useEffect(() => {
    if (round && round.status !== "stopped") bindRecord(session);
  }, [round?.mode, session]);

  // Observe changes even while the menu is folded.
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      // Only a known legacy record needs the notification to detect
      // deletion. A delayed event says nothing about an unidentified one.
      if (progressDeleted(event) && opened.current.recordId === "legacy") {
        opened.current.lap = "deleted";
      }
      setSession(current => refreshProgress(current, event));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  const idle = !round || round.status === "done";
  useEffect(() => {
    if (!open) return;
    const refresh = () => setSession(refreshProgress);
    const events = ["focus", "pageshow"];
    refresh();
    for (const event of events) window.addEventListener(event, refresh);
    return () => {
      for (const event of events) window.removeEventListener(event, refresh);
    };
  }, [idle, open]);

  function close() {
    audio?.player.stop();
    setSession(refreshProgress);
    setRound(undefined);
  }

  function beginHundred(restart: boolean, method = choice.method) {
    const current = refreshProgress(session);
    const finished = current.progress.completed === ogura.length;
    // A stale start or next button must not reset a completed run.
    if (finished && (!restart || current.progress.lap !== progress.lap)) {
      setSession(current);
      close();
      return;
    }
    const initial = start(ogura[finished ? 0 : current.progress.completed], "hundred", method);
    launch(initial, saveCurrent(current, initial, finished));
  }

  function begin(item: OguraPoem, mode: Mode, filters?: Filters) {
    const initial = start(item, mode, choice.method);
    const current = refreshProgress(session);
    if ((filters?.weak || filters?.status)
      && !selectPoems(current.progress, mode, filters).some(poem => poem.id === item.id)) {
      setSession(current);
      return;
    }
    launch(initial, saveCurrent(current, initial));
  }

  function launch(initial: Round, current: typeof session) {
    void soundEngine.prepare();
    audio?.player.begin(initial, audio.auto, !round);
    setSession(current);
    opened.current = openedProgress(current);
    setRound(initial);
  }

  function dispatch(action: Action) {
    if (!round || round.status === "stopped") return;
    const result = update(round, action);
    if (result !== round && action.type === "retry") {
      void soundEngine.prepare();
      audio?.player.begin(result, audio.auto, false);
      const current = saveCurrent(refreshProgress(session), result);
      opened.current = openedProgress(current);
      setSession(current);
    } else if (result !== round && (action.type === "show" || result.status === "done")) {
      if (result.status === "done") audio?.player.stop();
      const { stopped, ...saved } = saveProgress(session, result, false, opened.current);
      setSession(saved);
      if (stopped) {
        setRound({ status: "stopped", mode: result.mode });
        return;
      }
      if (action.type === "show") {
        // A reveal during corruption stays local through completion,
        // even if this question started with a known record.
        if (saved.screenOnly) opened.current = openedProgress(saved);
        else if (saved.previous !== undefined) bindRecord(saved);
      }
    }
    setRound(result);
  }

  const solo = <section className="classics" aria-label="一人練習" onClickCapture={e => {
    // A menu click can mount Listen under the pointer before the next press.
    if (!round) startedByClick.current = !!audio?.player.hasVoice && e.detail === 1;
  }}>
    {!round && <div className="mb-5"><PracticeMethod choice={choice} /></div>}
    {round?.status !== "stopped" &&
      <p className="mb-3 text-sm text-ink-muted">
        {!round && choice.method === "kana" && kanaRequirements}
        <span className="inline-block max-w-full">本文は縦書きにもできます。</span>
      </p>}
    {round ? <h2 className="sr-only">一人練習</h2> : <h2>
      <button type="button" className="classic-choice w-full text-left font-bold text-pine"
        aria-expanded={open} onClick={() => setOpen(!open)}>一人練習　{open ? "閉じる" : "開く"}</button>
    </h2>}
    {open && <>
      {!round && <p className="text-sm">保存できる場合は、百人一首の進捗をこのブラウザに保存し、同じブラウザを使う人と共有します。入力した文字は保存しません。</p>}
      {session.previous === undefined && round?.status !== "stopped" &&
        <p role="alert" className="text-shu">{session.pendingAfterReload
          ? "未保存の記録があります。次の練習で保存を試みます。"
          : "現在、進捗を保存できません。"}</p>}
      <OguraMenu progress={progress} disabled={!!choice.restore} playing={!!round}
        autoReading={audio && <AutoReading audio={audio} />}
        refresh={() => setSession(refreshProgress)} begin={begin} beginHundred={beginHundred}>
        <details><summary className="cursor-pointer py-2 text-xs text-pine">出典と利用条件</summary>
          <OguraSources /></details>
      </OguraMenu>
    </>}
    {round?.status === "stopped" ? <article className="classic-sheet">
      <p role="alert" className="mb-2 text-shu">
        <span className="inline-block">{round.retried ? "まだ進捗を読み込めません。" : "進捗を読み込めませんでした。"}</span>
        <span className="inline-block">そのため、今回の回答は</span>
        <span className="inline-block">記録していません。</span>
      </p>
      <p className="mb-3 text-sm">進捗を読み込めたら、<span className="inline-block">一覧から再開できます。</span></p>
      <button type="button" autoFocus className="btn-keycap min-h-11 px-4 py-2"
        onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
        onClick={e => {
          if (e.detail > 1) return;
          const current = readProgress(session, true);
          if (!current) {
            setRound({ ...round, retried: true });
            return;
          }
          setSession(current);
          setRound(undefined);
        }}>進捗を再読み込み</button>
    </article> : round && <Exercise round={round} completed={progress.completed} dispatch={dispatch} close={close} audio={audio}
      startedByClick={startedByClick} next={() => beginHundred(false, round.method)} />}
  </section>;
  return <>
    {solo}
    {!round && <>
      <section className="classic-choice">
        <h2 className="font-bold text-pine">物語で学ぶ百人一首</h2>
        <p className="mt-1 text-sm">
          <span className="inline-block max-w-full">読むところと打つところがあります。</span>
          <span className="inline-block max-w-full">言葉を打つと、絵が動きます。</span>
        </p>
        <Link to={oguraStoryPath} className="action-link"><span>第17番　二本の指<PageLinkIcon /></span></Link>
      </section>
      <Link to={karutaPath}
        className="classic-choice flex min-h-11 items-center gap-2 font-bold text-pine hover:bg-pine-tint focus-visible:outline-pine">
        <h2>打鍵かるた　2人で対戦</h2><PageLinkIcon />
      </Link>
    </>}
  </>;
}
