import { useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from "react";
import { attachKanaInput, hasOpenDialog, observeDialogs, trackKanaComposition } from "../../lib/kana-input";
import { soundEngine } from "../../lib/sound";
import { createCheers, lines } from "../cheers";
import type { KanaRun } from "./run";

// Reviewed, input-method independent lines. No speech, voice requests or
// instructions about the keyboard, even on an unguided exam.
const catalog = lines.filter(l => /^(good|great|amazing|close|easy|recovery|last|perfect|improved|done)-[01]$/.test(l.id));

export interface BoardActions {
  begin(): void;
  cancel(): void;
  exit(): void;
  valid(): boolean;
  finish(message?: string): boolean;
  previous?: number;
}

type Paused = "away" | "inactive" | null;
export function useBoard(run: KanaRun, actions: BoardActions) {
  const ref = useRef<HTMLDivElement>(null);
  const resume = useRef<() => void>(() => {});
  const interrupt = useRef<() => void>(() => {});
  const [paused, setPaused] = useState<Paused>(null);
  const [ime, setIme] = useState(false);
  const [cue, setCue] = useState<{ text: string; number: number }>();
  const [cheers] = useState(() => createCheers(Math.random, catalog));
  const [, redraw] = useReducer(value => value + 1, 0);
  const current = useEffectEvent(() => actions);

  useLayoutEffect(() => {
    const board = ref.current!;
    const events = new AbortController();
    const { signal } = events;
    const composing = trackKanaComposition(board, signal);
    let connection: ReturnType<typeof attachKanaInput> | undefined;
    let requireResume = false;
    let connecting = false;

    function detach() {
      connection?.detach();
      connection = undefined;
    }
    function dispose() {
      if (signal.aborted) return;
      events.abort();
      stopDialogs();
      detach();
      soundEngine.cancelPending();
      soundEngine.stopPreview();
    }
    // A click or focus event can arrive before React unmounts this board.
    // An interrupted round must never be resumed in that interval.
    function exit() {
      if (signal.aborted || run.complete) return;
      dispose();
      current().exit();
    }
    function pause(inactive = false) {
      if (signal.aborted || run.complete) return;
      detach();
      requireResume ||= inactive;
      run.pause();
      setPaused(requireResume ? "inactive" : "away");
      setIme(false);
      if (document.activeElement === board) board.blur();
      soundEngine.cancelPending();
    }
    function connect(explicit = false) {
      if (connecting || connection || signal.aborted || run.complete ||
          document.hidden || !document.hasFocus() || hasOpenDialog(document) ||
          (requireResume && !explicit) || !current().valid()) return;
      connecting = true;
      requireResume = false;
      if (run.started) current().cancel();
      connection = attachKanaInput(board, {
        start: { mode: "untimed", startMs: performance.now() },
        composing,
        onIme() { setIme(true); },
        onImeEnd() { setIme(false); },
        onEscape: exit,
        onStroke(stroke, { nowMs }) {
          const listener = current();
          if (signal.aborted || !listener.valid()) { detach(); return; }
          const index = run.index;
          const kind = run.stroke(stroke, nowMs);
          if (kind === "ignored") return;
          listener.cancel();
          if (run.complete) detach();
          setIme(false);
          const hit = kind === "hit";
          const cleared = run.complete || run.index !== index;
          // A uniform sample never identifies a position on an unguided test.
          if (run.complete && !listener.finish(run.settings.cheer ? cheers.finish(run.misses, listener.previous)?.text : undefined)) return;
          soundEngine.press(stroke.code, "a", !hit ? "miss" : cleared ? "clear" : "hit");
          if (run.complete) {
            soundEngine.playFinish();
            return;
          }
          if (run.settings.cheer) {
            const line = cheers.strike(hit, run.plan.hits - run.correct, nowMs);
            if (line) setCue({ text: line.text, number: run.correct + run.misses });
            else if (!hit) setCue(undefined);
          }
          redraw();
        },
      });
      connecting = false;
      if (document.activeElement !== board) { pause(true); return; }
      setPaused(null);
      if (!run.started) {
        run.started = true;
        current().begin();
      }
    }

    resume.current = () => connect(true);
    interrupt.current = exit;
    board.addEventListener("focus", () => connect(), { signal });
    board.addEventListener("click", () => connect(), { signal });
    board.addEventListener("blur", () => pause(), { signal });
    board.addEventListener("keyup", e => { if (connection) soundEngine.release(e.code); }, { signal });
    window.addEventListener("blur", () => pause(true), { signal });
    window.addEventListener("pagehide", () => pause(true), { signal });
    document.addEventListener("visibilitychange", () => { if (document.hidden) pause(true); }, { signal });
    const stopDialogs = observeDialogs(document, () => {
      if (hasOpenDialog(document)) {
        if (connection) pause();
      } else if (!connection && document.activeElement === board) connect();
    });
    connect();
    if (!connection) pause(true);
    return dispose;
  }, [run, cheers]);

  return { ref, paused, ime, cue, resume: () => resume.current(), exit: () => interrupt.current(), settingsChanged(cheerChanged: boolean) {
    if (cheerChanged) {
      setCue(undefined);
      cheers.resetRun();
    }
    redraw();
  } };
}
