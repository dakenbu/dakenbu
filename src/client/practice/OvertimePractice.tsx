import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { TypingExercise } from "../components/TypingExercise";
import { TypingGame, type GameBoardProps } from "../components/TypingGame";
import { soundEngine } from "../lib/sound";
import { shuffle } from "../lib/typing-queue";
import { createOvertime, initialSeconds, timeLabel, type OvertimeReport } from "./overtime";
import { clearOvertime, overtimeKey, overtimePacks, readOvertime, saveOvertimeBest, selectOvertimePack } from "./overtime-storage";
import { OvertimeResult, showOvertimeSection, type Result } from "./OvertimeResult";
import "./overtime.css";

const ClockContext = createContext<ReturnType<typeof createOvertime> | null>(null);

function OvertimeBoard(board: GameBoardProps) {
  const clock = useContext(ClockContext)!;
  const { timeLeftMs, durationSec } = board;
  const { hits, goal, seconds, award, hint, notice, earned, announcement, revision } = clock.progress(durationSec * 1000 - timeLeftMs);
  const low = timeLeftMs <= 5000;
  const condition = award ? `＋${award}秒` : "この区間は延長なし";

  // Don't announce an old threshold on tab return, or consume the single
  // warning while hidden. A simultaneous change of condition takes priority.
  const previous = useRef({ timeLeftMs, revision });
  const [lastWarning, setLastWarning] = useState<number | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = { timeLeftMs, revision };
    if (lastWarning === null && before.timeLeftMs > 5000 && timeLeftMs <= 5000 && timeLeftMs > 4900 &&
        before.revision === revision && !document.hidden && !document.querySelector("dialog[open]")) {
      setLastWarning(revision);
    }
  }, [timeLeftMs, revision, lastWarning]);

  return (
    <TypingExercise
      board={board}
      overtime
      title={<p className="stage-title">{board.packTitle}　{initialSeconds}秒</p>}
      number={`Q.${String(board.completed + 1).padStart(2, "0")}`}
      nextLabel="次"
      abortLabel="終了"
      promptFeedback={earned > 0 && <span className="overtime-earned" aria-hidden>＋{earned}秒</span>}
      announcement={
        <div className="sr-only overtime-live" role="status" aria-atomic="true">
          <span key={revision}>{lastWarning === revision ? "残り5秒" : announcement}</span>
        </div>
      }
      status={
        <div className="exercise-status overtime-status">
          <div className="exercise-stats overtime-clock">
            <span role="timer">残り <b data-low={low}>{(Math.ceil(timeLeftMs / 100) / 10).toFixed(1)}</b>秒</span>
            <div className="overtime-feedback">
              <div className="overtime-messages">
                <div className="overtime-notice">{notice}</div>
                {!award && <div className="overtime-missed">この区間は延長なし</div>}
              </div>
            </div>
            <span>延長計 <b>{seconds ? "＋" : ""}{seconds}</b>秒</span>
          </div>
          <div className="overtime-interval">
            <div className="exercise-track" role="progressbar" aria-label="区間の正打数"
              aria-valuemin={0} aria-valuemax={goal} aria-valuenow={hits}
              aria-valuetext={`${goal}打のうち${hits}打、${condition}。残り${goal - hits}打`}>
              <div style={{ width: 100 * hits / goal + "%" }} />
            </div>
            <span><b>{hits}</b> / {goal}打</span>
            <strong>{hint}</strong>
          </div>
        </div>
      }
    />
  );
}

function OvertimeRun({ pack, onActive, onResult }: {
  pack: typeof overtimePacks[number];
  onActive: (active: boolean) => void;
  onResult: (report: OvertimeReport) => void;
}) {
  const [words] = useState(() => shuffle(pack.words));
  const [clock] = useState(createOvertime);
  return (
    <ClockContext value={clock}>
      <TypingGame
        board={OvertimeBoard} packTitle={pack.title} words={words}
        durationSec={initialSeconds} timeBonus={clock} onFocusModeChange={onActive}
        onComplete={({ durationMs }) => onResult(clock.finish(durationMs, true))}
        onAbort={elapsed => onResult(clock.finish(elapsed, false))}
      />
    </ClockContext>
  );
}

