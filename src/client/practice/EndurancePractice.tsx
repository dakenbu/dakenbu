import { Timer } from "lucide-react";
import { type MouseEvent, type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { romanReady, usePersonalMethod, type PersonalMethod } from "../components/PracticeMethod";
import { TypingExercise } from "../components/TypingExercise";
import { LiveAccuracy, TypingGame, type GameBoardProps } from "../components/TypingGame";
import { useUsage, type AdvanceUsage } from "../lib/usage";
import { shuffle } from "../lib/typing-queue";
import { enduranceLog, gapBinMs, timeLabel } from "./endurance-stats";
import {
  clearRecord, durations, enduranceResult, enduranceWrites, loadConditions, packs, saveEndurance, updateEndurance, type Conditions, type EnduranceReport,
} from "./endurance-storage";
import { eraseNotice, recordNames } from "./record-erasure";
import { useRecordErasure, type EraseSlot } from "./useRecordErasure";
import { useSaveWarnings, type SaveWarnings } from "./useSaveWarnings";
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

function EnduranceRun({ conditions, cheers, onResult, onActive, usage, children, personal }: {
  personal: PersonalMethod;
  usage: AdvanceUsage;
  cheers: Cheers;
  conditions: Conditions;
  onResult: (result: ReturnType<typeof enduranceResult>) => void;
  onActive: (active: boolean) => void;
  children: ReactNode;
}) {
  const { minutes, pack } = conditions;
  const { method } = personal;
  const selected = packs.find(item => item.id === pack)!;
  const { createSchedule } = cheers;
  // Refresh the run, not the focused option or its live region. Cancelling
  // the countdown with unchanged conditions still preserves the first word.
  const { words, log, schedule } = useMemo(() => ({
    words: shuffle(selected.words), log: enduranceLog(minutes, method), schedule: createSchedule(minutes * 60),
  }), [selected, minutes, method, createSchedule]);

  return (
    <EnduranceContext value={{ cheers, schedule, readyOptions: children }}>
      <TypingGame
        personal={personal} packTitle={selected.title} board={EnduranceBoard} words={words} durationSec={minutes * 60}
        onKeyJudged={(...args) => {
          log.record(...args);
          const [, result, elapsed] = args;
          cheers.strike(schedule, result.accepted, elapsed, minutes * 60 - Math.floor(elapsed / 1000));
        }}
        onFocusModeChange={onActive}
        onPlayingChange={playing => { if (playing && method === "roman") usage("start", pack, minutes); }}
        onTabReturn={schedule.onTabReturn}
        onInputBreak={log.interrupt}
        onComplete={({ correctKeys, missKeys }) => {
          if (method === "roman") usage("finish", pack, minutes);
          cheers.finish(schedule.finish(correctKeys, missKeys, cheers.options), schedule.finishedInBackground);
          onResult(enduranceResult(conditions, log));
        }}
        onAbort={elapsed => {
          cheers.reset();
          onResult(enduranceResult(conditions, log, elapsed));
        }}
      />
    </EnduranceContext>
  );
}

type RecordGroup = "endurance" | "keys";
const eraseSlot: EraseSlot<RecordGroup> = {};
const missedSaves: SaveWarnings = {};
const conditionWarning = "前に選んだ練習条件を保存できませんでした。";

function RecordSettings({ busy, onErase }: { busy: boolean; onErase: (which: RecordGroup) => void }) {
  function erase(which: RecordGroup) {
    if (busy) return;
    const label = recordNames[which];
    if (!window.confirm(`このブラウザの${label}を消しますか？ 英字・ローマ字とかな入力の両方が対象です。入力方式の選択は残ります。`)) return;
    onErase(which);
  }
  return (
    <details>
      <summary>このブラウザに保存する記録</summary>
      <p>選んだ条件、応援と残り時間のお知らせの設定、時間・問題集・入力方式ごとの前回の完走記録を保存します。同じブラウザを使う人と記録を共有します。</p>
      <p>完走時には、入力方式とキーの並びごとに正打数と最初に押し間違えたキーの回数も保存します。</p>
      <p>正打が続いたときの打鍵間隔は<span className="whitespace-nowrap">{gapBinMs}ミリ秒刻み</span>で集計します。入力した文章や1打ごとの時刻は保存しません。</p>
      <div className="flex flex-wrap gap-x-5">
        <button type="button" aria-disabled={busy} onClick={() => erase("endurance")}>{recordNames.endurance}を消す</button>
        <button type="button" aria-disabled={busy} onClick={() => erase("keys")}>キー別の集計を消す</button>
      </div>
    </details>
  );
}

export default function EndurancePractice() {
  const personal = usePersonalMethod();
  const usage = useUsage("endurance", "", romanReady(personal));
  const [{ conditions, unavailable }, setChoice] = useState(loadConditions);
  const [storageError, setStorageError] = useState(false);
  const [saving, setSaving] = useState<"pending" | "slow">();
  // A new document cannot wait for a write still queued in this one.
  // Show longer waits without flashing a notice on every click.
  useEffect(() => {
    if (saving !== "pending") return;
    const timer = window.setTimeout(() => setSaving(state => state === "pending" ? "slow" : state), 300);
    return () => window.clearTimeout(timer);
  }, [saving]);
  const [eraseMessage, setEraseMessage] = useState("");
  const [active, setActive] = useState(false);
  const [reset, setReset] = useState<{
    choice: number; options: Cheers["options"];
    shared: "cleared" | "refresh" | false; notices: "cleared" | "refresh" | false;
  }>();
  const [report, setReport] = useState<EnduranceReport | null>(null);
  const warnings = useSaveWarnings(missedSaves, !active && !report);
  const cheers = useEnduranceCheers(failed => {
    warnings.track("cheers", failed ? "前の応援と残り時間のお知らせの設定を保存できませんでした。" : undefined);
  });
  const [quickRetry, setQuickRetry] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const selectedTime = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  // Attempt changes invalidate pending result updates. Only a new choice
  // or a new completion supersedes an erased setting.
  const revision = useRef(0);
  const choiceRevision = useRef(0);
  const initialOptions = useRef(cheers.options);
  const pack = packs.find(item => item.id === conditions.pack)!;
  const { busy, begin } = useRecordErasure(eraseSlot, enduranceWrites, (which, refresh) => {
    const choice = choiceRevision.current;
    const options = cheers.options;
    return erased => {
      const settings = which === "endurance" ? erased : undefined;
      // Only refresh choices left untouched since re-entry. Clearing
      // key counts by itself must never discard a newer unsaved choice.
      const shared = settings?.shared ? "cleared" : refresh && choice === 0 && "refresh";
      const notices = settings?.cheers ? "cleared" : refresh && options === initialOptions.current && "refresh";
      if (shared || notices) setReset({ choice, options, shared, notices });
      if (which) {
        const message = eraseNotice(which, erased);
        warnings.track(which, message);
        setEraseMessage(message);
      }
    };
  });

  function finish({ report, save }: ReturnType<typeof enduranceResult>) {
    const ticket = ++revision.current;
    setReport(report);
    if (!save) return;
    setSaving(undefined);
    const choice = ++choiceRevision.current;
    // The completion retries these same settings. Its report or delayed
    // warning covers a failed retry, even after leaving for the menu.
    warnings.track("choice");
    // A retry replaces the report, not the selected settings. A successful
    // write can still clear an earlier error until the next explicit change.
    updateEndurance(save, saved => {
      if (warnings.mounted.current && choice === choiceRevision.current && saved?.conditionsSaved) {
        setStorageError(false);
        setChoice(prev => prev.unavailable ? { ...prev, unavailable: false } : prev);
      }
      if (warnings.mounted.current && ticket === revision.current) {
        setReport(saved ?? { ...report, saving: false, storageError: true });
      } else if (!saved || saved.storageError) warnings.notify("result", "前の練習の記録をすべて保存できませんでした。");
    });
  }

  function retry(edit: boolean) {
    revision.current++;
    cheers.reset();
    restoreFocus.current = true;
    setQuickRetry(!edit);
    setReport(null);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // A delayed erase must not replace the words or settings during play.
  // Apply it on return to selection, including a cancelled countdown.
  useLayoutEffect(() => {
    if (!reset || active || report) return;
    setReset(undefined);
    if (reset.notices && reset.options === cheers.options) cheers.reset(reset.notices);
    if (reset.shared && reset.choice === choiceRevision.current) {
      const next = loadConditions();
      // Keep the visible choice unless we read a replacement or know
      // its storage entry was removed. Key counts are independent.
      if (next.unavailable && reset.shared !== "cleared") {
        setChoice(prev => ({ ...prev, unavailable: true }));
        return;
      }
      setStorageError(false);
      setChoice(next);
      setQuickRetry(false);
    }
  }, [active, report, reset, cheers]);

  useLayoutEffect(() => {
    if (!restoreFocus.current || reset) return;
    restoreFocus.current = false;
    const target = quickRetry ? board.current?.querySelector<HTMLButtonElement>(".exercise-start") : selectedTime.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [quickRetry, report, reset]);

  function choose(event: MouseEvent<HTMLButtonElement>, change: Partial<Conditions>) {
    // Leave Space available to start after a pointer click. Keyboard users
    // keep their focus on the chosen button for further navigation.
    if (event.detail > 0 && !event.currentTarget.matches(":focus-visible")) event.currentTarget.blur();
    const next = { ...conditions, ...change };
    if (next.minutes !== conditions.minutes || next.pack !== conditions.pack) cheers.reset();
    setChoice({ conditions: next, unavailable: false });
    revision.current++;
    const ticket = ++choiceRevision.current;
    setSaving(state => state ?? "pending");
    updateEndurance(() => saveEndurance(next).saved, saved => {
      if (choiceRevision.current !== ticket) return;
      warnings.track("choice", saved ? undefined : conditionWarning);
      if (warnings.mounted.current) {
        setSaving(undefined);
        setStorageError(!saved);
      }
    });
  }

  if (!personal) return null;
  if (report) {
    return <EnduranceResult cheer={cheers.resultText} report={report} packTitle={pack.title} onRetry={retry} />;
  }

  return (
    <>
      <div ref={board} className="endurance-board stage-size">
        <EnduranceRun personal={personal} conditions={conditions} cheers={cheers} onResult={finish} usage={usage}
          onActive={next => {
            setActive(next);
            if (!next) return;
            revision.current++;
            setEraseMessage("");
          }}>
          <div className="endurance-options">
            {warnings.message && <p role="status" className="text-sm">{warnings.message}</p>}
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
            {saving === "slow" && <p role="status" className="mt-3 text-sm text-ink-muted">練習条件を保存しています。</p>}
            <p hidden={saving === "slow" || storageError || unavailable || cheers.unavailable} className="mt-3 text-balance text-sm text-ink-muted">全{pack.words.length}問をランダムに出題します。一巡するまで同じお題は出ません。</p>
            <p role="status" className="text-sm text-balance text-shu not-empty:mt-3">
              {unavailable && "練習条件を読み込めませんでした。"}
              {cheers.unavailable && "応援と残り時間のお知らせの設定を読み込めませんでした。"}
              {cheers.settings.storageError && "応援と残り時間のお知らせの設定を保存できませんでした。"}
              {storageError && "条件を保存できませんでした。このまま練習できます。"}
            </p>
          </div>
        </EnduranceRun>
      </div>
      <div className="endurance-records">
        <RecordSettings busy={busy} onErase={which => begin(which, () => new Promise(resolve => {
          updateEndurance(() => clearRecord(which), result => {
            // Settle notices in the same order as the locked writes. The
            // selection screen can return long after a later write failed.
            if (which === "endurance" && result?.shared) warnings.track("choice");
            if (result?.cheers) warnings.track("cheers");
            resolve(result ?? null);
          });
        }))} />
        <p role="status" className="text-sm">{busy ? "記録を消しています。" : eraseMessage}</p>
      </div>
    </>
  );
}
