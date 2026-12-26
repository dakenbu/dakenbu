import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useCheerSettings } from "../training/CheerSettings";
import { createCheerPlayer, voices } from "../training/cheer-voices";
import { createCheerPicker, playbackKind, type Cheer } from "../training/cheers";
import { createEnduranceCheers } from "./endurance-cheers";
import { readEnduranceCheers, saveEnduranceCheers } from "./endurance-storage";

type Schedule = ReturnType<typeof createEnduranceCheers>;

function visible() {
  return !document.hidden && !document.querySelector("dialog[open]");
}

export function useEnduranceCheers() {
  const [options, setOptions] = useState(() => readEnduranceCheers(voices));
  const [storageError, setStorageError] = useState(false);
  const [player] = useState(createCheerPlayer);
  const [pick] = useState(() => createCheerPicker());
  const [cue, setCue] = useState<{ text: string; until: number; praise: boolean }>();
  const [result, setResult] = useState<{ line: Cheer; silent: boolean }>();
  const voice = voices.find(v => v.id === options.voiceId);

  useEffect(() => {
    function hide() {
      if (document.hidden) {
        player.stop();
        setCue(undefined);
      }
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      player.stop();
    };
  }, [player]);

  function change(next: typeof options) {
    setCue(undefined);
    setOptions(next);
    setStorageError(!saveEnduranceCheers(next));
  }

  const { controls, stopVoice } = useCheerSettings({
    cheer: options.cheer, cheerStyle: options.cheerStyle, voice, player,
    onCheer: setting => change({ ...options, ...("cheerVoice" in setting ? { voiceId: setting.cheerVoice } : setting) }),
  }, {
    gapSec: options.cheerGapSec,
    onGapChange: cheerGapSec => change({ ...options, cheerGapSec }),
    time: { enabled: options.time, onChange: time => change({ ...options, time }) },
  });

  function reset(clearSettings = false) {
    stopVoice();
    setCue(undefined);
    setResult(undefined);
    if (clearSettings) {
      setOptions(readEnduranceCheers(voices));
      setStorageError(false);
    }
  }

  // Each attempt gets a new clock and streaks, but draws from the same page's history.
  const createSchedule = useCallback((seconds: number) => {
    return createEnduranceCheers(seconds, Math.random, pick);
  }, [pick]);

  function show(line: Cheer | undefined, left: number, timed = false) {
    if (!line) return;
    // A scheduled encouragement isn't praise for the previous key.
    const kind = timed ? "time" : playbackKind(line);
    setCue({ text: line.text, until: left - 3, praise: kind === "praise" });
    // A late announcement can outlast its text. Don't cut it off or queue stale praise.
    if (!timed && options.time && player.playingTimedCue) return;
    player.play(voice?.clips.get(line.id), { kind });
  }

  function tick(schedule: Schedule, seconds: number, elapsedMs?: number) {
    show(schedule.tick(seconds, options, visible(), elapsedMs), seconds, true);
  }

  function strike(schedule: Schedule, hit: boolean, elapsed: number, left: number) {
    player.onStrike(hit);
    if (!hit && cue?.praise) setCue(undefined);
    // Check visibility before drawing, so a hidden heckle never earns a comeback.
    show(schedule.strike(hit, elapsed, options, options.cheer && visible()), left);
  }

  function finish(line?: Cheer, silent = false) {
    setCue(undefined);
    setResult(line && { line, silent: silent || document.hidden });
    if (!line || silent || !visible()) stopVoice();
  }

  // The timer may expire with settings open. Play only once the result
  // has replaced the dialog. Coming back to the tab must not replay it.
  useLayoutEffect(() => {
    if (result && !result.silent && visible()) player.play(voice?.clips.get(result.line.id), { kind: "result" });
  }, [result, player, voice]);

  return {
    options, cue, createSchedule, tick, strike, reset, finish, resultText: result?.line.text,
    settings: { children: <div className="training-settings">{controls}</div>, storageError, stopVoice },
  };
}
