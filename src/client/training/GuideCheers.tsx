import { useLayoutEffect, useRef, useState } from "react";
import { readEnduranceCheers, saveEnduranceCheers, tryReadEnduranceCheers } from "../practice/endurance-local";
import { useCheerSettings } from "./CheerSettings";
import { createCheerPlayer, voices } from "./cheer-voices";
import { createProgressWriter, readProgress } from "./progress";

type Practice = "基礎練習" | "耐久練習";
type EnduranceSettings = ReturnType<typeof readEnduranceCheers>;

function forGuide({ voiceId, ...settings }: EnduranceSettings) {
  return { ...settings, cheerVoice: voiceId };
}

function read(practice: Practice) {
  if (practice === "基礎練習") {
    const { cheer, cheerStyle, cheerVoice } = readProgress();
    return { cheer, cheerStyle, cheerVoice, time: false, cheerGapSec: undefined };
  }
  return forGuide(readEnduranceCheers(voices));
}

// Load voices and training progress only when the cheer settings are opened.
export function GuideCheers({ practice, onSaveError }: {
  practice: Practice; onSaveError: (failed: boolean) => void;
}) {
  const [settings, setSettings] = useState(() => read(practice));
  const [player] = useState(createCheerPlayer);
  const [writer] = useState(createProgressWriter);
  const revision = useRef(0);
  const pending = useRef<Partial<EnduranceSettings>>({});
  function updateEndurance(patch: Partial<EnduranceSettings>) {
    if (settings.cheerGapSec === undefined) return;
    // Retry unsaved choices without overwriting unrelated changes from another tab.
    const changes = { ...pending.current, ...patch };
    const latest = tryReadEnduranceCheers(voices);
    const { cheerVoice, ...current } = settings;
    const next = { ...(latest ?? { ...current, voiceId: cheerVoice }), ...changes };
    const saved = !!latest && saveEnduranceCheers(next);
    pending.current = saved ? {} : changes;
    setSettings(forGuide(next));
    onSaveError(!saved);
  }
  const { controls } = useCheerSettings({
    cheer: settings.cheer, cheerStyle: settings.cheerStyle, player,
    voice: voices.find(voice => voice.id === settings.cheerVoice),
    onCheer(change) {
      if (practice === "基礎練習") {
        setSettings(previous => ({ ...previous, ...change }));
        // The training writer merges just this preference with the latest solo progress.
        const current = ++revision.current;
        void writer.update(undefined, change).then(saved => {
          if (current === revision.current) onSaveError(!saved);
        });
      } else {
        updateEndurance("cheerVoice" in change ? { voiceId: change.cheerVoice } : change);
      }
    },
  }, settings.cheerGapSec === undefined ? undefined : {
    gapSec: settings.cheerGapSec,
    onGapChange: cheerGapSec => updateEndurance({ cheerGapSec }),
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
