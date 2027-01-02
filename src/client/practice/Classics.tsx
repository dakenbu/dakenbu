import { OguraCommentary } from "./OguraCommentary";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ogura, type OguraPoem } from "../../shared/ogura";
import { karutaPath, matchPage, oguraAllPath, oguraPath, oguraPracticePath, oguraStoryPath, type OguraTarget } from "../../shared/page-routes";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { keepTypingFocus } from "../components/TypingGame";
import { keyCodeForSound } from "../components/useTypingInput";
import { Link, navigate } from "../lib/router";
import { soundEngine } from "../lib/sound";
import { Listen, useOguraAudio, type OguraAudio } from "./OguraAudio";
import type { OguraStart } from "./ogura-audio";
import { OguraSources } from "./OguraSources";
import { HundredStart, OguraMenu, kimariNote } from "./OguraMenu";
import { OguraPaper, OguraTyping } from "./OguraTyping";
import { loadProgress, openedProgress, progressDeleted, readProgress, refreshProgress, saveCurrent, saveProgress, selectPoems, type Filters, type Progress } from "./ogura-progress";
import { kanaRequirements, PracticeMethod, type PersonalMethod } from "../components/PracticeMethod";
import { authorReadings, modes, type Action, start, update, type Mode, type Round } from "./classics.ts";
import "./classics.css";

function title(item: OguraPoem, mode: Mode, visible: boolean) {
  if (!visible && mode === "kimari") return "小倉百人一首";
  const author = !visible && mode === "author" ? "" : "　" + item.author;
  return `小倉百人一首　第${item.number}番${author}`;
}

function Exercise({ round, progress, dispatch, next, onHundredSpace, move, close, audio, startedByClick }: {
  onHundredSpace: () => void;
  round: Round; progress: Progress; dispatch: (action: Action) => void; next: (restart?: Progress) => void; close: () => void;
  move: (number: number, mode: Exclude<Mode, "hundred">) => void;
  audio?: OguraAudio;
  startedByClick: RefObject<boolean>;
}) {
  const [vertical, setVertical] = useState(false);
  const { item, mode, status, usedModel, answer } = round;
  const done = status === "done";
  const finished = mode === "hundred" && item.number === ogura.length && progress.completed === ogura.length;
  const visible = usedModel || done;

  const nextButton = useRef<HTMLButtonElement>(null);
  const canAdvance = done && !finished;
  useLayoutEffect(() => {
    if (!canAdvance) return;
    const advance = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== " " || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const button = nextButton.current;
      if (!button || (document.activeElement !== document.body && document.activeElement !== button)) return;
      // Cancel scrolling and the focused button's native click on keyup.
      event.preventDefault();
      if (event.repeat) return;
      if (mode === "hundred" && document.activeElement === document.body) onHundredSpace();
      else button.click();
    };
    window.addEventListener("keydown", advance);
    return () => window.removeEventListener("keydown", advance);
  }, [canAdvance, mode, onHundredSpace]);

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
    {mode === "hundred" && <p>{progress.completed} / 100首 完了</p>}
    {done ? <>
      <OguraPaper round={round} vertical={vertical} />
      {answer && !("kana" in answer) && answer.missedOnFinish &&
        <p aria-live="polite" className="font-bold text-shu">最後の入力にミスがありました。</p>}
      <p role="status" className="mb-3 text-lg font-bold text-pine">{usedModel ? "手本使用" : "自力で正解"}</p>
      {finished && <HundredStart progress={progress} disabled={false} beginHundred={next} />}
    </> : <OguraTyping key={item.id} round={round} vertical={vertical} close={close} player={audio?.player}
      complete={answer => dispatch({ type: "complete", answer })} />}
    <div className={`flex flex-wrap items-center gap-x-3 ${audio ? "ogura-actions" : "mb-3 gap-y-3"}`}>
      {done && mode !== "hundred" &&
        <button type="button" className="btn-keycap-light min-h-11 px-4 py-2"
          onClick={e => {
            startedByClick.current = e.detail === 1;
            dispatch({ type: "retry" });
          }}>もう一度</button>}
      {canAdvance &&
        <button ref={nextButton} type="button" className="btn-keycap min-h-11 px-4 py-2"
          onClick={e => {
            startedByClick.current = e.detail === 1;
            if (mode === "hundred") next();
            else move(item.number % ogura.length + 1, mode);
          }}>
          {mode === "hundred" ? "次へ" : "次の番へ"}
        </button>}
      {done && mode !== "hundred" &&
        <button type="button" className="btn-keycap-light min-h-11 px-4 py-2"
          onClick={e => {
            startedByClick.current = e.detail === 1;
            const others = ogura.filter(poem => poem.number !== item.number);
            move(others[Math.floor(Math.random() * others.length)].number, mode);
          }}>ランダムに一首</button>}
      {!visible && <button type="button" className="action-link" onMouseDown={keepTypingFocus}
        onClick={() => dispatch({ type: "show" })}><span>答えを見る</span></button>}
      <button type="button" className="action-link" onMouseDown={!done && round.method === "kana" ? keepTypingFocus : undefined}
        onClick={close}><span>練習を閉じる</span></button>
      {audio && <Listen audio={audio} round={round} />}
      {(mode === "full" || done) && item.id === "ogura-017" && item.number === 17 &&
        <Link to={oguraStoryPath} className="action-link"><span>物語「二本の指」<PageLinkIcon /></span></Link>}
    </div>
    {done && <OguraCommentary item={item} />}
    <OguraSources item={mode === "kimari" && !visible ? undefined : item} />
  </article>;
}

