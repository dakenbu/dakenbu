import { Check, Settings, Volume2, VolumeX, X } from "lucide-react";
import { memo, useId, useLayoutEffect, useRef, useSyncExternalStore, type MouseEventHandler, type ReactNode, type RefObject } from "react";
import type { CheerStyle } from "../../shared/training-cheers";
import { missSounds, soundEngine, type KeyboardSound, type MissSound } from "../lib/sound";
import "./practice-settings.css";

const keyboards = {
  mechanical: ["メカニカル", "カチャカチャ"],
  pantograph: ["パンタグラフ", "パタパタ"],
  capacitive: ["静電容量式", "コトコト"],
} satisfies Record<KeyboardSound, [string, string]>;
const misses: Record<MissSound, string> = {
  low: "低い打鍵音", pop: "ポン", buzz: "ブッ", silent: "なし",
};

export function SettingSwitch({ label, checked, onClick, description }: {
  label: string; checked: boolean; onClick: () => void; description?: string;
}) {
  const note = useId();
  return (
    <>
      <button type="button" className="setting-switch" role="switch" aria-checked={checked}
        aria-describedby={description ? note : undefined} onClick={onClick}>
        {label}
        <span className="toggle-switch" data-checked={checked} aria-hidden="true">
          <span className="toggle-switch-thumb" />
        </span>
      </button>
      {description && <p className="settings-note" id={note}>{description}</p>}
    </>
  );
}

export function useSoundSettings() {
  return useSyncExternalStore(soundEngine.subscribe, soundEngine.getSettings, soundEngine.getSettings);
}

const soundLabels = { enabled: "打鍵音のオン・オフ", keyboard: "打鍵音の種類", miss: "ミス音" };
const soundFields = Object.keys(soundLabels) as (keyof typeof soundLabels)[];

export function soundStorageMessage() {
  const { enabled, keyboard, miss } = soundEngine.getSettings();
  const current = {
    enabled: enabled ? "打鍵音はオン" : "打鍵音はオフ",
    keyboard: "打鍵音の種類は「" + keyboards[keyboard][0] + "」",
    miss: "ミス音は「" + misses[miss] + "」",
  };
  const read = soundFields.filter(key => soundEngine.storageIssue(key) === "read");
  const write = soundFields.filter(key => soundEngine.storageIssue(key) === "write");
  return [
    read.length ? "読み込めなかった項目は初期設定です（" + read.map(key => current[key]).join("、") + "）。" : "",
    write.length ? write.map(key => soundLabels[key]).join("、") +
      "を保存できませんでした。今は反映されていますが、再読み込みで戻ることがあります。保存するには設定し直してください。" : "",
  ].join("");
}

export function toggleSound() {
  soundEngine.setEnabled(!soundEngine.isEnabled());
}

export function SoundChoices({ keyboard, miss, stopVoice }: {
  keyboard: KeyboardSound; miss: MissSound; stopVoice?: () => void;
}) {
  return (
    <>
      <div className="settings-choices keyboards" role="group" aria-label="打鍵音の種類">
        {(Object.keys(keyboards) as KeyboardSound[]).map(type => (
          <button key={type} type="button" aria-pressed={keyboard === type} onClick={() => {
            stopVoice?.();
            void soundEngine.selectKeyboard(type);
          }}>
            {keyboard === type && <Check size={14} aria-hidden />}
            {keyboards[type][0]}<small>{keyboards[type][1]}</small>
          </button>
        ))}
      </div>
      <fieldset>
        <legend>ミスしたときの音</legend>
        <div className="settings-choices misses">
          {missSounds.map(type => (
            <button key={type} type="button" aria-pressed={miss === type} onClick={() => {
              stopVoice?.();
              void soundEngine.selectMissSound(type);
            }}>
              {misses[type]}
            </button>
          ))}
        </div>
      </fieldset>
    </>
  );
}