export default function OvertimePractice() {
  const [records, setRecords] = useState(readOvertime);
  const [selection, setSelection] = useState(records?.pack ?? overtimePacks[0].id);
  const [choiceError, setChoiceError] = useState(false);
  const [eraseStatus, setEraseStatus] = useState<"idle" | "pending" | "success" | "error">("idle");
  const [eraseAtButton, setEraseAtButton] = useState(false);
  const [runPack, setRunPack] = useState<string | null>(null);
  const [report, setReport] = useState<(Result & { packId: string }) | null>(null);
  const [generation, setGeneration] = useState(0);
  const board = useRef<HTMLDivElement>(null);
  const returnToStart = useRef(false);
  const choiceVersion = useRef(0);
  // Selection and storage can change while a run is counting down, playing or
  // showing its result. Keep its words, title and record together.
  const active = runPack !== null;
  const packId = report?.packId ?? runPack ?? selection;
  const pack = overtimePacks.find(item => item.id === packId)!;

  useLayoutEffect(() => {
    if (!active) {
      if (returnToStart.current && !report) {
        board.current?.querySelector<HTMLButtonElement>(".exercise-start")?.focus();
      }
      returnToStart.current = false;
      return;
    }
    // A document in the back/forward cache stays mounted. Discard the clock
    // before it freezes: visibilitychange can fire *before* pageshow on return.
    const discard = () => {
      flushSync(() => {
        setRunPack(null);
        setGeneration(id => id + 1);
      });
    };
    // The measured selector height only applies at its original width.
    // Opening the on-screen keyboard can change just the height.
    const width = window.innerWidth;
    const resize = () => {
      if (window.innerWidth !== width) board.current?.style.removeProperty("--overtime-ready-head");
    };
    window.addEventListener("resize", resize);
    window.addEventListener("pagehide", discard);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("pagehide", discard);
    };
  }, [active, report]);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key === overtimeKey) setRecords(readOvertime());
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setRecords(readOvertime());
    };
    window.addEventListener("storage", refresh);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  function dismissEraseNotice() {
    if (eraseStatus !== "pending") setEraseStatus("idle");
  }

  function choose(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (event.detail > 0 && !event.currentTarget.matches(":focus-visible")) event.currentTarget.blur();
    const version = ++choiceVersion.current;
    dismissEraseNotice();
    setSelection(id);
    setChoiceError(false);
    void selectOvertimePack(id).then(saved => {
      if (version === choiceVersion.current) setChoiceError(!saved);
      setRecords(readOvertime());
    });
  }

  async function erase(event: MouseEvent<HTMLButtonElement>) {
    if (!window.confirm("このブラウザの延長戦の記録を消しますか？ 全問題集の最長記録と前回の選択を消します。")) return;
    const button = event.currentTarget;
    button.parentElement?.scrollIntoView({ block: "nearest", behavior: "instant" });
    const atButton = () => button.isConnected && !!button.closest("details")?.open;
    const version = choiceVersion.current;
    setEraseAtButton(atButton());
    setEraseStatus("pending");
    const cleared = await clearOvertime();
    setRecords(readOvertime());
    // Choose the location once. Toggling the disclosure must never move
    // an old message into a different live region and announce it again.
    setEraseAtButton(atButton());
    setEraseStatus(cleared ? "success" : "error");
    if (cleared && version === choiceVersion.current) {
      choiceVersion.current++;
      setSelection(overtimePacks[0].id);
      setChoiceError(false);
    }
  }

  function finish(summary: OvertimeReport) {
    const result = { ...summary, packId: pack.id };
    setReport(result);
    if (!result.eligible) return;
    void saveOvertimeBest(pack.id, result.durationMs / 1000).then(saved => {
      // The player may already have started (or even finished) another round.
      setReport(current => current === result ? { ...result, saved } : current);
      setRecords(readOvertime());
    });
  }

  function retry(edit: boolean) {
    // Mount the fresh board and focus its field inside the original tap.
    flushSync(() => {
      if (!edit) setRunPack(pack.id);
      setReport(null);
      setRecords(readOvertime());
    });
    if (edit) {
      const selected = board.current?.querySelector<HTMLButtonElement>(".overtime-options [aria-pressed=true]");
      selected?.focus({ preventScroll: true });
      const options = selected?.closest(".overtime-options");
      const fieldset = selected?.closest("fieldset");
      if (options && fieldset) showOvertimeSection(fieldset, options);
    } else {
      board.current?.querySelector<HTMLButtonElement>(".exercise-start")?.click();
    }
  }

  function onActive(next: boolean) {
    // One accepted start, including a retry, regardless of the input device.
    if (next) soundEngine.playStartKey();
    else board.current?.style.removeProperty("--overtime-ready-head");
    // Retrying skips the selection screen. Keep a delayed notice until
    // the player actually starts from that screen again.
    if (next && !active) {
      // Capture the actual heights before the pack selector disappears.
      // Records, storage errors and a minimum font size can all add lines.
      const options = board.current?.querySelector<HTMLElement>(".overtime-options");
      const controls = board.current?.querySelector<HTMLElement>(".stage-head");
      if (options && controls) {
        board.current?.style.setProperty("--overtime-ready-head", `${options.offsetHeight + controls.offsetHeight}px`);
      }
      dismissEraseNotice();
      setChoiceError(false);
      // Starting unmounts the disclosure. While waiting on a lock,
      // show progress beside the pack selector if the player returns.
      setEraseAtButton(false);
    }
    returnToStart.current = !next;
    setRunPack(next ? pack.id : null);
  }

  const selecting = !active && !report;
  const eraseMessage = {
    idle: "", pending: "消去しています…", success: "延長戦の記録を消しました。", error: "延長戦の記録を消せませんでした。",
  }[eraseStatus];
  return (
    <div className="overtime-board" ref={board}>
      <div className={selecting ? "overtime-options" : "sr-only"}>
        {selecting && <>
          <p><strong>持ち時間は30秒。まずは正しく15打。</strong>ミスなしで＋2秒、1回で＋1秒、2回以上は延長なし。</p>
          <p>延長5回ごとに目標が5打増え、30打で固定。</p>
          <fieldset aria-describedby={records ? undefined : "overtime-record"}>
            <legend>問題集</legend>
            <div>
              {overtimePacks.map(item => {
                const record = records?.best[item.id];
                return <button type="button" key={item.id} aria-pressed={item.id === pack.id}
                  aria-label={item.title} aria-describedby={record ? item.id + "-best" : undefined}
                  onClick={e => choose(e, item.id)}>
                  {item.title}
                  {record && <small id={item.id + "-best"}><span className="sr-only">このブラウザの</span>最長 {timeLabel(record)}</small>}
                </button>;
              })}
            </div>
          </fieldset>
          <p className="overtime-record" id="overtime-record">{records
            ? "15打以上正しく打ち、時間切れまで続けると、このブラウザに最長記録が残り、結果を共有できます。"
            : "記録を読み込めませんでした。このまま練習できます。15打以上正しく打ち、時間切れまで続けると、結果を共有できます。"}</p>
        </>}
        {/* Keep the empty live region mounted through results and retries.
            Announce a delayed storage result only on return to selection. */}
        <p role="status" aria-atomic="true">{selecting && <>
          {!eraseAtButton && eraseMessage}
          {choiceError && "問題集の選択を保存できませんでした。"}
          {!pack.words.length && "お題がありません。別の問題集を選んでください。"}
        </>}</p>
      </div>
      {report
        ? <OvertimeResult report={report} packTitle={pack.title} onRetry={retry} />
        : <OvertimeRun key={`${pack.id}:${generation}`} pack={pack} onActive={onActive} onResult={finish} />}
      {selecting && <details className="overtime-storage" onToggle={e => {
        if (!e.currentTarget.open && eraseAtButton) dismissEraseNotice();
      }}>
        <summary>このブラウザに保存する記録</summary>
        <p>最後に選んだ問題集と、問題集ごとの最長記録を保存します。同じブラウザを使う人と記録を共有します。</p>
        <div className="overtime-clear">
          <button type="button" onClick={erase} disabled={eraseStatus === "pending"}>延長戦の記録を消す</button>
          <p role="status">{eraseAtButton && eraseMessage}</p>
        </div>
      </details>}
    </div>
  );
}
