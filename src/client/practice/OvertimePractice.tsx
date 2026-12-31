import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { usePersonalMethod, type PersonalMethod } from "../components/PracticeMethod";
import { TypingExercise } from "../components/TypingExercise";
import { TypingGame, type GameBoardProps } from "../components/TypingGame";
import { soundEngine } from "../lib/sound";
import { shuffle } from "../lib/typing-queue";
import { useRecording, type Recording } from "../recording/useRecording";
import { createOvertime, initialSeconds, timeLabel, type OvertimeReport } from "./overtime";
import { bestId, clearOvertime, kanaOvertimeKey, overtimeKey, overtimePacks, overtimeWrites, readOvertime, saveOvertimeBest, selectOvertimePack } from "./overtime-storage";
import { eraseNotice, type Erasure } from "./record-erasure";
import { useRecordErasure, type EraseSlot } from "./useRecordErasure";
import { useSaveWarnings, type SaveWarnings } from "./useSaveWarnings";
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

function OvertimeRun({ pack, onActive, onResult, onDiscardRun, personal, recording }: {
  personal: PersonalMethod;
  recording?: Recording;
  pack: typeof overtimePacks[number];
  onActive: (active: boolean) => void;
  onResult: (report: OvertimeReport) => void;
  onDiscardRun: () => void;
}) {
  const [words] = useState(() => shuffle(pack.words));
  const [clock] = useState(createOvertime);
  return (
    <ClockContext value={clock}>
      <TypingGame
        personal={personal} board={OvertimeBoard} packTitle={pack.title} words={words}
        recording={recording} onDiscardRun={onDiscardRun}
        durationSec={initialSeconds} timeBonus={clock} onFocusModeChange={onActive}
        onComplete={({ durationMs }) => onResult(clock.finish(durationMs, true))}
        onAbort={elapsed => onResult(clock.finish(elapsed, false))}
      />
    </ClockContext>
  );
}

const eraseSlot: EraseSlot<"overtime"> = {};
const missedSaves: SaveWarnings = {};

