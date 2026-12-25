import type { MouseEventHandler } from "react";
import type { Layout } from "../../shared/training-keyboard";
import { PracticeSettings, SettingSwitch, toggleSound, useSoundSettings } from "../components/PracticeSettings";
import { LayoutPicker } from "./LayoutPicker";
import { useCheerSettings, type CheerSettingsProps } from "./CheerSettings";

export interface TrainingSettingsProps extends CheerSettingsProps {
  guide: boolean;
  layout: Layout;
  storageError?: boolean;
  onGuide: (show: boolean) => void;
  onLayout: (layout: Layout) => void;
}

export function TrainingSettings({
  guide, guideLocked, cheer, cheerStyle, voice, player, layout, onGuide, onCheer, onLayout, onMouseDown, storageError,
}: TrainingSettingsProps & { onMouseDown?: MouseEventHandler<HTMLButtonElement>; guideLocked?: boolean }) {
  const { enabled: sound } = useSoundSettings();
  const { controls, stopVoice } = useCheerSettings({ cheer, cheerStyle, voice, player, onCheer });

  return (
    <PracticeSettings onMouseDown={onMouseDown} stopVoice={stopVoice} storageError={storageError}
      aria-pressed={sound} onClick={toggleSound}>
      <div className="training-settings">
        {guideLocked ? <p className="settings-note">段位の力だめしでは、キーと指のガイドは使えません。</p>
          : <SettingSwitch label="キーと指のガイド" checked={guide} onClick={() => onGuide(!guide)} />}
        <LayoutPicker layout={layout} onLayout={onLayout} />
        {controls}
      </div>
    </PracticeSettings>
  );
}
