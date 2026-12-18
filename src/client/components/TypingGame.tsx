import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { TypingDisplayState } from "../../shared/typing-engine";
import type { WordItem, WordPlayLog } from "../../shared/types";
import { createWordEngine, type WordEngine } from "../../shared/word-typing";
import { soundEngine } from "../lib/sound";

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

// Both boards share the same queue, timer, scoring, and physical key handler.
export interface GameBoardProps {
  phase: "ready" | "starting" | "playing";
  word: WordItem | null;
  nextWord: WordItem | null;
  reading: string;
  typed: string;
  remaining: string;
  timeLeftMs: number;
  durationSec: number;
  accuracy: string;
  kps: string;
  completed: number;
  missFlash: boolean;
  imeWarning: boolean;
  soundOn: boolean;
  onToggleSound: () => void;
  onStart: () => void;
  onAbort: () => void;
  onType: (key: string, code?: string) => void;
  onIme: () => void;
}

export function soundButtonProps(phase: GameBoardProps["phase"], soundOn: boolean, onToggle: () => void) {
  return {
    type: "button" as const,
    "aria-pressed": soundOn,
    onClick: onToggle,
    // Space can start play with focus on the page. Keep that focus (or the
    // text input's) on a click, while Tab and keyboard activation stay native.
    onMouseDown: (e: Pick<MouseEvent, "button" | "preventDefault">) => {
      if (phase === "playing" && e.button === 0) e.preventDefault();
    },
  };
}

interface TypingGameProps {
  board?: ComponentType<GameBoardProps>;
  packTitle: string;
  words: WordItem[];
  onStartSession?: () => Promise<void>;
  onPlayingChange?: (isPlaying: boolean) => void;
  onComplete: (summary: TypingRunSummary) => void;
  durationSec?: number;
}

