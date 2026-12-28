import { Volume2 } from "lucide-react";
import { useId, useState } from "react";
import type { CheerStyle } from "../../shared/training-cheers";
import { CheerStyleChoices, SettingSwitch } from "../components/PracticeSettings";
import { soundEngine } from "../lib/sound";
import { cheerGapsSec, minCheerStreak, type CheerGapSec } from "../practice/endurance-local";
import { previewClip, voices, type CheerVoice, type createCheerPlayer } from "./cheer-voices";

const paceLabels: Record<CheerGapSec, string> = { 4: "頻繁", 7: "普通", 10: "まれ" };

export interface CheerSettingsProps {
  cheer: boolean;
  cheerStyle?: CheerStyle;
  voice?: CheerVoice;
  player: ReturnType<typeof createCheerPlayer>;
  onCheer: (change: { cheer: boolean } | { cheerStyle: CheerStyle } | { cheerVoice: string | null }) => void;
}

export function useCheerSettings({ cheer, cheerStyle = "normal", voice, player, onCheer }: CheerSettingsProps,
  endurance?: {
    gapSec: CheerGapSec;
    onGapChange: (seconds: CheerGapSec) => void;
    time?: { enabled: boolean; onChange: (enabled: boolean) => void };
  }) {
  const time = endurance?.time;
  const [preview, setPreview] = useState<"idle" | "loading" | "failed">("idle");
  const voiceNote = useId();
  const paceNote = useId();

  function stopVoice() {
    player.reset();
    setPreview("idle");
  }

  function changeCheer(change: Parameters<typeof onCheer>[0]) {
    stopVoice();
    onCheer(change);
  }

  const sample = voice && previewClip(voice, cheer ? cheerStyle : "normal");
  const description = voices.length
    ? "文字や声で応援。「ヤジあり」も選べます。"
    : "文字で応援します。「ヤジあり」も選べます。";
  const controls = (
    <>
      <SettingSwitch label="応援" checked={cheer} onClick={() => changeCheer({ cheer: !cheer })}
        description={cheer ? undefined : description} />
      {cheer && <CheerStyleChoices value={cheerStyle} onChange={style => changeCheer({ cheerStyle: style })}>
        {cheerStyle === "heckle" && <p className="settings-note">ミスが3回続くと「ヘイヘイヘイヘーイ！」などのヤジが飛びます。立て直すと、今度はほめてくれます。</p>}
      </CheerStyleChoices>}
      {cheer && endurance && (
        <fieldset className="cheer-pace" aria-describedby={paceNote}>
          <legend>応援ペース</legend>
          <div className="settings-choices">
            {cheerGapsSec.map(seconds => (
              <button key={seconds} type="button" aria-pressed={endurance.gapSec === seconds} onClick={() => {
                stopVoice();
                endurance.onGapChange(seconds);
              }}>{paceLabels[seconds]}</button>
            ))}
          </div>
          <p className="settings-note" id={paceNote}>
            正解が{minCheerStreak}打以上続いている間、選んだペースで応援します。
            {cheerStyle === "heckle" && <span>ヤジなどは、もっと短い間隔で入ることがあります。</span>}
          </p>
        </fieldset>
      )}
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
            <div className="voice-sample">
              {voice && sample && <>
                <button type="button" className="voice-preview" aria-busy={preview === "loading"} onClick={() => {
                  if (preview === "loading") return;
                  soundEngine.stopPreview();
                  player.play(sample, {
                    kind: "preview",
                    onLoading: busy => setPreview(busy ? "loading" : "idle"),
                    onError: () => setPreview("failed"),
                  });
                }}>
                  <span className="flex items-center justify-center gap-1.5"><Volume2 size={15} aria-hidden />{voice.name}を試聴</span>
                </button>
                <span role="status" className="text-xs text-ink-muted">
                  {preview === "loading" && "読み込み中…"}
                  {preview === "failed" && <span className="text-shu">試聴できませんでした。</span>}
                </span>
              </>}
            </div>
            {voices.map(item => {
              const note = item.description ? `${voiceNote}-${item.id}` : undefined;
              return (
                <button key={item.id} type="button" aria-label={item.name} aria-describedby={note}
                  aria-pressed={voice?.id === item.id} onClick={() => changeCheer({ cheerVoice: item.id })}>
                  {item.name}
                  {item.description && <small id={note}>{item.description}</small>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
  return { controls, stopVoice };
}