export default function Classics({ choice, target }: { choice: PersonalMethod; target?: OguraTarget }) {
  const [round, setRound] = useState<Round | { status: "stopped"; mode: Mode; retried?: boolean }>();
  const [session, setSession] = useState(loadProgress);
  const opened = useRef<ReturnType<typeof openedProgress>>({ lap: null, recordId: undefined });
  const [open, setOpen] = useState(!!target);
  const active = useRef<OguraTarget | undefined>(undefined);
  const pendingStart = useRef<{ path: string; restart?: Progress; method?: Round["method"] } | undefined>(undefined);
  const provisional = useRef<Round | undefined>(undefined);
  const audio = useOguraAudio();
  const player = audio?.player;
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
    navigate(oguraPath);
  }

  // null is a confirmed empty store. A failed write also retains its read baseline.
  function hasReadProgress(current: typeof session) {
    return current.previous !== undefined || current.pausedAt !== undefined;
  }

  function beginHundred(restart?: Progress, { method = choice.method, current = refreshProgress(session), reason = "continue" }: {
    method?: Round["method"]; current?: typeof session; reason?: OguraStart;
  } = {}) {
    const finished = current.progress.completed === ogura.length;
    // A stale start or next button must not reset a completed run.
    if (finished && (!restart || current.progress.lap !== restart.lap || current.progress.recordId !== restart.recordId)) {
      player?.stop();
      setSession(current);
      setRound(undefined);
      return;
    }
    const initial = start(ogura[finished ? 0 : current.progress.completed], "hundred", method);
    provisional.current = !current.screenOnly && !hasReadProgress(current) ? initial : undefined;
    launch(initial, saveCurrent(current, initial, finished), reason);
  }

  // Only the first successful refresh can move an untouched provisional question.
  useLayoutEffect(() => {
    if (!round || provisional.current !== round || !hasReadProgress(session)) return;
    provisional.current = undefined;
    if (round.item.number !== progress.completed + 1) {
      beginHundred(undefined, { method: round.method, current: session, reason: "correct" });
    }
  }, [round, session]);

  function openPractice(path: string, options: { restart?: Progress; method?: Round["method"] } = {}) {
    // Keep the gesture and the restart snapshot out of the history entry.
    pendingStart.current = { path, ...options };
    navigate(path);
  }

  function begin(item: OguraPoem, mode: Exclude<Mode, "hundred">, filters?: Filters) {
    if (filters?.weak || filters?.status) {
      const current = refreshProgress(session);
      if (!selectPoems(current.progress, mode, filters).some(poem => poem.id === item.id)) {
        setSession(current);
        return;
      }
    }
    openPractice(oguraPracticePath(item.number, mode));
  }

  // A history jump can skip the menu and land on the same stable target.
  // Drop just the exercise, including its input engine, before opening it again.
  useEffect(() => {
    if (!target) return;
    const revisit = () => {
      player?.stop();
      if (!pendingStart.current) startedByClick.current = false;
      const route = matchPage(window.location.pathname);
      if (route?.page !== "ogura-practice" || route.target !== target) return;
      active.current = undefined;
      setRound(undefined);
    };
    // A back/forward cache restore can skip popstate.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (target.mode === "hundred" && round?.status === "playing") player?.stop();
      else revisit();
    };
    window.addEventListener("popstate", revisit);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("popstate", revisit);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [target, round?.status, player]);

  // The router renders even for a jump between identical URLs. The active
  // target guards ordinary renders and StrictMode's repeated layout effect.
  useLayoutEffect(() => {
    if (target && choice.restore && (active.current !== target || !round)) {
      choice.restore();
      return;
    }
    if (active.current === target) return;
    active.current = target;
    const opening = pendingStart.current?.path === window.location.pathname ? pendingStart.current : undefined;
    pendingStart.current = undefined;
    if (!target) {
      // The router can commit the menu and remove revisit before its turn
      // in the same popstate event. The player stays mounted on the menu.
      player?.stop();
      setSession(refreshProgress);
      setRound(undefined);
      return;
    }
    setOpen(true);
    const reason = opening?.method ? "continue" : opening ? "menu" : "restore";
    if (target.mode === "hundred") beginHundred(opening?.restart, { reason });
    else {
      const initial = start(ogura[target.number - 1], target.mode, opening?.method ?? choice.method);
      launch(initial, saveCurrent(refreshProgress(session), initial), reason);
    }
  });

  function launch(initial: Round, current: typeof session, reason: OguraStart) {
    void soundEngine.prepare();
    audio?.begin(initial, reason);
    setSession(current);
    opened.current = openedProgress(current);
    setRound(initial);
  }

  function dispatch(action: Action) {
    if (!round || round.status === "stopped") return;
    const result = update(round, action);
    if (result !== round && action.type === "retry") {
      void soundEngine.prepare();
      audio?.begin(result, "continue");
      const current = saveCurrent(refreshProgress(session), result);
      opened.current = openedProgress(current);
      setSession(current);
    } else if (result !== round && (action.type === "show" || result.status === "done")) {
      if (result.status === "done") player?.stop();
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

  // Both boards consume physical strokes. A phone can deliver text without a keydown.
  function keepQuestion() {
    provisional.current = undefined;
  }

  const solo = <section className="classics" aria-label="一人練習"
    onClickCapture={e => {
      // A menu click can mount Listen under the pointer before the next press.
      if (!round) startedByClick.current = !!player?.hasVoice && e.detail === 1;
    }}
    onKeyDown={e => { if (e.defaultPrevented && !e.repeat) keepQuestion(); }}
    onInput={keepQuestion} onCompositionEnd={keepQuestion}>
    {!target && <>
      <div className="mb-5"><PracticeMethod choice={choice} /></div>
      <p className="mb-3 text-sm text-ink-muted">
        {choice.method === "kana" && kanaRequirements}
        <span className="inline-block max-w-full">本文は縦書きにもできます。</span>
      </p>
    </>}
    {target ? <h2 className="sr-only">一人練習</h2> : <h2>
      <button type="button" className="classic-choice w-full text-left font-bold text-pine"
        aria-expanded={open} onClick={() => setOpen(!open)}>一人練習　{open ? "閉じる" : "開く"}</button>
    </h2>}
    {open && <>
      {target
        ? <p className="mb-3 text-sm text-ink-muted">保存した進捗は同じブラウザを使う人と共有します。入力した文字は保存しません。</p>
        : <p className="text-sm">保存できる場合は、進捗をこのブラウザに保存し、同じブラウザを使う人と共有します。入力した文字は保存しません。</p>}
      {session.previous === undefined && round?.status !== "stopped" &&
        <p role="alert" className="text-shu">{session.pendingAfterReload
          ? "未保存の記録があります。次の練習で保存を試みます。"
          : "現在、進捗を保存できません。"}</p>}
      <OguraMenu progress={progress} disabled={!!choice.restore} playing={!!target} initialMode={target?.mode} audio={audio}
        refresh={() => setSession(refreshProgress)} begin={begin} beginHundred={restart => openPractice(oguraAllPath, { restart })}>
        <details><summary className="cursor-pointer py-2 text-xs text-pine">出典と利用条件</summary>
          <OguraSources /></details>
      </OguraMenu>
      {target?.mode === "hundred" && !round && <div className="classic-sheet">
        <HundredStart progress={progress} disabled={!!choice.restore} beginHundred={beginHundred} />
        <button type="button" className="action-link" onClick={close}><span>練習を閉じる</span></button>
      </div>}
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
          close();
        }}>進捗を再読み込み</button>
    </article> : round && <Exercise key={round.mode === "hundred" ? "hundred" : round.item.id + round.mode}
      round={round} progress={progress} dispatch={dispatch} close={close} audio={audio}
      move={(number, mode) => openPractice(oguraPracticePath(number, mode), { method: round.method })}
      onHundredSpace={() => {
        // Another tab may have finished before its storage event arrives.
        const current = refreshProgress(session);
        if (current.progress.completed === ogura.length) return;
        startedByClick.current = false;
        beginHundred(undefined, { method: round.method, current });
      }}
      startedByClick={startedByClick} next={restart => beginHundred(restart, { method: round.method })} />}
  </section>;
  return <>
    {solo}
    {!target && <>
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
