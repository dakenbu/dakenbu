import { useState, type MouseEventHandler } from "react";
import type { Layout } from "../../shared/training-keyboard";
import { PracticeSettings, SettingSwitch } from "../components/PracticeSettings";
import { soundEngine } from "../lib/sound";
import { LayoutPicker } from "./KeyboardDiagram";
import { useCheerSettings, type CheerSettingsProps } from "./CheerSettings";

export interface TrainingSettingsProps extends CheerSettingsProps {
  guide: boolean;
  layout: Layout;
  storageError?: boolean;
  onGuide: (show: boolean) => void;
  onLayout: (layout: Layout) => void;
}

export function TrainingSettings({
  guide, guideLocked, cheer, cheerStyle, voice, player, layout, onGuide, onCheer, onLayout, onMouseDown, settingsOnly, storageError,
}: TrainingSettingsProps & { onMouseDown?: MouseEventHandler<HTMLButtonElement>; settingsOnly?: boolean; guideLocked?: boolean }) {
  const [sound, setSound] = useState(() => soundEngine.isEnabled());
  const { controls, stopVoice } = useCheerSettings({ cheer, cheerStyle, voice, player, onCheer });

  return (
    <PracticeSettings settingsOnly={settingsOnly} onMouseDown={onMouseDown} stopVoice={stopVoice} storageError={storageError}
      aria-pressed={sound} onClick={() => {
        soundEngine.setEnabled(!sound);
        setSound(!sound);
      }}>
      <div className="training-settings">
        {guideLocked ? <p className="settings-note">段位の力だめしでは、キーと指のガイドは使えません。</p>
          : <SettingSwitch label="キーと指のガイド" checked={guide} onClick={() => onGuide(!guide)} />}
        <LayoutPicker layout={layout} onLayout={onLayout} />
        {controls}
      </div>
    </PracticeSettings>
  );
}