export function CheerStyleChoices({ value, onChange, children }: {
  value: CheerStyle; onChange: (value: CheerStyle) => void; children?: ReactNode;
}) {
  return (
    <fieldset className="cheer-style">
      <legend>応援スタイル</legend>
      <div className="settings-choices">
        <button type="button" aria-pressed={value === "normal"} onClick={() => onChange("normal")}>ふつう</button>
        <button type="button" aria-pressed={value === "heckle"} onClick={() => onChange("heckle")}>ヤジあり</button>
      </div>
      {children}
    </fieldset>
  );
}

interface Props {
  label?: string;
  "aria-pressed": boolean;
  onClick: () => void;
  onMouseDown?: MouseEventHandler<HTMLButtonElement>;
  timing?: boolean;
  storageError?: boolean;
  children?: ReactNode;
  stopVoice?: () => void;
  onOpen?: (opener: HTMLButtonElement) => void;
  onDismiss?: () => void;
  resumeInput?: RefObject<HTMLElement | null>;
}

// A running timer updates the board every 50 ms, even when the dialog is open.
export const PracticeSettings = memo(function PracticeSettings({
  label = "練習設定",
  "aria-pressed": enabled, onClick, onMouseDown, timing, storageError, children, stopVoice, onOpen, onDismiss, resumeInput,
}: Props) {
  const { keyboard, miss } = useSoundSettings();
  const soundWarning = soundStorageMessage();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();

  function closeSettings() {
    if (!dialog.current?.open) return;
    // The native close event can arrive after play has already resumed.
    stopVoice?.();
    soundEngine.stopPreview();
    onDismiss?.();
    dialog.current.close();
    // Only after close() can the input outside the modal accept focus.
    resumeInput?.current?.focus({ preventScroll: true });
  }

  // A cancelled countdown removes the input as a focus destination.
  // Release the native modal before the parent focuses the start button.
  useLayoutEffect(() => {
    if (!resumeInput) closeSettings();
  }, [resumeInput]);

  return <>
    <div className="practice-tools">
      <button type="button" aria-pressed={enabled} data-keep-typing-focus={resumeInput ? "" : undefined}
        onMouseDown={onMouseDown} onClick={onClick}>
        {enabled ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
        <span>打鍵音<span className="max-[481px]:sr-only"> {enabled ? "ON" : "OFF"}</span></span>
      </button>
      <button type="button" aria-label={label} aria-haspopup="dialog" onMouseDown={onMouseDown}
        onClick={event => {
          stopVoice?.();
          soundEngine.cancelPending();
          onOpen?.(event.currentTarget);
          dialog.current?.showModal();
        }}>
        <Settings size={16} aria-hidden />{label}
      </button>
    </div>
    <dialog ref={dialog} className="practice-settings" aria-labelledby={title}
      onCancel={e => { e.preventDefault(); closeSettings(); }}
      onClick={e => { if (e.target === e.currentTarget) closeSettings(); }}
      onKeyDown={e => e.stopPropagation()}>
      <div>
        <header>
          <h2 id={title}>{label}</h2>
          <button type="button" aria-label="設定を閉じる" onClick={closeSettings}><X size={20} /></button>
        </header>
        {timing && <p className="settings-timing">設定中も時間の計測は続きます。</p>}
        <div className="settings-body">
          <SettingSwitch label="打鍵音" checked={enabled} onClick={onClick} />
          <p className="settings-note">{enabled ? "音を選ぶと試聴できます。" : "打鍵音をオンにすると試聴できます。"}</p>
          <SoundChoices keyboard={keyboard} miss={miss} stopVoice={stopVoice} />
          {children}
        </div>
        <footer>
          {storageError || soundWarning
            ? <span role="status" className="text-shu">{soundWarning}{storageError && "練習設定を保存できませんでした。"}</span>
            : <span>このブラウザに自動保存</span>}
          <button type="button" className="btn-keycap" onClick={closeSettings}>完了</button>
        </footer>
      </div>
    </dialog>
  </>;
});
