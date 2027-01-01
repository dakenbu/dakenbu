import {
  type ComponentType, type ReactNode, type Ref,
  useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from "react";
import { flushSync } from "react-dom";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { Stroke } from "../../shared/kana-layout";
import type { KeyInputResult } from "../../shared/typing-engine";
import type { WordItem, WordPlayLog } from "../../shared/types";
import { hasOpenDialog } from "../lib/kana-input";
import { strokeId } from "../lib/kana-keys";
import { useButtonActivation } from "../training/button-activation";
import { prepareKanaWords, roundWord, type RoundGuide, type RoundWord } from "../lib/round-word";
import { kanaBoardProps, KanaHint, useKanaBoard, type KanaBoard } from "./KanaBoard";
import { kanaRequirements, type PersonalMethod } from "./PracticeMethod";
import { formatAccuracy, practiceMetrics } from "../lib/practice";
import { typingKey } from "../lib/roman-input";
import { soundEngine } from "../lib/sound";
import { typingQueue, type PlayMode } from "../lib/typing-queue";
import { confirming, recordingLayout } from "../recording/availability";
import type { BoardRecording, Recording } from "../recording/useRecording";
import { PracticeSettings, toggleSound, useSoundSettings } from "./PracticeSettings";
import "./typing-stage.css";

export const COUNTDOWN_SEC = 3;

export interface TypingRunSummary {
  durationMs: number;
  correctKeys: number;
  missKeys: number;
  completedWords: number;
  maxCombo: number;
  missKeyCounts: Record<string, number>;
  wordLogs: WordPlayLog[];
  completedHints: Array<{ display: string; hint: string }>;
}

export type TypingSource = "direct" | "repeat" | "composition";

export interface TypingBoardProps {
  recording?: BoardRecording;
  personal?: PersonalMethod;
  kanaBoard?: KanaBoard;
  pendingKanaRef?: KanaBoard["ref"];
  unavailable?: string;
  phase: "ready" | "starting" | "countdown" | "waiting" | "playing";
  startedAtMs?: number;
  startSignal?: ReactNode;
  mode?: PlayMode;
  word: WordItem | null;
  nextWord: WordItem | null;
  reading: string;
  typed: string;
  remaining: string;
  words: WordItem[];
  completed: number;
  score: number;
  accuracy: string | null;
  missFlash: boolean;
  imeWarning: boolean;
  soundOn: boolean;
  shortcutRef: Ref<HTMLElement>;
  onToggleSound: () => void;
  onStart: () => void;
  onAbort: () => void;
  onType: (key: string, code: string, eventMs: number, source: TypingSource) => void;
  onIme: () => void;
  onInputBreak?: () => void;
}

export interface GameBoardProps extends TypingBoardProps {
  packTitle?: ReactNode;
  timeLeftMs: number;
  startedAtMs: number;
  durationSec: number;
  kps: string;
}

export interface ScheduledStart {
  startMs: number; // The shared start mapped to this page's performance clock.
  count: number;
  onMissed: () => void;
  now?: (raw?: number) => number; // Tournament elapsed time includes observed sleep.
  relayCountdown?: boolean;
  fixedWords?: boolean; // Submit completed prompts only, never a partial tail at the shared cutoff.
  cueOnly?: boolean; // Keep the relay digit mounted while the start check is suspended.
  roomEnded?: () => boolean; // Tournament time-up at the last now() sample.
  confirmStart?: (raw?: number) => boolean;
  tryAbort?: (elapsedMs: number, at: number) => boolean; // Keep playing if withdrawal has already closed.
  suspended?: boolean; // Preserve this attempt but hide and disable input during reauthentication.
}

export type ScheduledPromptProps = Pick<TypingBoardProps, "phase" | "word" | "onType" | "onIme" | "onAbort"> & {
  startedAtMs: number;
  children: ReactNode;
};

function Countdown({ seconds, autoScroll = true }: { seconds: number; autoScroll?: boolean }) {
  const number = useRef<HTMLDivElement>(null);
  // Include space for the upcoming reading and guide, even when a keyboard
  // shortcut starts the round without focusing the input.
  useLayoutEffect(() => {
    if (autoScroll) number.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [autoScroll]);
  return <div ref={number} role="status" className="start-countdown text-center font-mono text-7xl font-bold leading-none text-pine sm:text-8xl">
    <span className="sr-only">開始まで</span>{seconds}<span className="sr-only">秒</span>
  </div>;
}

export function GroupStartCue({ seconds, count }: { seconds: number; count: number }) {
  return seconds > COUNTDOWN_SEC
    ? <p role="status" className="stage-notice text-xl font-bold text-pine">{count}人で始めます</p>
    // The live page positions the board at the signal. Leave spectators
    // reading previous results and participants already in place alone.
    : <Countdown seconds={seconds} autoScroll={false} />;
}

export function StartHint() {
  return <p className="mb-5 text-balance text-[13px] text-ink-muted sm:text-sm">{COUNTDOWN_SEC}秒のカウントダウン後に出題します</p>;
}

export function LiveAccuracy({ value, showLabel = false }: { value: string | null; showLabel?: boolean }) {
  return (
    <span className="live-accuracy" data-empty={value === null}>
      {showLabel ? "正確率 " : <span className="sr-only">正確率</span>}
      <b className="text-lg font-bold text-ink">{value ?? "—"}</b>{value !== null && " %"}
    </span>
  );
}

export function inFocusMode(phase: TypingBoardProps["phase"]) {
  return phase !== "ready" && phase !== "starting";
}

type RenderSignal = (seconds: number, cue: ReactNode) => ReactNode;

export function StartSignal({ startMs, count, now, relayCountdown, renderSignal }: Pick<ScheduledStart, "count" | "now" | "relayCountdown"> & {
  startMs: number | (() => number);
  renderSignal?: RenderSignal;
}) {
  const remaining = (at: number) => {
    const start = typeof startMs === "function" ? startMs() : startMs;
    return Math.max(1, Math.ceil((start - at) / 1000));
  };
  const [seconds, setSeconds] = useState(() => remaining(performance.now()));
  useEffect(() => {
    const timer = window.setInterval(() => {
      // Still sample the tournament clock for sleep detection. Only the relay
      // digits follow the reservation on the raw performance timeline.
      const sampled = now?.();
      const next = remaining(relayCountdown ? performance.now() : sampled ?? performance.now());
      // A pending room projection can move later before the order arrives.
      setSeconds(previous => typeof startMs === "function" ? Math.min(previous, next) : next);
    }, 40);
    return () => window.clearInterval(timer);
  }, [startMs, now, relayCountdown]);
  const cue = <GroupStartCue seconds={seconds} count={count} />;
  return <div className="text-center">
    <div className="stage-cue">
      {renderSignal ? renderSignal(seconds, cue) : cue}
    </div>
    <p data-start-hint="" className="mt-4 text-sm text-ink-muted">半角英数に切り替えてください</p>
  </div>;
}

export function keepTypingFocus(e: Pick<MouseEvent, "button" | "preventDefault">) {
  if (e.button === 0) e.preventDefault();
}

function usesNativeKey(e: KeyboardEvent) {
  if (e.defaultPrevented || document.querySelector("dialog[open]")) return true;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest("input, textarea, select, dialog, [contenteditable]:not([contenteditable='false'])")) return true;
  return (e.key === " " || e.key === "Enter") &&
    !!target?.closest("a, button, summary, [role='button'], [role='switch'], [role='tab'], [tabindex='0']");
}

// The shared signal can arrive a little before the word order. Apply the
// same rule while waiting for the order and after the typing board mounts.
export function preventCountdownScroll(e: KeyboardEvent) {
  if (e.key === " " && !usesNativeKey(e) && typingKey(e, true) === "type") e.preventDefault();
}

export function soundButtonProps(phase: TypingBoardProps["phase"], soundOn: boolean, onToggle: () => void) {
  return {
    "aria-pressed": soundOn,
    onClick: onToggle,
    // Space can start play with focus on the page. Keep that focus (or the
    // text input's) on a click, while Tab and keyboard activation stay native.
    onMouseDown: inFocusMode(phase) ? keepTypingFocus : undefined,
  };
}

export interface FirstKeyPreview {
  word: WordItem;
  guide: string;
  reading: string;
  unavailable?: string;
  sound: ReturnType<typeof soundButtonProps>;
  onStart: () => void;
  shortcutRef: Ref<HTMLElement>;
}

type TypingGameProps = {
  // null when the room already owns the countdown while awaiting the order.
  renderSignal?: RenderSignal | null;
  recording?: Recording;
  personal?: PersonalMethod;
  packTitle: ReactNode;
  words: WordItem[];
  onWordComplete?: (word: WordItem) => void;
  onStartSession?: () => Promise<void>;
  openChallenge?: { choice: PersonalMethod; start: (stillStarting: () => boolean) => Promise<number | undefined> };
  onDiscardRun?: () => void;
  onFocusModeChange?: (active: boolean) => void;
  onPlayingChange?: (isPlaying: boolean) => void;
  onTabReturn?: (elapsedMs: number) => void;
  onComplete: (summary: TypingRunSummary, at?: number) => void;
} & (
  | {
      mode?: "timed";
      startMode?: "countdown" | "firstKey";
      renderFirstKeyPreview?: (preview: FirstKeyPreview) => ReactNode;
      abortRef?: Ref<() => void>;
      openingWord?: WordItem;
      board?: ComponentType<GameBoardProps>;
      durationSec?: number;
      onKeyJudged?: (key: string, result: KeyInputResult, elapsedMs: number, inputMs: number | null) => void;
      onInputBreak?: () => void;
      timeBonus?: {
        readonly seconds: number;
        record: (accepted: boolean, elapsedMs: number) => boolean;
      };
      onAbort?: (elapsedMs: number, at?: number) => void;
      scheduled?: ScheduledStart;
      scheduledPrompt?: ComponentType<ScheduledPromptProps>;
    }
  | {
      mode: "ordered"; openingWord?: never; board: ComponentType<TypingBoardProps>; durationSec?: never;
      onKeyJudged?: never; onInputBreak?: never; onAbort?: never; scheduled?: never; startMode?: never; timeBonus?: never;
      renderFirstKeyPreview?: never; scheduledPrompt?: never;
      abortRef?: never;
    }
);

export function TypingGame({
  recording,
  personal,
  packTitle,
  mode = "timed",
  startMode = "countdown",
  renderFirstKeyPreview,
  abortRef,
  board: Board,
  words,
  openingWord,
  onWordComplete,
  onStartSession,
  openChallenge,
  onDiscardRun,
  onFocusModeChange,
  onPlayingChange,
  onTabReturn,
  onComplete,
  onKeyJudged,
  onInputBreak,
  onAbort,
  scheduled,
  renderSignal,
  scheduledPrompt: ScheduledPrompt,
  durationSec = GAME_DURATION_SEC,
  timeBonus,
}: TypingGameProps) {
  const [phase, setPhase] = useState<TypingBoardProps["phase"]>("ready");
  const [countdown, setCountdown] = useState(COUNTDOWN_SEC);
  const { enabled: soundOn } = useSoundSettings();
  const [elapsedMs, setElapsedMs] = useState(0);
  const [currentWord, setCurrentWord] = useState<WordItem | null>(null);
  const [nextWord, setNextWord] = useState<WordItem | null>(null);
  const [displayState, setDisplayState] = useState<RoundGuide | null>(null);
  const [correctKeys, setCorrectKeys] = useState(0);
  const [missKeys, setMissKeys] = useState(0);
  const [missFlash, setMissFlash] = useState(false);
  const [imeWarning, setImeWarning] = useState(false);

  const activation = useButtonActivation();
  const abortDialog = useRef<HTMLDialogElement>(null);
  const shortcutRef = useRef<HTMLElement>(null);
  const phaseRef = useRef(phase);
  const changePhase = useCallback((next: TypingBoardProps["phase"]) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const queueRef = useRef<ReturnType<typeof typingQueue> | null>(null);
  const engineRef = useRef<RoundWord | null>(null);
  const currentWordRef = useRef<WordItem | null>(null);
  const startTimeRef = useRef(0);
  const silentStart = useRef(false);
  const heldBeforeStart = useRef(new Set<string>());
  const correctRef = useRef(0);
  const missRef = useRef(0);
  const completedWordsRef = useRef(0);
  const comboRef = useRef(0);
  const maxComboRef = useRef(0);
  const wordCorrectRef = useRef(0);
  const wordMissRef = useRef(0);
  const missKeyCountsRef = useRef<Record<string, number>>({});
  const wordLogsRef = useRef<WordPlayLog[]>([]);
  const completedHintsRef = useRef<Map<string, string>>(new Map());
  const finishedRef = useRef(false);
  const missTimerRef = useRef<number | null>(null);
  const imeTimerRef = useRef<number | null>(null);

  // Only the Web public courses can combine a server seed with a personal
  // choice. Room sessions, greetings and synchronized games stay roman.
  if (scheduled || onStartSession || openingWord || mode !== "timed" || startMode !== "countdown") {
    openChallenge = undefined;
  }
  if (scheduled || onStartSession || openingWord) personal = undefined;
  else if (openChallenge) personal = openChallenge.choice;
  const kana = personal?.method === "kana";
  const prepared = useMemo(() => kana && words.length ? prepareKanaWords(words) : undefined, [kana, words]);
  const unavailable = prepared === null ? "このお題はかな入力で打てません。英字・ローマ字に切り替えてください。" : undefined;
  const active = inFocusMode(phase);
  // Pin the board for ordinary runs across query changes. For recorded runs,
  // final confirmation outlives the recorder, even if it fails before play.
  const runRef = useRef<{ recorder?: Recording["actions"]; confirmed: boolean } | null>(null);
  const recorder = phase === "ready" ? recording?.actions : runRef.current?.recorder;
  const confirmed = phase !== "ready" && !!runRef.current?.confirmed;
  const choosing = recording && confirming(recording.state);
  const framed = recordingLayout(recording?.state);
  const pendingControl = useRef<HTMLElement | null>(null);
  const { ref: kanaRef, start: kanaStart, binding, unsupported, hintId } = useKanaBoard(
    kana && active, (stroke, { eventMs, nowMs }) => judge(stroke, stroke.code, eventMs, "direct", nowMs),
    () => warnIme(), beforeStart => beforeStart ? cancelStart() : abortGame(), onInputBreak,
  );
  // Attaching kana input focuses its board. Preserve a control the player
  // selected during server acceptance, including a Space still held on Stop.
  useLayoutEffect(() => {
    const control = pendingControl.current;
    pendingControl.current = null;
    if (control?.isConnected && document.activeElement === kanaRef.current) control.focus({ preventScroll: true });
  }, [active, kanaRef]);

  // Scheduled rounds stay in "ready" until the shared start. First-key
  // and ordered exercises show their opening word before play.
  const usesCountdown = mode === "timed" && (!!scheduled || startMode === "countdown");
  const totalMs = useCallback(() => (durationSec + (timeBonus?.seconds ?? 0)) * 1000, [durationSec, timeBonus]);
  const scheduledNow = scheduled?.now;
  const roomEnded = scheduled?.roomEnded;
  const timedOut = useCallback((now: number) => {
    if (mode !== "timed") return false;
    if (roomEnded?.()) return true;
    // Compare against the actual deadline for bonus keys. Subtracting a
    // fractional start can round an exact tie down to 29,999.999… ms.
    if (scheduledNow || timeBonus || kana || openChallenge) return now >= startTimeRef.current + totalMs();
    return now - startTimeRef.current >= durationSec * 1000;
  }, [durationSec, kana, mode, openChallenge, roomEnded, scheduledNow, timeBonus, totalMs]);
  const previewWord = usesCountdown ? null : openingWord ?? words[0] ?? null;
  const preview = useMemo(() => previewWord && prepared !== null
    ? roundWord(previewWord, mode === "ordered", prepared).display()
    : null, [mode, previewWord, prepared]);

  // The page switches to its typing layout before the first key or countdown.
  // Only the actual start of play counts as a visit/usage event.
  const beginPlay = useCallback((startMs: number) => {
    startTimeRef.current = startMs;
    changePhase("playing");
    onPlayingChange?.(true);
  }, [changePhase, onPlayingChange]);

  const leaveGame = useCallback((keepVideo?: "timeout" | "interrupted") => {
    if (keepVideo) recorder?.stop(keepVideo);
    else recorder?.discard();
    const playing = phaseRef.current === "playing";
    finishedRef.current = true;
    changePhase("ready");
    onFocusModeChange?.(false);
    if (playing) onPlayingChange?.(false);
  }, [changePhase, onFocusModeChange, onPlayingChange, recorder]);

  const unmount = useEffectEvent(() => {
    const phase = phaseRef.current;
    phaseRef.current = "ready"; // Invalidate a pending session request.
    if (phase === "playing") onPlayingChange?.(false);
    if (inFocusMode(phase)) onFocusModeChange?.(false);
  });

  const overtime = !!timeBonus;
  // Listen before confirmation: navigation can precede the first render of
  // "starting". A cached document must drop its timer before it freezes.
  const discardOnNavigation = useEffectEvent((event: Event) => {
    // Overtime also drops its clock on pagehide for ordinary runs.
    const discard = runRef.current?.confirmed || (overtime && event.type === "pagehide");
    if (!discard || phaseRef.current === "ready") return;
    flushSync(() => {
      soundEngine.cancelPending();
      pendingControl.current = null;
      leaveGame();
      setElapsedMs(0);
      onDiscardRun?.();
    });
  });
  useLayoutEffect(() => {
    if (!recorder && !overtime) return;
    window.addEventListener("pagehide", discardOnNavigation);
    if (recorder) window.addEventListener("popstate", discardOnNavigation);
    return () => {
      window.removeEventListener("pagehide", discardOnNavigation);
      window.removeEventListener("popstate", discardOnNavigation);
    };
  }, [recorder, overtime]);

  // A letter can be held while switching from kana to Roman before Start.
  const localTimed = mode === "timed" && !scheduled;
  useEffect(() => {
    // Overtime already rejects every repeat. A lost keyup must never block
    // an independent IME commit that happens to use the same key code.
    if (!localTimed || overtime) return;
    // Capture both the page shortcut and the focused input. Ignore repeats
    // of keys held across the signal, without changing repeats during play.
    const trackKey = (e: KeyboardEvent) => {
      if (e.repeat || e.key.length !== 1) return;
      const code = e.code || e.key;
      const phase = phaseRef.current;
      // A key pressed before the signal can arrive after the timer callback.
      const early = usesCountdown && (e.timeStamp < startTimeRef.current ||
        (phase === "countdown" && performance.now() < startTimeRef.current));
      const control = framed && e.key === " " && e.target instanceof Element && e.target.closest("button, dialog");
      if (!inFocusMode(phase) || early || control || (phase === "waiting" && e.key === " ")) {
        heldBeforeStart.current.add(code);
      } else {
        heldBeforeStart.current.delete(code);
      }
    };
    window.addEventListener("keydown", trackKey, true);
    return () => window.removeEventListener("keydown", trackKey, true);
  }, [localTimed, usesCountdown, overtime, framed]);

  useEffect(() => {
    soundEngine.preload();
    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code || e.key;
      heldBeforeStart.current.delete(code);
      soundEngine.release(code);
    };
    const cancel = () => soundEngine.cancelPending();
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", cancel);
    return () => {
      unmount();
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);

  const loadNextWord = useCallback(() => {
    if (prepared === null) return false;
    const item = queueRef.current?.next();
    if (!item || item.done) return false;
    const { word, nextWord } = item.value;
    currentWordRef.current = word;
    wordCorrectRef.current = 0;
    wordMissRef.current = 0;
    const engine = roundWord(word, mode === "ordered", prepared);
    engineRef.current = engine;
    setCurrentWord(word);
    setNextWord(nextWord);
    setDisplayState(engine.display());
    return true;
  }, [mode, prepared]);

  const finishGame = useCallback((background = false, at?: number) => {
    if (finishedRef.current) return;
    leaveGame("timeout");

    // A background tab may not run the final timer callback until much later.
    // Timed scores and the last unfinished log end at the same deadline.
    const timedScore = mode === "timed" && !scheduled?.fixedWords;
    const durationMs = timedScore ? totalMs() : Math.max(0, Math.round(performance.now() - startTimeRef.current));
    if (timedScore && currentWordRef.current && (wordCorrectRef.current || wordMissRef.current)) {
      wordLogsRef.current.push({
        wordId: currentWordRef.current.id,
        completedAtMs: durationMs,
        correctKeys: wordCorrectRef.current,
        missKeys: wordMissRef.current,
        completed: false,
      });
    }

    if (timeBonus && (background || document.hidden || !correctRef.current)) soundEngine.cancelPending();
    else soundEngine.playFinish();
    const completedHints = [...completedHintsRef.current.entries()]
      .slice(0, 6)
      .map(([display, hint]) => ({ display, hint }));

    const summary = {
      durationMs,
      correctKeys: correctRef.current,
      missKeys: missRef.current,
      completedWords: completedWordsRef.current,
      maxCombo: maxComboRef.current,
      missKeyCounts: { ...missKeyCountsRef.current },
      wordLogs: [...wordLogsRef.current],
      completedHints,
    };
    if (scheduledNow) onComplete(summary, at);
    else onComplete(summary);
  }, [leaveGame, mode, onComplete, scheduled?.fixedWords, scheduledNow, timeBonus, totalMs]);

  const startGame = useCallback(async (surfaceConfirmed?: boolean) => {
    if (unavailable || words.length === 0 || phaseRef.current !== "ready" || (timeBonus && document.hidden)) return;
    if (kana && (document.hidden || hasOpenDialog(document))) return;
    if (recorder && !recorder.start(surfaceConfirmed)) return;
    const run = { recorder, confirmed: surfaceConfirmed !== undefined };
    runRef.current = run;
    void soundEngine.prepare();
    changePhase("starting");
    const stillStarting = () => runRef.current === run && phaseRef.current === "starting";
    let seed: number | undefined;
    try {
      if (openChallenge) seed = await openChallenge.start(stillStarting);
      else if (onStartSession) await onStartSession();
    } catch {
      if (stillStarting()) {
        recorder?.discard();
        changePhase("ready");
      }
      return;
    }

    if (!stillStarting()) return;
    if (kana && openChallenge && run.confirmed) {
      const focus = document.activeElement;
      // Closing settings can already have returned focus to the future board.
      if (focus instanceof HTMLElement && focus !== document.body && focus !== kanaRef.current && !focus.closest("dialog")) {
        pendingControl.current = focus;
      }
    }
    finishedRef.current = false;
    correctRef.current = 0;
    missRef.current = 0;
    completedWordsRef.current = 0;
    comboRef.current = 0;
    maxComboRef.current = 0;
    missKeyCountsRef.current = {};
    wordLogsRef.current = [];
    completedHintsRef.current = new Map();
    queueRef.current = typingQueue(words, scheduled ? "ordered" : mode, openingWord, seed);

    setCorrectKeys(0);
    setMissKeys(0);
    setElapsedMs(0);
    setImeWarning(false);
    setMissFlash(false);

    loadNextWord();
    onFocusModeChange?.(true);
    if (scheduled || mode === "ordered") {
      const startMs = scheduled?.startMs ?? performance.now();
      if (kana) kanaStart.current = { mode: "untimed", startMs };
      beginPlay(startMs);
    } else if (startMode === "firstKey") {
      if (kana) kanaStart.current = { mode: "firstKey", waitingSinceMs: performance.now(), durationMs: totalMs() };
      changePhase("waiting");
    } else {
      const now = performance.now();
      startTimeRef.current = now + COUNTDOWN_SEC * 1000;
      if (kana) kanaStart.current = { mode: "scheduled", startMs: startTimeRef.current, durationMs: totalMs(), cancelSinceMs: now };
      setCountdown(COUNTDOWN_SEC);
      changePhase("countdown");
      recorder?.countdown(now, () => startTimeRef.current + totalMs());
    }
  }, [beginPlay, changePhase, kana, kanaRef, kanaStart, loadNextWord, mode, onFocusModeChange, onStartSession, openChallenge, openingWord, recorder, scheduled, startMode, timeBonus, totalMs, unavailable, words]);

  // Use the same deadline for the displayed number, the first key and Escape.
  // The browser can dispatch input before the final timeout gets a turn.
  const checkCountdown = useCallback((now: number, hiddenAt = now) => {
    if (phaseRef.current !== "countdown") return;
    const start = startTimeRef.current;
    if (document.hidden) {
      if (timeBonus) soundEngine.cancelPending();
      if (!timeBonus || hiddenAt < start) {
        leaveGame();
        return;
      }
    }
    if (now < start) return;
    if (timeBonus) {
      // A stalled timer can miss some or all of the round. Don't render
      // a fresh 30 seconds, or play a cue for an already expired round.
      if (timedOut(now)) {
        finishGame();
        return;
      }
      setElapsedMs(now - start);
      silentStart.current = document.hidden;
    }
    beginPlay(start);
  }, [beginPlay, finishGame, leaveGame, timeBonus, timedOut]);

  useEffect(() => {
    if (phase !== "countdown") return;
    let timer: number;
    const update = (event?: Event) => {
      window.clearTimeout(timer);
      const now = performance.now();
      // A visibility event may be delivered after the start deadline.
      checkCountdown(now, event ? Math.min(event.timeStamp, now) : now);
      if (phaseRef.current !== "countdown") return;
      const remaining = startTimeRef.current - now;
      const seconds = Math.ceil(remaining / 1000);
      setCountdown(seconds);
      timer = window.setTimeout(update, Math.ceil(remaining - (seconds - 1) * 1000));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [checkCountdown, phase]);

  useEffect(() => {
    if (!scheduled || scheduled.suspended || phaseRef.current !== "ready" || finishedRef.current) return;
    let hidden = document.hidden;
    let timer: number;
    let decided = false;
    const check = () => {
      if (decided) return;
      const raw = performance.now();
      const remaining = scheduled.startMs - (scheduled.now?.(raw) ?? raw);
      if (remaining > 0) {
        hidden = document.hidden;
        window.clearTimeout(timer);
        // Recheck at each tournament countdown boundary even without a visibility event.
        const delay = scheduled.now ? remaining - (Math.ceil(remaining / 1000) - 1) * 1000 : remaining;
        timer = window.setTimeout(check, Math.ceil(delay));
        return;
      }
      // A tournament can revalidate the reservation on return, whichever
      // arrives first: visibilitychange, a delayed timer or the first key.
      if (scheduled.confirmStart && document.hidden) return;
      decided = true;
      if (scheduled.confirmStart) {
        if (scheduled.confirmStart(raw)) {
          void startGame();
          // A late fixed relay cue must open with only the time still left.
          if (scheduled.now || scheduled.fixedWords) setElapsedMs(-remaining);
        }
      } else if (hidden || document.hidden || -remaining >= durationSec * 1000) scheduled.onMissed();
      else void startGame();
    };
    check();
    document.addEventListener("visibilitychange", check);
    // A physical key can be queued at the start instant before the timer runs.
    window.addEventListener("keydown", check, true);
    // Some touch keyboards deliver the first character without a keydown.
    if (ScheduledPrompt) window.addEventListener("input", check, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("keydown", check, true);
      if (ScheduledPrompt) window.removeEventListener("input", check, true);
    };
  }, [durationSec, scheduled, startGame, ScheduledPrompt]);

  // Use the Escape event's clock for a countdown cancellation, even if the
  // start timer has already run. Never discard a later, scored attempt.
  const cancelStart = useCallback(() => {
    if (finishedRef.current || correctRef.current || missRef.current) return;
    if (timeBonus) soundEngine.cancelPending();
    leaveGame();
    setElapsedMs(0);
  }, [leaveGame, timeBonus]);

  const resetGame = useCallback(() => {
    if (timeBonus && (document.hidden || document.querySelector("dialog[open]"))) return;
    const now = scheduledNow?.() ?? performance.now();
    checkCountdown(now);
    if (phaseRef.current === "waiting" || phaseRef.current === "countdown") return cancelStart();
    if (finishedRef.current || phaseRef.current !== "playing") return;
    const elapsed = now - startTimeRef.current;
    if (timedOut(now)) {
      finishGame(false, now);
      return;
    }
    if (scheduled?.tryAbort && !scheduled.tryAbort(elapsed, now)) return;
    soundEngine.cancelPending();
    leaveGame(timeBonus ? "interrupted" : undefined);
    setElapsedMs(0);
    if (scheduledNow) onAbort?.(elapsed, now);
    else onAbort?.(elapsed);
  }, [cancelStart, checkCountdown, finishGame, leaveGame, onAbort, scheduled, scheduledNow, timeBonus, timedOut]);

  const abortGame = useCallback(() => {
    if (scheduled?.confirmStart && document.hidden) return;
    if (mode === "ordered" && completedWordsRef.current > 0) {
      abortDialog.current?.showModal();
      return;
    }
    resetGame();
  }, [mode, resetGame, scheduled]);
  useImperativeHandle(abortRef, () => abortGame, [abortGame]);

  function continueGame() {
    if (!abortDialog.current?.open) return;
    abortDialog.current.close();
    // A later native close event must not take focus back from a control.
    if (phaseRef.current === "playing") kanaRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (phase === "playing" && !(overtime && (silentStart.current || document.hidden))) {
      soundEngine.playStart({ skipIfSuspended: overtime });
    }
  }, [phase, overtime]);

  // Changing a setting updates the completion callback, but must not restart the clock.
  const finishOnTimeout = useEffectEvent(finishGame);
  useEffect(() => {
    // Ordered practice measures duration on completion and has no live clock.
    if (mode !== "timed" || phase !== "playing") return;
    let hidden = document.hidden;
    const tick = (event?: Event) => {
      const now = scheduledNow?.() ?? performance.now();
      const elapsed = now - startTimeRef.current;
      // A suspended timer may first cross a milestone or the deadline on return.
      if (event && !document.hidden) onTabReturn?.(elapsed);
      if (timeBonus && event && document.hidden) soundEngine.cancelPending();
      setElapsedMs(elapsed);
      if (timedOut(now)) {
        window.clearInterval(interval);
        finishOnTimeout(hidden, now);
      }
      hidden = document.hidden;
    };
    const interval = window.setInterval(tick, 50);
    document.addEventListener("visibilitychange", tick);
    return () => {
      document.removeEventListener("visibilitychange", tick);
      window.clearInterval(interval);
    };
  }, [mode, onTabReturn, phase, scheduledNow, timeBonus, timedOut]);

  const warnIme = useCallback(() => {
    if (timeBonus && document.hidden) return;
    onInputBreak?.();
    setImeWarning(true);
    if (imeTimerRef.current) window.clearTimeout(imeTimerRef.current);
    imeTimerRef.current = window.setTimeout(() => {
      imeTimerRef.current = null;
      setImeWarning(false);
    }, 3000);
  }, [onInputBreak, timeBonus]);

  useEffect(() => {
    if (phase !== "playing" || !onInputBreak) return;
    // Break the interval even when focus or visibility returns within one second.
    const events = ["blur", "focus", "visibilitychange", "compositionstart", "compositionend", "paste", "drop"];
    for (const event of events) window.addEventListener(event, onInputBreak, true);
    return () => {
      for (const event of events) window.removeEventListener(event, onInputBreak, true);
    };
  }, [onInputBreak, phase]);

  useEffect(() => () => {
    if (imeTimerRef.current) window.clearTimeout(imeTimerRef.current);
    if (missTimerRef.current) window.clearTimeout(missTimerRef.current);
  }, []);

  const judge = useCallback((input: string | Stroke, code: string, eventMs: number, source: TypingSource, now: number) => {
    if (kana !== (typeof input !== "string")) return;
    const key = typeof input === "string" ? input : strokeId(input);
    const direct = source === "direct";
    if (timeBonus && (source === "repeat" || document.hidden || document.querySelector("dialog[open]"))) return;
    checkCountdown(now);
    if (phaseRef.current === "waiting") {
      if (!direct || document.hidden || (!kana && !/^[!-~]$/.test(key))) return;
      beginPlay(now);
    }
    if (phaseRef.current !== "playing" || finishedRef.current) return;
    const elapsed = now - startTimeRef.current;
    if (scheduled && (scheduled.suspended || elapsed < 0 || document.hidden || (ScheduledPrompt && source === "repeat"))) return;
    // Event timestamps (including IME commits) stay on the raw timeline.
    if (usesCountdown && eventMs < startTimeRef.current) return;
    if (!direct && heldBeforeStart.current.has(code)) return;
    if (timedOut(now)) {
      finishGame(false, now);
      return;
    }
    if (timeBonus && !kana && !/^[ -~]$/.test(key)) return;
    const eng = engineRef.current;
    if (!eng) return;

    const res = eng.input(input);
    if (!res) return;
    // Repeats and composition still have a start boundary, but no reliable
    // inter-key interval for practice statistics.
    onKeyJudged?.(key, res, elapsed, direct && !document.hidden ? eventMs : null);
    const before = timeBonus?.seconds ?? 0;
    if (timeBonus?.record(res.accepted, elapsed)) {
      // Update the input deadline synchronously, even for queued keys.
      binding.current?.extendBy((timeBonus.seconds - before) * 1000);
      setElapsedMs(elapsed);
      soundEngine.playBonus();
    } else {
      const sound = !res.accepted ? "miss" : res.wordCompleted ? "clear" : "hit";
      soundEngine.press(code, key, sound);
    }
    if (res.accepted) {
      if (timeBonus && missTimerRef.current !== null) {
        window.clearTimeout(missTimerRef.current);
        missTimerRef.current = null;
        setMissFlash(false);
      }
      if (imeTimerRef.current !== null) {
        window.clearTimeout(imeTimerRef.current);
        imeTimerRef.current = null;
        setImeWarning(false);
      }
      correctRef.current += 1;
      wordCorrectRef.current += 1;
      comboRef.current += 1;
      if (comboRef.current > maxComboRef.current) {
        maxComboRef.current = comboRef.current;
      }
      setCorrectKeys(correctRef.current);
      setDisplayState(eng.display());

      if (res.wordCompleted) {
        completedWordsRef.current += 1;
        if (currentWordRef.current) {
          onWordComplete?.(currentWordRef.current);
          if (currentWordRef.current.hint) {
            completedHintsRef.current.set(
              currentWordRef.current.display,
              currentWordRef.current.hint,
            );
          }
          wordLogsRef.current.push({
            wordId: currentWordRef.current.id,
            completedAtMs: Math.max(0, Math.round(elapsed)),
            correctKeys: wordCorrectRef.current,
            missKeys: wordMissRef.current,
            completed: true,
          });
        }
        if (!loadNextWord()) finishGame(false, now);
      }
    } else {
      missRef.current += 1;
      wordMissRef.current += 1;
      comboRef.current = 0;
      const missed = res.expectedKey === " " && kana ? "Space" : res.expectedKey || key.toLowerCase();
      missKeyCountsRef.current[missed] = (missKeyCountsRef.current[missed] ?? 0) + 1;

      setMissKeys(missRef.current);
      setMissFlash(true);
      if (missTimerRef.current) window.clearTimeout(missTimerRef.current);
      missTimerRef.current = window.setTimeout(() => setMissFlash(false), 180);
    }
  }, [beginPlay, binding, checkCountdown, finishGame, kana, loadNextWord, onKeyJudged, onWordComplete, scheduled, ScheduledPrompt, timeBonus, timedOut, usesCountdown]);

  const typeKey = useCallback<TypingBoardProps["onType"]>((key, code, eventMs, source) => {
    judge(key, code, eventMs, source, scheduledNow?.() ?? performance.now());
  }, [judge, scheduledNow]);

  // A Space pressed as soon as history restores must start with the restored method.
  useLayoutEffect(() => {
    if (scheduled?.suspended) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (choosing) {
        if (typingKey(e, true) === "abort" && !hasOpenDialog(document)) {
          e.preventDefault();
          recorder?.cancel();
        }
        return;
      }
      if (kana && (phaseRef.current !== "ready" || unavailable || hasOpenDialog(document))) return;
      if (phaseRef.current === "starting" || (scheduled && (phaseRef.current !== "playing" || e.repeat))) {
        return preventCountdownScroll(e);
      }
      if (usesNativeKey(e)) return;

      const action = typingKey(e, phaseRef.current !== "ready", mode === "ordered");
      if (action === "ignore") return;
      // Only claim a page shortcut when its key hint is visible. This also
      // leaves Space available for scrolling on touch devices with keyboards.
      if (action === "start") {
        const hint = shortcutRef.current;
        if (!hint || hint.closest("button:disabled")) return;
        const { top, bottom, height, left, right } = hint.getBoundingClientRect();
        const header = document.querySelector("header.sticky")?.getBoundingClientRect().bottom ?? 0;
        if (!height || top < Math.max(0, header) || bottom > window.innerHeight || left < 0 || right > window.innerWidth) return;
      }
      if (action === "ime") {
        if (phaseRef.current !== "countdown") warnIme();
        return;
      }
      e.preventDefault();
      if (action === "start") void startGame();
      else if (action === "abort") abortGame();
      else typeKey(e.key, e.code || e.key, e.timeStamp, e.repeat ? "repeat" : "direct");
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [abortGame, choosing, kana, mode, recorder, scheduled, startGame, typeKey, unavailable, warnIme]);

  if (scheduled?.suspended && !scheduled.cueOnly) return null;

  const durationMs = totalMs();
  const timeLeftMs = Math.max(0, durationMs - elapsedMs);
  const elapsedSec = Math.max(0.5, elapsedMs / 1000);
  const liveKps = mode === "timed" && phase === "playing" ? (correctKeys / elapsedSec).toFixed(1) : "0.0";
  const metrics = practiceMetrics(correctKeys, missKeys, elapsedMs);
  const liveAcc = correctKeys + missKeys > 0 ? formatAccuracy(metrics.accuracy) : null;
  const progressPct = Math.max(0, Math.min(100, (timeLeftMs / durationMs) * 100));

  const showCurrent = phase === "playing" || phase === "waiting";
  const guide = showCurrent ? displayState : preview;
  const kanaBoard = kana && active ? { ref: kanaRef, nextKey: guide?.nextKey, unsupported, hintId } : undefined;
  const word = showCurrent ? currentWord : previewWord;
  const startSignal = phase === "countdown" ? <Countdown seconds={countdown} autoScroll={!framed} /> : null;

  if (Board) {
    const board = (
      <Board
        recording={recorder && {
          actions: recorder, state: recording?.state ?? { phase: "idle" }, available: !!recording, confirmed, onConfirm: startGame,
        }}
        phase={phase}
        personal={personal}
        kanaBoard={kanaBoard}
        pendingKanaRef={openChallenge && kana && confirmed && phase === "starting" ? kanaRef : undefined}
        unavailable={unavailable}
        packTitle={packTitle}
        startSignal={startSignal}
        mode={mode}
        word={word}
        nextWord={phase === "playing" ? nextWord : null}
        reading={!showCurrent && !kana ? previewWord?.reading ?? "" : guide?.reading ?? ""}
        typed={guide?.typed ?? ""}
        remaining={guide?.remaining ?? ""}
        words={words}
        timeLeftMs={timeLeftMs}
        startedAtMs={startTimeRef.current}
        durationSec={durationMs / 1000}
        score={metrics.score}
        accuracy={framed && !active ? null : liveAcc}
        kps={liveKps}
        completed={active ? completedWordsRef.current : 0}
        missFlash={active && missFlash}
        imeWarning={active && imeWarning}
        soundOn={soundOn}
        shortcutRef={shortcutRef}
        onToggleSound={toggleSound}
        onStart={() => void startGame()}
        onAbort={abortGame}
        onType={typeKey}
        onIme={warnIme}
        onInputBreak={onInputBreak}
      />
    );
    if (mode !== "ordered") return board;
    return (
      <>
        {board}
        <dialog ref={abortDialog} className="practice-settings" aria-label="練習を中断しますか？"
          onKeyDown={event => {
            if (event.key === "Escape" && event.repeat) event.preventDefault();
          }}
          onCancel={event => { event.preventDefault(); continueGame(); }}>
          <header><h2>練習を中断しますか？</h2></header>
          <p className="p-5">中断すると、ここまでの入力が消えて最初に戻ります。</p>
          <footer>
            <button type="button" className="btn-keycap-light" onClick={continueGame}>続ける</button>
            <button type="button" className="btn-keycap" onClick={() => {
              abortDialog.current?.close();
              resetGame();
            }}>中断する</button>
          </footer>
        </dialog>
      </>
    );
  }

  const sound = soundButtonProps(phase, soundOn, toggleSound);
  if (phase === "ready" && !usesCountdown && previewWord && renderFirstKeyPreview) {
    return renderFirstKeyPreview({
      word: previewWord, reading: kana ? preview?.reading ?? "" : previewWord.reading, guide: preview?.remaining ?? "",
      unavailable, sound, onStart: startGame, shortcutRef,
    });
  }

  // Keep both tools at the right edge when the exit button appears.
  const toolbar = (
    <div {...(personal && activation)} className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-1 text-xs text-ink-muted">
      <span className="font-mono">{scheduled?.fixedWords ? `${completedWordsRef.current} / ${words.length}題 完了` : `${durationSec}s`}</span>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 sm:gap-x-5">
        {active && <button type="button" onClick={abortGame}
          className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 whitespace-nowrap hover:text-ink sm:px-1">
          <kbd className="keycap-badge">Esc</kbd>
          <span>{scheduled?.fixedWords ? "棄権" : "終了"}</span>
        </button>}
        <PracticeSettings {...sound} timing={phase === "playing"} resumeInput={kanaBoard?.ref} />
      </div>
    </div>
  );

  const startControls = !active && !scheduled && (
    <div className="flex flex-col items-center gap-4" {...(personal && activation)}>
      <button
        type="button"
        disabled={phase === "starting" || words.length === 0 || !!unavailable}
        onClick={() => void startGame()}
        className="btn-keycap px-7 py-3 text-sm font-bold"
      >
        <kbd ref={shortcutRef} className="keycap-badge-on-pine">Space</kbd>
        <span>{phase === "starting" ? "準備中…" : "で開始"}</span>
      </button>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-ink-muted">
        <span>制限時間 {durationSec}秒 · 全{words.length + (openingWord ? 1 : 0)}問</span>
      </div>
      {unavailable ? <p role="alert" className="text-sm text-shu">{unavailable}</p> :
        <p className="text-[11px] font-medium text-ink-muted">{kana ? kanaRequirements : "半角英数（直接入力）で打ってください"}</p>}
      <p className="text-[11px] font-medium text-ink-muted sm:hidden">
        ※ タイピング練習はPC（物理キーボード）からお試しください
      </p>
    </div>
  );
  if (!active && !usesCountdown) {
    return (
      <div className="demo-stage mx-auto max-w-3xl py-6 text-center sm:py-10">
        {toolbar}
        {previewWord ? (
          <div>
            <div className="text-3xl font-bold text-ink sm:text-4xl">{previewWord.display}</div>
            <div className="mt-2 text-sm text-ink-muted">{preview?.reading ?? previewWord.reading}</div>
            <div className="mt-4 font-mono text-xl tracking-wider text-ink-muted sm:text-2xl">{preview?.remaining}</div>
          </div>
        ) : <div className="py-8 text-sm text-ink-muted">お題を読み込み中…</div>}
        <div className="mt-9">{startControls}</div>
      </div>
    );
  }

  const nextChar = displayState?.remaining[0] ?? "";
  const restChars = displayState?.remaining.slice(1) ?? "";
  // Keep the native field outside the switching signal/word subtree.
  const prompt = (children: ReactNode) => scheduled && ScheduledPrompt
    ? <ScheduledPrompt phase={active ? phase : "countdown"} word={word} startedAtMs={scheduled.startMs}
        onAbort={abortGame} onType={typeKey} onIme={warnIme}>{children}</ScheduledPrompt>
    : children;

  return (
    <div className={scheduled ? "" : usesCountdown ? "typing-stage room-stage" : "demo-stage mx-auto max-w-3xl py-6 [overflow-wrap:anywhere] sm:py-10"}>
      <div className={usesCountdown ? "stage-head" : "demo-head"}>
        {toolbar}

        {active && <>
          <div className="h-[3px] w-full bg-[#D6D3C7]">
            <div
              className={`h-full transition-all duration-75 ${
                timeLeftMs <= 10000 ? "bg-[#B83B2A]" : "bg-[#176448]"
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className={`${usesCountdown ? "room-stats mt-4" : "demo-stats mt-7"} flex flex-wrap items-baseline justify-center gap-4 font-mono text-sm text-ink-muted sm:gap-10 sm:text-base`}>
            <span>
              <strong className="text-lg font-bold text-[#202622]">
                {(timeLeftMs / 1000).toFixed(1)}
              </strong>{" "}
              秒
            </span>
            <span>
              <strong className="text-lg font-bold text-[#202622]">{liveKps}</strong> 打/秒
            </span>
            <LiveAccuracy value={liveAcc} />
          </div>

          {!kana && imeWarning && (
            <div role="status" className="mt-5 border border-[#B83B2A]/40 bg-[#FBECE9] px-4 py-2 text-center text-xs font-bold text-[#B83B2A]">
              日本語入力（IME）がオンになっています。半角英数に切り替えてください。
            </div>
          )}
        </>}
      </div>
      {prompt(!active && scheduled ? (renderSignal === null ? null : <StartSignal {...scheduled} renderSignal={renderSignal} />) : !active ? (
        <div className="text-center">
          <div className="stage-cue">
            <p className="stage-title" data-long={typeof packTitle === "string" && packTitle.length > 24}>{words.length ? packTitle : "お題を読み込み中…"}</p>
          </div>
          {words.length > 0 && <StartHint />}
          {startControls}
        </div>
      ) : startSignal ? (
        <div {...kanaBoardProps(kanaBoard)} className="stage-cue">{startSignal}</div>
      ) : <div {...kanaBoardProps(kanaBoard)} className={`text-center ${usesCountdown ? "pb-7" : "demo-prompt py-8 sm:py-16"} ${missFlash ? "animate-shake" : ""}`}>
        <div className={`${usesCountdown ? "stage-cue room-word " : ""}text-3xl font-bold text-ink sm:text-5xl`}>
          {currentWord?.display}
        </div>
        <div className={`text-base text-ink-muted ${usesCountdown ? "" : "mt-3"}`}>{displayState?.reading}</div>

        <div className={`${usesCountdown ? "mt-4" : "mt-8"} overflow-x-auto pb-1 font-mono text-2xl font-medium tracking-wider sm:text-3xl`}>
          <span className="text-[#176448]">{kana ? displayState?.typed.replaceAll(" ", "␣") : displayState?.typed}</span>
          {nextChar && (
            <span
              className={`border-b-2 pb-0.5 font-bold ${
                missFlash
                  ? "border-[#B83B2A] bg-[#FBECE9] text-[#B83B2A] motion-reduce:outline-2 motion-reduce:outline-shu"
                  : "animate-caret border-[#176448] text-[#202622]"
              }`}
            >
              {nextChar === " " ? "␣" : nextChar}
            </span>
          )}
          <span className="text-[#6E756F]">{restChars.replace(/ /g, "␣")}</span>
        </div>
        {kanaBoard && <KanaHint board={kanaBoard} imeWarning={imeWarning} />}
      </div>)}

      {phase === "waiting" ? (
        <div className="demo-hint border-t border-rule pt-4 text-center">
          <p role="status" className="font-bold text-pine">最初の1打で計測開始</p>
          <p className="mt-1 text-sm text-ink-muted">{kana ? kanaRequirements : "パソコンか外付けキーボードで、半角英数を入力してください。"}</p>
        </div>
      ) : phase === "playing" && nextWord && (
        <div className="border-t border-[#D6D3C7] pt-4 text-center text-sm text-ink-muted">
          次　<span className="text-[#58605A]">{nextWord.display}</span>
        </div>
      )}
    </div>
  );
}
