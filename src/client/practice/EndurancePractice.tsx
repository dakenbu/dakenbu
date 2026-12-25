import { Timer } from "lucide-react";
import { type MouseEvent, type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TypingExercise } from "../components/TypingExercise";
import { LiveAccuracy, TypingGame, type GameBoardProps } from "../components/TypingGame";
import { useUsage, type AdvanceUsage } from "../lib/usage";
import { shuffle } from "../lib/typing-queue";
import { enduranceLog, gapBinMs, timeLabel } from "./endurance-stats";
import {
  clearRecord, durations, finishEndurance, packs, readEndurance, saveEndurance, type Conditions, type EnduranceReport,
} from "./endurance-storage";
import { EnduranceResult } from "./EnduranceResult";
import { useEnduranceCheers } from "./EnduranceCheers";
import "./endurance.css";

type Cheers = ReturnType<typeof useEnduranceCheers>;
const EnduranceContext = createContext<{
  cheers: Cheers;
  schedule: ReturnType<Cheers["createSchedule"]>;
  readyOptions: ReactNode;
} | null>(null);

export function EnduranceBoard(props: GameBoardProps) {
  const { phase, completed, timeLeftMs, startedAtMs, durationSec, accuracy } = props;
  const seconds = Math.ceil(timeLeftMs / 1000);
  const context = useContext(EnduranceContext);
  const cheers = context?.cheers;
  const schedule = context?.schedule;
  const onDismiss = useCallback(() => {
    if (phase === "playing") schedule?.skipThrough(performance.now() - startedAtMs);
  }, [phase, schedule, startedAtMs]);
  useEffect(() => {
    if (phase !== "playing" || !context) return;
    const { schedule, cheers } = context;
    cheers.tick(schedule, seconds, durationSec * 1000 - timeLeftMs);
  }, [context, phase, seconds]);

  return (
    <TypingExercise
      board={props}
      title={<p className="stage-title">{props.packTitle}　{durationSec / 60}分</p>}
      settings={cheers && { ...cheers.settings, onDismiss }}
      readyOptions={context?.readyOptions}
      number={`Q.${String(completed + 1).padStart(2, "0")}`}
      nextLabel="次"
      abortLabel="終了"
      status={
        <div className="exercise-status">
          <div className="exercise-track" role="progressbar" aria-label="残り時間"
            aria-valuemin={0} aria-valuemax={durationSec} aria-valuenow={seconds} aria-valuetext={timeLabel(seconds)}>
            <div style={{ width: 100 * timeLeftMs / (durationSec * 1000) + "%" }} data-ending={timeLeftMs <= 10_000} />
          </div>
          <div className="exercise-stats">
            <span><Timer size={17} aria-hidden />残り <b>{timeLabel(seconds)}</b></span>
            <LiveAccuracy value={accuracy} showLabel />
          </div>
          {cheers && (cheers.options.cheer || cheers.options.time) && (
            <div className="min-h-5 text-center text-sm font-bold text-pine" role="status">
              {cheers.cue && seconds > cheers.cue.until && cheers.cue.text}
            </div>
          )}
        </div>
      }
    />
  );
}

function EnduranceRun({ conditions, cheers, onResult, usage, children }: {
  usage: AdvanceUsage;
  cheers: Cheers;
  conditions: Conditions;
  onResult: (report: EnduranceReport) => void;
  children: ReactNode;
}) {
  const { minutes, pack } = conditions;
  const selected = packs.find(item => item.id === pack)!;
  const { createSchedule } = cheers;
  // Refresh the run, not the focused option or its live region. Cancelling
  // the countdown with unchanged conditions still preserves the first word.
  const { words, log, schedule } = useMemo(() => ({
    words: shuffle(selected.words), log: enduranceLog(minutes), schedule: createSchedule(minutes * 60),
  }), [selected, minutes, createSchedule]);

  return (
    <EnduranceContext value={{ cheers, schedule, readyOptions: children }}>
      <TypingGame
        packTitle={selected.title} board={EnduranceBoard} words={words} durationSec={minutes * 60}
        onKeyJudged={(...args) => {
          log.record(...args);
          const [, result, elapsed] = args;
          cheers.strike(schedule, result.accepted, elapsed, minutes * 60 - Math.floor(elapsed / 1000));
        }}
        onPlayingChange={playing => { if (playing) usage("start", pack, minutes); }}
        onTabReturn={schedule.onTabReturn}
        onInputBreak={log.interrupt}
        onComplete={({ correctKeys, missKeys }) => {
          usage("finish", pack, minutes);
          cheers.finish(schedule.finish(correctKeys, missKeys, cheers.options), schedule.finishedInBackground);
          onResult(finishEndurance(conditions, log));
        }}
        onAbort={elapsed => {
          cheers.reset();
          onResult(finishEndurance(conditions, log, elapsed));
        }}
      />
    </EnduranceContext>
  );
}

