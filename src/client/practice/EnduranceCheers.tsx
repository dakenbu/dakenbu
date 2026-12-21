import { useEffect, useState } from "react";
import { useCheerSettings } from "../training/CheerSettings";
import { createCheerPlayer, voices } from "../training/cheer-voices";
import type { Cheer } from "../training/cheers";
import { readEnduranceCheers, saveEnduranceCheers } from "./endurance-storage";

export function useEnduranceCheers() {
  const [options, setOptions] = useState(() => readEnduranceCheers(voices));
  const [storageError, setStorageError] = useState(false);
  const [player] = useState(createCheerPlayer);
  const [cue, setCue] = useState<{ text: string; until: number }>();
  const [resultText, setResultText] = useState<string>();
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
    cheer: options.cheer, voice, player,
    onCheer: setting => change({ ...options, ...("cheerVoice" in setting ? { voiceId: setting.cheerVoice } : setting) }),
  }, { enabled: options.time, onChange: time => change({ ...options, time }) });

  function reset(clearSettings = false) {
    stopVoice();
    setCue(undefined);
    setResultText(undefined);
    if (clearSettings) {
      setOptions(readEnduranceCheers(voices));
      setStorageError(false);
    }
  }

  function show(line: Cheer | undefined, left: number) {
    if (!line || document.hidden || document.querySelector("dialog[open]")) return;
    setCue({ text: line.text, until: left - 3 });
    player.play(voice?.clips.get(line.id), {
      kind: line.kind === "time" ? "time" : "praise",
    });
  }

  // The result replaces the settings dialog. Keep its text until retry, even across tab changes.
  function finish(line?: Cheer) {
    reset();
    if (!line) return;
    setResultText(line.text);
    if (!document.hidden) player.play(voice?.clips.get(line.id), { kind: "result" });
  }

  return {
    options, cue, show, reset, player, finish, resultText,
    settings: { children: <div className="training-settings">{controls}</div>, storageError, stopVoice },
  };
}
