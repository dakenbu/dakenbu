import { useLayoutEffect, useRef, useState } from "react";
import { readEnduranceCheers, saveEnduranceCheers } from "../practice/endurance-local";
import { useCheerSettings } from "./CheerSettings";
import { createCheerPlayer, voices } from "./cheer-voices";
import { createProgressWriter, readProgress } from "./progress";

type Practice = "基礎練習" | "耐久練習";

function read(practice: Practice) {
  if (practice === "基礎練習") {
    const { cheer, cheerStyle, cheerVoice } = readProgress();
    return { cheer, cheerStyle, cheerVoice, time: false };
  }
  const { cheer, cheerStyle, voiceId, time } = readEnduranceCheers(voices);
  return { cheer, cheerStyle, cheerVoice: voiceId, time };
}

// Load voices and training progress only when the cheer settings are opened.
export function GuideCheers({ practice, onSaveError }: {
  practice: Practice; onSaveError: (failed: boolean) => void;
}) {
  const [settings, setSettings] = useState(() => read(practice));
  const [player] = useState(createCheerPlayer);
  const [writer] = useState(createProgressWriter);
  const revision = useRef(0);
  const { controls } = useCheerSettings({
    cheer: settings.cheer, cheerStyle: settings.cheerStyle, player,
    voice: voices.find(voice => voice.id === settings.cheerVoice),
    onCheer(change) {
      setSettings(previous => ({ ...previous, ...change }));
      if (practice === "基礎練習") {
        // The training writer merges just this preference with the latest solo progress.
        const current = ++revision.current;
        void writer.update(undefined, change).then(saved => {
          if (current === revision.current) onSaveError(!saved);
        });
      } else {
        const patch = "cheerVoice" in change ? { voiceId: change.cheerVoice } : change;
        onSaveError(!saveEnduranceCheers({ ...readEnduranceCheers(voices), ...patch }));
      }
    },
  });
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) player.stop(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      revision.current++;
      document.removeEventListener("visibilitychange", hide);
      player.reset();
    };
  }, [player]);
  return (
    <div className="mt-2">
      {controls}
      {settings.cheer && settings.time && voices.length > 0 &&
        <p className="settings-note">この声は残り時間のお知らせにも使われます。</p>}
    </div>
  );
}