export default function OvertimePractice() {
  const personal = usePersonalMethod();
  const method = personal?.method ?? "roman";
  const [records, setRecords] = useState(readOvertime);
  const [selection, setSelection] = useState(records?.pack ?? overtimePacks[0].id);
  const [choiceError, setChoiceError] = useState(false);
  const [eraseStatus, setEraseStatus] = useState<"idle" | Erasure | null>("idle");
  const eraseButton = useRef<HTMLButtonElement>(null);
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
  const warnings = useSaveWarnings(missedSaves, !active && !report);
  const attempt = useRef(0);
  const packId = report?.packId ?? runPack ?? selection;
  const pack = overtimePacks.find(item => item.id === packId)!;
  const recording = useRecording(true, `${packId}:${method}:${generation}`);

  useLayoutEffect(() => {
    if (!active) {
      if (returnToStart.current && !report) {
        board.current?.querySelector<HTMLButtonElement>(".exercise-start")?.focus();
      }
      returnToStart.current = false;
      return;
    }
    // The measured selector height only applies at its original width.
    // Opening the on-screen keyboard can change just the height.
    const width = window.innerWidth;
    const resize = () => {
      if (window.innerWidth !== width) board.current?.style.removeProperty("--overtime-ready-head");
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [active, report]);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key === overtimeKey || event.key === kanaOvertimeKey) setRecords(readOvertime());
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

  const { busy, begin } = useRecordErasure(eraseSlot, overtimeWrites, (which, refresh) => {
    const version = choiceVersion.current;
    return cleared => {
      const latest = readOvertime();
      setRecords(latest);
      // Choose the location once, without announcing the result twice.
      if (which) {
        setEraseAtButton(!!eraseButton.current?.closest("details")?.open);
        warnings.track(which, eraseNotice(which, cleared));
        setEraseStatus(cleared);
      }
      const readable = latest && latest.unavailable !== "roman";
      if ((cleared?.shared || (refresh && readable && version === 0)) && version === choiceVersion.current) {
        choiceVersion.current++;
        setSelection(latest?.pack ?? overtimePacks[0].id);
        setChoiceError(false);
      }
    };
  });

  function dismissEraseNotice() {
    if (!busy) setEraseStatus("idle");
  }

  function choose(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (event.detail > 0 && !event.currentTarget.matches(":focus-visible")) event.currentTarget.blur();
    const version = ++choiceVersion.current;
    dismissEraseNotice();
    setSelection(id);
    setChoiceError(false);
    void selectOvertimePack(id).then(saved => {
      if (version === choiceVersion.current) {
        warnings.track("choice", saved ? undefined : "前に選んだ問題集を保存できませんでした。");
        if (warnings.mounted.current) setChoiceError(!saved);
      }
      if (warnings.mounted.current) setRecords(readOvertime());
    });
  }

  function erase(event: MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    if (!window.confirm("このブラウザの延長戦の記録を消しますか？ 英字・ローマ字とかな入力の全問題集の最長記録と、前回選んだ問題集の情報を消します。入力方式の選択は残ります。")) return;
    const button = event.currentTarget;
    button.parentElement?.scrollIntoView({ block: "nearest", behavior: "instant" });
    setEraseAtButton(true);
    begin("overtime", async () => {
      const removed = await clearOvertime();
      // Clear any earlier warning now. Re-entry may follow a newer failure.
      if (removed?.shared) warnings.track("choice");
      return removed;
    });
  }

  function finish(summary: OvertimeReport) {
    const result = { ...summary, packId: pack.id, method };
    setReport(result);
    if (!result.eligible) return;
    const round = attempt.current;
    void saveOvertimeBest(pack.id, result.durationMs / 1000, method).then(saved => {
      if (!saved && (!warnings.mounted.current || round !== attempt.current)) {
        warnings.notify("result", "前の練習の最長記録を保存できませんでした。");
      }
      if (!warnings.mounted.current) return;
      // The player may already have started (or even finished) another round.
      setReport(current => current === result ? { ...result, saved } : current);
      setRecords(readOvertime());
    });
  }

  function retry(edit: boolean) {
    attempt.current++;
    // Mount the fresh board and focus its field inside the original tap.
    flushSync(() => {
      recording?.actions.discard();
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
      // A direct retry has no visible selector to acknowledge the notice.
      if (options) {
        dismissEraseNotice();
        setChoiceError(false);
      }
      // Starting unmounts the disclosure. While waiting on a lock,
      // show progress beside the pack selector if the player returns.
      setEraseAtButton(false);
    }
    returnToStart.current = !next;
    setRunPack(next ? pack.id : null);
  }

  if (!personal) return null;
  const selecting = !active && !report;
  const readable = records && records.unavailable !== method;
  // The original entry also holds the pack selection shared by both methods.
  const missingPack = !records || records.unavailable === "roman";
  const eraseMessage = busy ? "消去しています…" : eraseStatus === "idle" ? ""
    : eraseNotice("overtime", eraseStatus);
  return (
    <div className="overtime-board" ref={board}>
      <div className={selecting ? "overtime-options" : "sr-only"}>
        {selecting && <>
          <p><strong>持ち時間は30秒。まずは正しく15打。</strong>ミスなしで＋2秒、1回で＋1秒、2回以上は延長なし。</p>
          <p>延長5回ごとに目標が5打増え、30打で固定。</p>
          <fieldset aria-describedby={readable && !missingPack ? undefined : "overtime-record"}>
            <legend>問題集</legend>
            <div>
              {overtimePacks.map(item => {
                const record = records?.best[bestId(item.id, method)];
                return <button type="button" key={item.id} aria-pressed={item.id === pack.id}
                  aria-label={item.title} aria-describedby={record ? item.id + "-best" : undefined}
                  onClick={e => choose(e, item.id)}>
                  {item.title}
                  {record && <small id={item.id + "-best"}><span className="sr-only">このブラウザの</span>最長 {timeLabel(record)}</small>}
                </button>;
              })}
            </div>
          </fieldset>
          <p className="overtime-record" id="overtime-record">
            {missingPack && readable && "前回の問題集の選択を読み込めませんでした。"}
            {readable
              ? "15打以上正しく打ち、時間切れまで続けると、このブラウザに最長記録が残り、結果を共有できます。"
              : "記録を読み込めませんでした。このまま練習できます。15打以上正しく打ち、時間切れまで続けると、結果を共有できます。"}
          </p>
        </>}
        {/* Keep the empty live region mounted through results and retries.
            Announce a delayed storage result only on return to selection. */}
        <p role="status" aria-atomic="true">{selecting && <>
          {warnings.message}
          {!eraseAtButton && eraseMessage}
          {choiceError && "問題集の選択を保存できませんでした。"}
          {!pack.words.length && "お題がありません。別の問題集を選んでください。"}
        </>}</p>
      </div>
      {report
        ? <OvertimeResult personal={personal} report={report} packTitle={pack.title} onRetry={retry} recording={recording} />
        : <OvertimeRun personal={personal} key={`${pack.id}:${generation}`} pack={pack} onActive={onActive} onResult={finish}
            recording={recording} onDiscardRun={() => setGeneration(id => id + 1)} />}
      {selecting && <details className="overtime-storage" onToggle={e => {
        if (!e.currentTarget.open && eraseAtButton) dismissEraseNotice();
      }}>
        <summary>このブラウザに保存する記録</summary>
        <p>最後に選んだ問題集と、問題集・入力方式ごとの最長記録を保存します。同じブラウザを使う人と記録を共有します。</p>
        <div className="overtime-clear">
          <button ref={eraseButton} type="button" onClick={erase} aria-disabled={busy}>延長戦の記録を消す</button>
          <p role="status">{eraseAtButton && eraseMessage}</p>
        </div>
      </details>}
    </div>
  );
}