function shuffleWords(words: WordItem[]): WordItem[] {
  const copy = [...words];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function TypingGame({
  board: Board,
  words,
  onStartSession,
  onPlayingChange,
  onComplete,
  durationSec = GAME_DURATION_SEC,
}: TypingGameProps) {
  const [phase, setPhase] = useState<"ready" | "starting" | "playing">("ready");
  const [soundOn, setSoundOn] = useState(() => soundEngine.isEnabled());
  const [timeLeftMs, setTimeLeftMs] = useState(durationSec * 1000);
  const [currentWord, setCurrentWord] = useState<WordItem | null>(null);
  const [nextWord, setNextWord] = useState<WordItem | null>(null);
  const [displayState, setDisplayState] = useState<TypingDisplayState | null>(null);
  const [correctKeys, setCorrectKeys] = useState(0);
  const [missKeys, setMissKeys] = useState(0);
  const [missFlash, setMissFlash] = useState(false);
  const [imeWarning, setImeWarning] = useState(false);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const queueRef = useRef<WordItem[]>([]);
  const queueIdxRef = useRef(0);
  const engineRef = useRef<WordEngine | null>(null);
  const currentWordRef = useRef<WordItem | null>(null);
  const startTimeRef = useRef(0);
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

  // Preview word is always guaranteed to be Question #1 when the game starts
  const previewWord = words[0] ?? null;
  const previewRomaji = useMemo(() => previewWord
    ? createWordEngine(previewWord).getDisplayState().remainingRomaji
    : "", [previewWord]);

  const notifyPlaying = useCallback(
    (playing: boolean) => {
      onPlayingChange?.(playing);
    },
    [onPlayingChange],
  );

  useEffect(() => {
    return () => {
      onPlayingChange?.(false);
    };
  }, [onPlayingChange]);

  useEffect(() => {
    soundEngine.preload();
    const onKeyUp = (e: KeyboardEvent) => soundEngine.release(e.code || e.key);
    const cancel = () => soundEngine.cancelPending();
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    soundEngine.setEnabled(next);
  };

  const loadWordAt = useCallback(
    (idx: number) => {
      if (queueRef.current.length === 0) return;

      // Always keep at least one upcoming word pre-queued so the "次" preview matches 100%
      if (idx + 1 >= queueRef.current.length && words.length > 0) {
        const nextBatch = shuffleWords(words);
        const lastQueued = queueRef.current[queueRef.current.length - 1];
        if (nextBatch.length > 1 && lastQueued && nextBatch[0].id === lastQueued.id) {
          [nextBatch[0], nextBatch[1]] = [nextBatch[1], nextBatch[0]];
        }
        queueRef.current = [...queueRef.current, ...nextBatch];
      }

      queueIdxRef.current = idx;
      const word = queueRef.current[idx];
      const next = queueRef.current[idx + 1] ?? null;

      currentWordRef.current = word;
      wordCorrectRef.current = 0;
      wordMissRef.current = 0;
      const eng = createWordEngine(word);
      engineRef.current = eng;

      setCurrentWord(word);
      setNextWord(next);
      setDisplayState(eng.getDisplayState());
    },
    [words],
  );

  const finishGame = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    phaseRef.current = "ready";
    notifyPlaying(false);

    if (currentWordRef.current && (wordCorrectRef.current > 0 || wordMissRef.current > 0)) {
      wordLogsRef.current.push({
        wordId: currentWordRef.current.id,
        completedAtMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
        correctKeys: wordCorrectRef.current,
        missKeys: wordMissRef.current,
        completed: false,
      });
    }

    soundEngine.playFinish();
    const durationMs = Math.max(
      durationSec * 1000,
      Math.round(performance.now() - startTimeRef.current),
    );
    const completedHints = [...completedHintsRef.current.entries()]
      .slice(0, 6)
      .map(([display, hint]) => ({ display, hint }));

    onComplete({
      durationMs,
      correctKeys: correctRef.current,
      missKeys: missRef.current,
      completedWords: completedWordsRef.current,
      maxCombo: maxComboRef.current,
      missKeyCounts: { ...missKeyCountsRef.current },
      wordLogs: [...wordLogsRef.current],
      completedHints,
    });
  }, [durationSec, notifyPlaying, onComplete]);

  const startGame = useCallback(async () => {
    if (words.length === 0 || phaseRef.current !== "ready") return;
    void soundEngine.prepare();
    setPhase("starting");
    try {
      if (onStartSession) {
        await onStartSession();
      }
    } catch {
      setPhase("ready");
      return;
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
    // Keep the previewed word as Question #1 so fingers prepared on the ready screen match immediately
    const rest = previewWord ? words.filter((w) => w.id !== previewWord.id) : words;
    queueRef.current = previewWord ? [previewWord, ...shuffleWords(rest)] : shuffleWords(words);
    startTimeRef.current = performance.now();

    setCorrectKeys(0);
    setMissKeys(0);
    setTimeLeftMs(durationSec * 1000);
    setImeWarning(false);
    setMissFlash(false);

    loadWordAt(0);
    setPhase("playing");
    notifyPlaying(true);
  }, [durationSec, loadWordAt, notifyPlaying, onStartSession, previewWord, words]);

  const abortGame = useCallback(() => {
    finishedRef.current = true;
    soundEngine.cancelPending();
    setPhase("ready");
    setTimeLeftMs(durationSec * 1000);
    notifyPlaying(false);
  }, [durationSec, notifyPlaying]);

  // A pending or rejected session never enters play. Timer renders must stay silent.
  useEffect(() => {
    if (phase === "playing") soundEngine.playStart();
  }, [phase]);

  useEffect(() => {
    if (phase !== "playing") return;
    const totalMs = durationSec * 1000;
    const interval = window.setInterval(() => {
      const elapsed = performance.now() - startTimeRef.current;
      const remaining = Math.max(0, totalMs - elapsed);
      setTimeLeftMs(remaining);
      if (remaining <= 0) {
        window.clearInterval(interval);
        finishGame();
      }
    }, 50);

    return () => window.clearInterval(interval);
  }, [durationSec, finishGame, phase]);

  const warnIme = useCallback(() => {
    setImeWarning(true);
    if (imeTimerRef.current) window.clearTimeout(imeTimerRef.current);
    imeTimerRef.current = window.setTimeout(() => {
      imeTimerRef.current = null;
      setImeWarning(false);
    }, 3000);
  }, []);

  useEffect(() => () => {
    if (imeTimerRef.current) window.clearTimeout(imeTimerRef.current);
    if (missTimerRef.current) window.clearTimeout(missTimerRef.current);
  }, []);

  const typeKey = useCallback((key: string, code = key) => {
    if (phaseRef.current !== "playing" || finishedRef.current) return;
    if (performance.now() - startTimeRef.current >= durationSec * 1000) {
      finishGame();
      return;
    }
    const eng = engineRef.current;
    if (!eng) return;

    const res = eng.inputKey(key);
    const sound = !res.accepted ? "miss" : res.wordCompleted ? "clear" : "hit";
    soundEngine.press(code, key, sound);
    if (res.accepted) {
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
      setDisplayState(eng.getDisplayState());

      if (res.wordCompleted) {
        completedWordsRef.current += 1;
        if (currentWordRef.current) {
          if (currentWordRef.current.hint) {
            completedHintsRef.current.set(
              currentWordRef.current.display,
              currentWordRef.current.hint,
            );
          }
          wordLogsRef.current.push({
            wordId: currentWordRef.current.id,
            completedAtMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
            correctKeys: wordCorrectRef.current,
            missKeys: wordMissRef.current,
            completed: true,
          });
        }
        loadWordAt(queueIdxRef.current + 1);
      }
    } else {
      missRef.current += 1;
      wordMissRef.current += 1;
      comboRef.current = 0;
      const missed = res.expectedKey || key.toLowerCase();
      missKeyCountsRef.current[missed] = (missKeyCountsRef.current[missed] ?? 0) + 1;

      setMissKeys(missRef.current);
      setMissFlash(true);
      if (missTimerRef.current) window.clearTimeout(missTimerRef.current);
      missTimerRef.current = window.setTimeout(() => setMissFlash(false), 180);
    }
  }, [durationSec, finishGame, loadWordAt]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (
        (e.key === " " || e.key === "Enter") &&
        target?.closest("a, button, [role='button'], [role='switch']")
      ) return;

      if (phaseRef.current === "ready") {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          void startGame();
        }
        return;
      }

      if (phaseRef.current !== "playing") return;

      if (e.key === "Escape") {
        e.preventDefault();
        abortGame();
        return;
      }

      if (e.isComposing || e.key === "Process") {
        warnIme();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;

      e.preventDefault();
      typeKey(e.key, e.code || e.key);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [abortGame, startGame, typeKey, warnIme]);

  const elapsedSec = Math.max(0.5, (durationSec * 1000 - timeLeftMs) / 1000);
  const liveKps = phase === "playing" ? (correctKeys / elapsedSec).toFixed(1) : "0.0";
  const totalAttempts = correctKeys + missKeys;
  const liveAcc =
    totalAttempts > 0 ? ((correctKeys / totalAttempts) * 100).toFixed(1) : "100.0";
  const progressPct = Math.max(0, Math.min(100, (timeLeftMs / (durationSec * 1000)) * 100));

  if (Board) {
    const playing = phase === "playing";
    return (
      <Board
        phase={phase}
        word={playing ? currentWord : previewWord}
        nextWord={playing ? nextWord : null}
        reading={playing ? displayState?.reading ?? "" : previewWord?.reading ?? ""}
        typed={playing ? displayState?.typedRomaji ?? "" : ""}
        remaining={playing ? displayState?.remainingRomaji ?? "" : previewRomaji}
        timeLeftMs={timeLeftMs}
        durationSec={durationSec}
        accuracy={liveAcc}
        kps={liveKps}
        completed={playing ? completedWordsRef.current : 0}
        missFlash={playing && missFlash}
        imeWarning={playing && imeWarning}
        soundOn={soundOn}
        onToggleSound={toggleSound}
        onStart={startGame}
        onAbort={abortGame}
        onType={typeKey}
        onIme={warnIme}
      />
    );
  }

  if (phase === "ready" || phase === "starting") {
    return (
      <div className="py-10 text-center sm:py-12">
        {previewWord ? (
          <div>
            <div className="text-3xl font-bold text-[#202622] sm:text-4xl">
              {previewWord.display}
            </div>
            <div className="mt-2 text-sm text-[#58605A]">{previewWord.reading}</div>
            <div className="mt-4 font-mono text-xl tracking-wider text-[#58605A] sm:text-2xl">
              {previewRomaji}
            </div>
          </div>
        ) : (
          <div className="py-8 text-sm text-[#7E857F]">お題を読み込み中…</div>
        )}

        <div className="mt-9 flex flex-col items-center gap-4">
          <button
            type="button"
            disabled={phase === "starting" || words.length === 0}
            onClick={() => void startGame()}
            className="btn-keycap px-7 py-3 text-sm font-bold"
          >
            <kbd className="keycap-badge-on-pine">Space</kbd>
            <span>{phase === "starting" ? "準備中…" : "で開始"}</span>
          </button>

          <div className="flex items-center gap-4 text-xs text-[#7E857F]">
            <span>制限時間 {durationSec}秒 · 全{words.length}問</span>
            <span>·</span>
            <button
              {...soundButtonProps(phase, soundOn, toggleSound)}
              className="underline-offset-2 hover:text-[#202622] hover:underline cursor-pointer"
            >
              打鍵音 {soundOn ? "ON" : "OFF"}
            </button>
          </div>
          <p className="text-[11px] text-[#7E857F]">
            半角英数（直接入力）で打ってください
          </p>
          <p className="text-[11px] font-medium text-[#58605A] sm:hidden">
            ※ タイピング練習はPC（物理キーボード）からお試しください
          </p>
        </div>
      </div>
    );
  }

  const nextChar = displayState?.remainingRomaji[0] ?? "";
  const restChars = displayState?.remainingRomaji.slice(1) ?? "";

  return (
    <div className="mx-auto max-w-3xl py-6 sm:py-10">
      <div className="mb-3 flex items-center justify-between text-xs text-[#7E857F]">
        <span className="font-mono">{durationSec}s</span>
        <div className="flex items-center gap-4">
          <button
            {...soundButtonProps(phase, soundOn, toggleSound)}
            className="hover:text-[#202622] cursor-pointer"
          >
            音 {soundOn ? "ON" : "OFF"}
          </button>
          <button
            type="button"
            onClick={abortGame}
            className="inline-flex items-center gap-1.5 hover:text-[#202622] cursor-pointer"
          >
            <kbd className="keycap-badge">Esc</kbd>
            <span>終了</span>
          </button>
        </div>
      </div>

      <div className="h-[3px] w-full bg-[#D6D3C7]">
        <div
          className={`h-full transition-all duration-75 ${
            timeLeftMs <= 10000 ? "bg-[#B83B2A]" : "bg-[#176448]"
          }`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <div className="mt-7 flex items-baseline justify-center gap-7 font-mono text-sm text-[#58605A] sm:gap-10 sm:text-base">
        <span>
          <strong className="text-lg font-bold text-[#202622]">
            {(timeLeftMs / 1000).toFixed(1)}
          </strong>{" "}
          秒
        </span>
        <span>
          <strong className="text-lg font-bold text-[#202622]">{liveKps}</strong> 打/秒
        </span>
        <span>
          <strong className="text-lg font-bold text-[#202622]">{liveAcc}</strong> %
        </span>
      </div>

      {imeWarning && (
        <div className="mt-5 border border-[#B83B2A]/40 bg-[#FBECE9] px-4 py-2 text-center text-xs font-bold text-[#B83B2A]">
          日本語入力（IME）がオンになっています。半角英数に切り替えてください。
        </div>
      )}

      <div className={`py-14 text-center sm:py-16 ${missFlash ? "animate-shake" : ""}`}>
        <div className="text-3xl font-bold text-[#202622] sm:text-5xl">
          {currentWord?.display}
        </div>
        <div className="mt-3 text-base text-[#58605A]">{displayState?.reading}</div>

        <div className="mt-8 overflow-x-auto pb-1 font-mono text-2xl font-medium tracking-wider sm:text-3xl">
          <span className="text-[#176448]">{displayState?.typedRomaji}</span>
          {nextChar && (
            <span
              className={`border-b-2 pb-0.5 font-bold ${
                missFlash
                  ? "border-[#B83B2A] bg-[#FBECE9] text-[#B83B2A]"
                  : "animate-caret border-[#176448] text-[#202622]"
              }`}
            >
              {nextChar === " " ? "␣" : nextChar}
            </span>
          )}
          <span className="text-[#6E756F]">{restChars.replace(/ /g, "␣")}</span>
        </div>
      </div>

      {nextWord && (
        <div className="border-t border-[#D6D3C7] pt-4 text-center text-sm text-[#7E857F]">
          次　<span className="text-[#58605A]">{nextWord.display}</span>
        </div>
      )}
    </div>
  );
}
