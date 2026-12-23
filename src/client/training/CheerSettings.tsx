import { Volume2 } from "lucide-react";
import { useState } from "react";
import type { CheerStyle } from "../../shared/training-cheers";
import { SettingSwitch } from "../components/PracticeSettings";
import { soundEngine } from "../lib/sound";
import { previewClip, voices, type CheerVoice, type createCheerPlayer } from "./cheer-voices";

export interface CheerSettingsProps {
  cheer: boolean;
  cheerStyle?: CheerStyle;
  voice?: CheerVoice;
  player: ReturnType<typeof createCheerPlayer>;
  onCheer: (change: { cheer: boolean } | { cheerStyle: CheerStyle } | { cheerVoice: string | null }) => void;
}

export function useCheerSettings({ cheer, cheerStyle = "normal", voice, player, onCheer }: CheerSettingsProps,
  time?: { enabled: boolean; onChange: (enabled: boolean) => void }) {
  const [preview, setPreview] = useState<"idle" | "loading" | "failed">("idle");

  function stopVoice() {
    player.reset();
    setPreview("idle");
  }

  function changeCheer(change: Parameters<typeof onCheer>[0]) {
    stopVoice();
    onCheer(change);
  }

  const sample = voice && previewClip(voice, cheer ? cheerStyle : "normal");
  const controls = (
    <>
      <SettingSwitch label="応援" checked={cheer} onClick={() => changeCheer({ cheer: !cheer })} />
      {cheer && <fieldset className="cheer-style">
        <legend>応援スタイル</legend>
        <div className="settings-choices">
          <button type="button" aria-pressed={cheerStyle === "normal"}
            onClick={() => changeCheer({ cheerStyle: "normal" })}>ふつう</button>
          <button type="button" aria-pressed={cheerStyle === "heckle"}
            onClick={() => changeCheer({ cheerStyle: "heckle" })}>ヤジあり</button>
        </div>
        {cheerStyle === "heckle" && <p className="settings-note">ミスが3回続くと「ヘイヘイヘイヘーイ！」などのヤジが飛びます。立て直すと、今度はほめてくれます。</p>}
      </fieldset>}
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
            <button type="button" aria-pressed={!voice} onClick={() => changeCheer({ cheerVoice: null })}>文字のみ</button>
            {voices.map(item => (
              <button key={item.id} type="button" aria-pressed={voice?.id === item.id}
                onClick={() => changeCheer({ cheerVoice: item.id })}>{item.name}</button>
            ))}
          </div>
          {voice && sample && <div className="flex flex-wrap items-center gap-x-2">
            <button type="button" className="voice-preview" aria-busy={preview === "loading"} onClick={() => {
              if (preview === "loading") return;
              soundEngine.stopPreview();
              player.play(sample, {
                kind: "preview",
                onLoading: busy => setPreview(busy ? "loading" : "idle"),
                onError: () => setPreview("failed"),
              });
            }}><Volume2 size={15} aria-hidden />{voice.name}を試聴</button>
            <span role="status" className="text-xs text-ink-muted">
              {preview === "loading" && "読み込み中…"}
              {preview === "failed" && <span className="text-shu">試聴できませんでした。</span>}
            </span>
          </div>}
        </div>
      )}
    </>
  );
  return { controls, stopVoice };
}
