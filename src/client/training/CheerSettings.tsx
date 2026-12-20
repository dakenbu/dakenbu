import { Volume2 } from "lucide-react";
import { useState } from "react";
import { SettingSwitch } from "../components/PracticeSettings";
import { soundEngine } from "../lib/sound";
import { previewClip, voices, type CheerVoice, type createCheerPlayer } from "./cheer-voices";

export interface CheerSettingsProps {
  cheer: boolean;
  voice?: CheerVoice;
  player: ReturnType<typeof createCheerPlayer>;
  onCheer: (enabled: boolean, voiceId: string | null) => void;
}

export function useCheerSettings({ cheer, voice, player, onCheer }: CheerSettingsProps,
  time?: { enabled: boolean; onChange: (enabled: boolean) => void }) {
  const [previewFailed, setPreviewFailed] = useState(false);

  function stopVoice() {
    player.stop();
    setPreviewFailed(false);
  }

  function changeCheer(enabled: boolean, nextVoice?: CheerVoice) {
    stopVoice();
    onCheer(enabled, nextVoice?.id ?? null);
  }

  const controls = (
    <>
      <SettingSwitch label="応援" checked={cheer} onClick={() => changeCheer(!cheer, voice)} />
      {time && <>
        <SettingSwitch label="残り時間のお知らせ" checked={time.enabled} onClick={() => {
          stopVoice();
          time.onChange(!time.enabled);
        }} />
        <p className="settings-note">1分ごと、折り返し、残り30秒にお知らせします。</p>
      </>}
      {(cheer || time?.enabled) && voices.length > 0 && (
        <div className="drill-voices" role="group" aria-label={time ? "応援とお知らせの声" : "応援の声"}>
          <div className="settings-choices">
            <button type="button" aria-pressed={!voice} onClick={() => changeCheer(cheer)}>文字のみ</button>
            {voices.map(item => (
              <button key={item.id} type="button" aria-pressed={voice?.id === item.id}
                onClick={() => changeCheer(cheer, item)}>{item.name}</button>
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
    </>
  );
  return { controls, stopVoice };
}
