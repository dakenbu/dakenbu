import { Flame, RotateCcw, Volume2, VolumeX, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import { JapaneseTypingEngine, type TypingDisplayState } from "../../shared/typing-engine";
import type { WordItem, WordPlayLog } from "../../shared/types";
import { soundEngine } from "../lib/sound";

export interface TypingRunSummary {
  durationMs: number;
  correctKeys: number;
  missKeys: number;
  completedWords: number;
  missKeyCounts: Record<string, number>;
  wordLogs: WordPlayLog[];
}

interface TypingGameProps {
  packTitle: string;
  words: WordItem[];
  onStartSession?: () => Promise<void>;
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
  packTitle,
  words,
  onStartSession,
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
  const [completedWords, setCompletedWords] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [missFlash, setMissFlash] = useState(false);
  const [wordPopKey, setWordPopKey] = useState(0);
  const [imeWarning, setImeWarning] = useState(false);

  // Refs for zero-latency keydown processing
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const queueRef = useRef<WordItem[]>([]);
  const queueIdxRef = useRef(0);
  const engineRef = useRef<JapaneseTypingEngine | null>(null);
  const currentWordRef = useRef<WordItem | null>(null);
  const startTimeRef = useRef(0);
  const correctRef = useRef(0);
  const missRef = useRef(0);
  const completedWordsRef = useRef(0);
  const comboRef = useRef(0);
  const wordCorrectRef = useRef(0);
  const wordMissRef = useRef(0);
  const missKeyCountsRef = useRef<Record<string, number>>({});
  const wordLogsRef = useRef<WordPlayLog[]>([]);
  const finishedRef = useRef(false);
  const missTimerRef = useRef<number | null>(null);
  const imeTimerRef = useRef<number | null>(null);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    soundEngine.setEnabled(next);
  };

  const loadWordAt = useCallback(
    (idx: number) => {
      if (queueRef.current.length === 0) return;
      let targetIdx = idx;
      if (targetIdx >= queueRef.current.length) {
        queueRef.current = shuffleWords(words);
        targetIdx = 0;
      }
      queueIdxRef.current = targetIdx;
      const word = queueRef.current[targetIdx];
      const next =
        queueRef.current[targetIdx + 1] ??
        queueRef.current[0] ??
        null;

      currentWordRef.current = word;
      wordCorrectRef.current = 0;
      wordMissRef.current = 0;
      const eng = new JapaneseTypingEngine(word.reading);
      engineRef.current = eng;

      setCurrentWord(word);
      setNextWord(next);
      setDisplayState(eng.getDisplayState());
      setWordPopKey((k) => k + 1);
    },
    [words],
  );

  const finishGame = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    phaseRef.current = "ready";

    // Flush partial word progress if user typed at least 1 key on current word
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
    onComplete({
      durationMs,
      correctKeys: correctRef.current,
      missKeys: missRef.current,
      completedWords: completedWordsRef.current,
      missKeyCounts: { ...missKeyCountsRef.current },
      wordLogs: [...wordLogsRef.current],
    });
  }, [durationSec, onComplete]);

  const startGame = useCallback(async () => {
    if (words.length === 0 || phaseRef.current !== "ready") return;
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
    missKeyCountsRef.current = {};
    wordLogsRef.current = [];
    queueRef.current = shuffleWords(words);
    startTimeRef.current = performance.now();

    setCorrectKeys(0);
    setMissKeys(0);
    setCompletedWords(0);
    setCombo(0);
    setMaxCombo(0);
    setTimeLeftMs(durationSec * 1000);
    setImeWarning(false);

    loadWordAt(0);
    setPhase("playing");
  }, [durationSec, loadWordAt, onStartSession, words]);

  const abortGame = useCallback(() => {
    finishedRef.current = true;
    setPhase("ready");
    setTimeLeftMs(durationSec * 1000);
  }, [durationSec]);

  // Smooth timer loop while playing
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

  // Global zero-latency keyboard handler
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not intercept if focus is inside an input/textarea
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (phaseRef.current === "ready") {
        if (e.key === " " || e.key === "Enter") {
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

      // Detect active Japanese IME (Zen-kaku mode) and warn user politely
      if (e.isComposing || e.key === "Process") {
        setImeWarning(true);
        if (imeTimerRef.current) window.clearTimeout(imeTimerRef.current);
        imeTimerRef.current = window.setTimeout(() => setImeWarning(false), 3000);
        return;
      }

      // Ignore modifier shortcuts & non-printable control keys
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;

      e.preventDefault();
      const eng = engineRef.current;
      if (!eng) return;

      const res = eng.inputKey(e.key);
      if (res.accepted) {
        correctRef.current += 1;
        wordCorrectRef.current += 1;
        comboRef.current += 1;
        setCorrectKeys(correctRef.current);
        setCombo(comboRef.current);
        setMaxCombo((prev) => Math.max(prev, comboRef.current));
        setDisplayState(eng.getDisplayState());

        if (res.wordCompleted) {
          completedWordsRef.current += 1;
          setCompletedWords(completedWordsRef.current);
          if (currentWordRef.current) {
            wordLogsRef.current.push({
              wordId: currentWordRef.current.id,
              completedAtMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
              correctKeys: wordCorrectRef.current,
              missKeys: wordMissRef.current,
              completed: true,
            });
          }
          soundEngine.playWordClear();
          loadWordAt(queueIdxRef.current + 1);
        } else {
          soundEngine.playKeyHit(comboRef.current);
        }
      } else {
        missRef.current += 1;
        wordMissRef.current += 1;
        comboRef.current = 0;
        const missed = res.expectedKey || e.key.toLowerCase();
        missKeyCountsRef.current[missed] = (missKeyCountsRef.current[missed] ?? 0) + 1;

        setMissKeys(missRef.current);
        setCombo(0);
        setMissFlash(true);
        if (missTimerRef.current) window.clearTimeout(missTimerRef.current);
        missTimerRef.current = window.setTimeout(() => setMissFlash(false), 200);
        soundEngine.playKeyMiss();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [abortGame, loadWordAt, startGame]);

  const elapsedSec = Math.max(0.5, (durationSec * 1000 - timeLeftMs) / 1000);
  const liveKps = phase === "playing" ? (correctKeys / elapsedSec).toFixed(1) : "0.0";
  const totalAttempts = correctKeys + missKeys;
  const liveAcc = totalAttempts > 0 ? Math.round((correctKeys / totalAttempts) * 100) : 100;
  const progressPct = Math.max(0, Math.min(100, (timeLeftMs / (durationSec * 1000)) * 100));

  if (phase === "ready" || phase === "starting") {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center shadow-2xl shadow-black/40">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-1 text-xs font-semibold text-indigo-300">
          <Zap className="h-3.5 w-3.5" />
          <span>{durationSec}秒 タイムアタック</span>
        </div>

        <h2 className="text-2xl font-extrabold text-white sm:text-3xl">{packTitle}</h2>
        <p className="mt-2 text-sm text-slate-400">
          収録ワード {words.length} 問・柔軟ローマ字判定（`shi`/`si`, `tsu`/`tu`, `n`/`nn` 対応）
        </p>

        <div className="mt-8 flex flex-col items-center gap-4">
          <button
            type="button"
            disabled={phase === "starting" || words.length === 0}
            onClick={() => void startGame()}
            className="group inline-flex items-center gap-3 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-8 py-4 text-lg font-bold text-slate-950 shadow-lg shadow-indigo-500/25 transition hover:brightness-110 disabled:opacity-50 cursor-pointer"
          >
            <span>{phase === "starting" ? "セッション準備中..." : "スタート"}</span>
            <kbd className="rounded-md bg-slate-950/20 px-2 py-0.5 font-mono text-xs font-semibold text-slate-950">
              Space / Enter
            </kbd>
          </button>

          <button
            type="button"
            onClick={toggleSound}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:border-slate-700 hover:text-slate-200 cursor-pointer"
          >
            {soundOn ? <Volume2 className="h-3.5 w-3.5 text-cyan-400" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>打鍵音: {soundOn ? "ON" : "OFF"}</span>
          </button>
        </div>

        <p className="mt-6 text-xs text-slate-500">
          ※ プレイ前にキーボードを <strong className="text-slate-300">半角英数（直接入力）</strong> にしておくとスムーズです
        </p>
      </div>
    );
  }

  const nextChar = displayState?.remainingRomaji[0] ?? "";
  const restChars = displayState?.remainingRomaji.slice(1) ?? "";

  return (
    <div className="mx-auto max-w-3xl">
      {/* Top Progress Bar */}
      <div className="mb-4 overflow-hidden rounded-full bg-slate-800/90 h-2">
        <div
          className={`h-full transition-all duration-75 ${
            timeLeftMs <= 10000
              ? "bg-gradient-to-r from-rose-500 to-amber-400"
              : "bg-gradient-to-r from-indigo-500 to-cyan-400"
          }`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Live HUD */}
      <div className="mb-4 grid grid-cols-4 gap-2 sm:gap-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-center">
          <div className="text-[11px] font-medium text-slate-400">残り時間</div>
          <div
            className={`font-mono text-2xl font-extrabold ${
              timeLeftMs <= 10000 ? "text-rose-400" : "text-white"
            }`}
          >
            {(timeLeftMs / 1000).toFixed(1)}s
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-center">
          <div className="text-[11px] font-medium text-slate-400">速度</div>
          <div className="font-mono text-2xl font-extrabold text-cyan-300">
            {liveKps}
            <span className="ml-0.5 text-xs font-normal text-slate-400">打/秒</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-center">
          <div className="text-[11px] font-medium text-slate-400">正確率</div>
          <div className="font-mono text-2xl font-extrabold text-emerald-300">{liveAcc}%</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-center">
          <div className="flex items-center justify-center gap-1 text-[11px] font-medium text-slate-400">
            <Flame className={`h-3.5 w-3.5 ${combo >= 20 ? "text-amber-400" : "text-slate-500"}`} />
            <span>コンボ</span>
          </div>
          <div className={`font-mono text-2xl font-extrabold ${combo >= 20 ? "text-amber-300" : "text-slate-200"}`}>
            {combo}
          </div>
        </div>
      </div>

      {/* IME Warning Banner */}
      {imeWarning && (
        <div className="mb-3 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-sm font-semibold text-amber-200">
          ⚠️ 日本語入力（IME）がONになっています！半角英数（直接入力）に切り替えてください
        </div>
      )}

      {/* Main Typing Stage */}
      <div
        className={`relative rounded-2xl border bg-slate-900/85 px-6 py-10 text-center shadow-2xl transition-colors sm:px-10 sm:py-12 ${
          missFlash
            ? "animate-shake border-rose-500/70 bg-rose-950/20"
            : "border-slate-800"
        }`}
      >
        <div className="mb-4 flex items-center justify-between text-xs text-slate-500">
          <span>
            {packTitle} · 完走 <strong className="text-slate-300">{completedWords}</strong> 問 (最大コンボ {maxCombo})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleSound}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              title="打鍵音切替"
            >
              {soundOn ? <Volume2 className="h-4 w-4 text-cyan-400" /> : <VolumeX className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={abortGame}
              className="inline-flex items-center gap-1 rounded-md border border-slate-800 px-2 py-1 text-[11px] text-slate-400 hover:border-slate-700 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Esc やり直し</span>
            </button>
          </div>
        </div>

        {/* Display Text (Kanji / Sentence) */}
        <div key={wordPopKey} className="animate-pop">
          <div className="text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
            {currentWord?.display}
          </div>

          {/* Reading (Kana) */}
          <div className="mt-2 text-sm font-medium text-slate-400">
            {displayState?.reading}
          </div>

          {/* Optional Hint */}
          {currentWord?.hint && (
            <div className="mt-2 inline-block rounded-full border border-slate-800 bg-slate-950/70 px-3 py-0.5 text-xs text-indigo-300">
              💡 {currentWord.hint}
            </div>
          )}

          {/* Romaji Guide */}
          <div className="mt-7 overflow-x-auto pb-1 font-mono text-2xl font-bold tracking-wider sm:text-3xl">
            <span className="text-emerald-400">{displayState?.typedRomaji}</span>
            {nextChar && (
              <span
                className={`inline-block rounded px-0.5 ${
                  missFlash
                    ? "bg-rose-500/30 text-rose-300"
                    : "border-b-2 border-cyan-400 bg-cyan-400/15 text-white"
                }`}
              >
                {nextChar === " " ? "␣" : nextChar}
              </span>
            )}
            <span className="text-slate-500">{restChars.replace(/ /g, "␣")}</span>
          </div>
        </div>

        {/* Next Word Preview */}
        {nextWord && (
          <div className="mt-8 border-t border-slate-800/70 pt-4 text-xs text-slate-500">
            NEXT: <span className="font-medium text-slate-400">{nextWord.display}</span>
          </div>
        )}
      </div>
    </div>
  );
}