function RecordSettings({ onReset }: { onReset: () => void }) {
  const [message, setMessage] = useState("");
  const enduranceLabel = "練習条件・完走記録・応援と残り時間のお知らせの設定";
  function erase(which: "endurance" | "keys") {
    const label = which === "endurance" ? enduranceLabel : "キー別の集計";
    if (!window.confirm(`このブラウザの${label}を消しますか？`)) return;
    if (!clearRecord(which)) {
      setMessage("記録を消せませんでした。");
      return;
    }
    if (which === "endurance") onReset();
    setMessage(label + "を消しました。");
  }
  return (
    <details className="endurance-records">
      <summary>このブラウザに保存する記録</summary>
      <p>選んだ条件、応援と残り時間のお知らせの設定、条件ごとの前回の完走記録を保存します。同じブラウザを使う人と記録を共有します。</p>
      <p>完走時には、キーの並びごとに正打数と最初に押し間違えたキーの回数も保存します。</p>
      <p>正打が続いたときの打鍵間隔は<span className="whitespace-nowrap">{gapBinMs}ミリ秒刻み</span>で集計します。入力した文章や1打ごとの時刻は保存しません。</p>
      <div className="flex flex-wrap gap-x-5">
        <button type="button" onClick={() => erase("endurance")}>{enduranceLabel}を消す</button>
        <button type="button" onClick={() => erase("keys")}>キー別の集計を消す</button>
      </div>
      <p role="status">{message}</p>
    </details>
  );
}

export default function EndurancePractice() {
  const usage = useUsage("endurance");
  const cheers = useEnduranceCheers();
  const [conditions, setConditions] = useState(() => readEndurance().conditions);
  const [storageError, setStorageError] = useState(false);
  const [report, setReport] = useState<EnduranceReport | null>(null);
  const [quickRetry, setQuickRetry] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const selectedTime = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const pack = packs.find(item => item.id === conditions.pack)!;

  function retry(edit: boolean) {
    cheers.reset();
    restoreFocus.current = true;
    // Finishing saves the conditions again, independently of the key history.
    if (report?.conditionsSaved) setStorageError(false);
    setQuickRetry(!edit);
    setReport(null);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const target = quickRetry ? board.current?.querySelector<HTMLButtonElement>(".exercise-start") : selectedTime.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [quickRetry, report]);

  function choose(event: MouseEvent<HTMLButtonElement>, change: Partial<Conditions>) {
    // Leave Space available to start after a pointer click. Keyboard users
    // keep their focus on the chosen button for further navigation.
    if (event.detail > 0 && !event.currentTarget.matches(":focus-visible")) event.currentTarget.blur();
    const next = { ...conditions, ...change };
    if (next.minutes !== conditions.minutes || next.pack !== conditions.pack) cheers.reset();
    setConditions(next);
    setStorageError(!saveEndurance(next).saved);
  }

  if (report) {
    return <EnduranceResult cheer={cheers.resultText} report={report} packTitle={pack.title} onRetry={retry} />;
  }

  return (
    <>
      <div ref={board} className="endurance-board stage-size">
        <EnduranceRun conditions={conditions} cheers={cheers} onResult={setReport} usage={usage}>
          <div className="endurance-options">
            {quickRetry ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <strong>{conditions.minutes}分 · {pack.title}</strong>
                <button type="button" className="cursor-pointer font-bold text-pine underline" onClick={() => retry(true)}>
                  条件を変える
                </button>
              </div>
            ) : (
              <>
                <fieldset>
                  <legend>練習時間</legend>
                  <div className="endurance-times">
                    {durations.map(minutes => (
                      <button type="button" key={minutes} aria-pressed={minutes === conditions.minutes}
                        ref={minutes === conditions.minutes ? selectedTime : null}
                        onClick={e => choose(e, { minutes })}>{minutes}分</button>
                    ))}
                  </div>
                </fieldset>
                <fieldset>
                  <legend>問題集</legend>
                  <div className="endurance-packs">
                    {packs.map(item => (
                      <button type="button" key={item.id} aria-pressed={item.id === conditions.pack}
                        onClick={e => choose(e, { pack: item.id })}>{item.title}</button>
                    ))}
                  </div>
                </fieldset>
              </>
            )}
            <p hidden={storageError} className="mt-3 text-balance text-sm text-ink-muted">全{pack.words.length}問をランダムに出題します。一巡するまで同じお題は出ません。</p>
            <p role="status" className="text-sm text-balance text-shu not-empty:mt-3">{storageError && "条件を保存できませんでした。このまま練習できます。"}</p>
          </div>
        </EnduranceRun>
      </div>
      <RecordSettings onReset={() => {
        cheers.reset(true);
        setConditions(readEndurance().conditions);
        setStorageError(false);
        setQuickRetry(false);
      }} />
    </>
  );
}
