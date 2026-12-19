import { Volume2 } from "lucide-react";
import { useState, type MouseEventHandler } from "react";
import type { Layout } from "../../shared/training-keyboard";
import { PracticeSettings, SettingSwitch } from "../components/PracticeSettings";
import { soundEngine } from "../lib/sound";
import { LayoutPicker } from "./KeyboardDiagram";
import { previewClip, voices, type CheerVoice, type createCheerPlayer } from "./cheer-voices";

export interface TrainingSettingsProps {
  guide: boolean;
  cheer: boolean;
  voice?: CheerVoice;
  player: ReturnType<typeof createCheerPlayer>;
  layout: Layout;
  storageError?: boolean;
  onGuide: (show: boolean) => void;
  onCheer: (enabled: boolean, voiceId: string | null) => void;
  onLayout: (layout: Layout) => void;
}

export function TrainingSettings({
  guide, guideLocked, cheer, voice, player, layout, onGuide, onCheer, onLayout, onMouseDown, settingsOnly, storageError,
}: TrainingSettingsProps & { onMouseDown?: MouseEventHandler<HTMLButtonElement>; settingsOnly?: boolean; guideLocked?: boolean }) {
  const [sound, setSound] = useState(() => soundEngine.isEnabled());
  const [previewFailed, setPreviewFailed] = useState(false);

  function stopVoice() {
    player.stop();
    setPreviewFailed(false);
  }

  function changeCheer(enabled: boolean, nextVoice?: CheerVoice) {
    stopVoice();
    onCheer(enabled, nextVoice?.id ?? null);
  }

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
        <SettingSwitch label="応援" checked={cheer} onClick={() => changeCheer(!cheer, voice)} />
        {cheer && voices.length > 0 && (
          <div className="drill-voices" role="group" aria-label="応援の声">
            <div className="settings-choices">
              <button type="button" aria-pressed={!voice} onClick={() => changeCheer(true)}>文字のみ</button>
              {voices.map(item => (
                <button key={item.id} type="button" aria-pressed={voice?.id === item.id}
                  onClick={() => changeCheer(true, item)}>{item.name}</button>
              ))}
            </div>
            {voice && <button type="button" className="voice-preview" onClick={() => {
              soundEngine.stopPreview();
              setPreviewFailed(false);
              player.play(previewClip(voice), {
                kind: "preview", onError: () => setPreviewFailed(true),
              });
            }}><Volume2 size={15} aria-hidden />{voice.name}を試聴</button>}
            {previewFailed && <span role="status" className="text-shu">試聴できませんでした。</span>}
          </div>
        )}
      </div>
    </PracticeSettings>
  );
}
