import { ChevronRight, Delete, Settings, Volume2, VolumeX, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { JapaneseTypingEngine } from "../../../shared/typing-engine";
import { SettingSwitch, SoundChoices, toggleSound, useSoundSettings } from "../../components/PracticeSettings";
import { soundEngine } from "../../lib/sound";
import { GuideCheers } from "../../training/route";

const topics = {
  romaji: "ローマ字の打ち方を試す",
  sound: "打鍵音を変更する",
  cheer: "応援機能をオンにする",
};
type Topic = keyof typeof topics;

export function HomeGuide() {
  const [topic, setTopic] = useState<Topic | null>(null);
  return (
    <section id="how-to" tabIndex={-1} aria-labelledby="how-to-title" className="mt-12 scroll-mt-16 border-t border-rule pt-8">
      <h2 id="how-to-title" className="home-heading">使い方：打鍵部の作法</h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-muted sm:text-[15px]">
        ローマ字の打ち方をいろいろ試したり、<span className="inline-block">打鍵音や応援をその場で選んだりできます。</span>
      </p>
      <ul className="mt-3 grid divide-y divide-dashed divide-rule md:grid-cols-3 md:divide-x md:divide-y-0 md:divide-solid">
        {(Object.keys(topics) as Topic[]).map(key => (
          <li key={key} className="md:px-5 md:first:pl-0 md:last:pr-0">
            <button type="button" aria-haspopup="dialog" onClick={() => setTopic(key)}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-1 text-left text-sm font-bold text-pine underline-offset-4 hover:underline md:text-[15px]">
              {topics[key]}<ChevronRight size={16} className="shrink-0" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {topic && <GuideDialog topic={topic} onClose={() => setTopic(null)} />}
    </section>
  );
}

function GuideDialog({ topic, onClose }: { topic: Topic; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cheerError, setCheerError] = useState(false);
  const { enabled } = useSoundSettings();
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    // The on-screen keys are enough on phones. Don't cover them with the keyboard.
    if (window.matchMedia?.("(pointer: fine)").matches) modal.querySelector("input")?.focus();
    const hide = () => { if (document.hidden) soundEngine.stopPreview(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      soundEngine.stopPreview();
    };
  }, []);

  return (
    <dialog ref={dialog} className="practice-settings home-guide-dialog" aria-labelledby="guide-title"
      aria-describedby={topic === "romaji" ? "guide-romaji-note" : undefined}
      onClose={onClose} onKeyDown={event => event.stopPropagation()}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div>
        <header>
          <h2 id="guide-title">{topics[topic]}</h2>
          <button type="button" aria-label="使い方を閉じる" onClick={() => dialog.current?.close()}><X size={20} /></button>
        </header>
        <div className="settings-body" onMouseDown={event => {
          // A mouse click on the speaker or a screen key should not interrupt typing.
          if (topic === "romaji" && document.activeElement instanceof HTMLInputElement
            && (event.target as Element).closest("button")) event.preventDefault();
        }}>
          {topic === "romaji" ? <RomajiTrial /> : <>
            {topic === "sound" ? <GuideSounds /> : <CheerTrial onSaveError={setCheerError} />}
            <p className="mt-3 border-t border-rule pt-3 text-xs text-ink-muted">
              <span className="inline-block">練習画面では</span>
              <span className="inline-block">「<Settings className="inline align-text-bottom" size={14} aria-hidden /> 練習設定」から変更できます。</span>
            </p>
          </>}
        </div>
        <footer>
          {cheerError || soundEngine.hasStorageError()
            ? <span role="alert" className="text-shu">設定を保存できませんでした。</span>
            : topic === "romaji"
              ? <span>{enabled ? "打鍵音の設定は自動保存" : "打鍵音はオフです。"}</span>
              : <span>{topic === "sound" ? "すべての練習に反映" : "応援は選んだ練習に反映"}<br />このブラウザに自動保存</span>}
          <button type="button" className="btn-keycap-light" onClick={() => dialog.current?.close()}>目次に戻る</button>
        </footer>
      </div>
    </dialog>
  );
}

// Screen keys and input events have no matching keyup in the practice board.
function playStroke(key: string, kind: "hit" | "miss" | "clear") {
  soundEngine.press("HomeGuide", key, kind);
  soundEngine.release("HomeGuide");
}

const examples = {
  し: ["shi", "si", "ci"],
  ち: ["chi", "ti"],
  つ: ["tsu", "tu"],
  ふ: ["fu", "hu"],
};
type Kana = keyof typeof examples;

function judge(kana: Kana, typed: string) {
  const engine = new JapaneseTypingEngine(kana);
  const valid = [...typed].every(key => engine.inputKey(key).accepted);
  return { valid, done: valid && engine.isCompleted() };
}

function RomajiTrial() {
  const input = useRef<HTMLInputElement>(null);
  const [kana, setKana] = useState<Kana>("し");
  const [typed, setTyped] = useState("");
  const spellings = examples[kana];
  const keys = [...new Set(spellings.join(""))];
  const { valid, done } = judge(kana, typed);
  const prefix = valid ? typed : "";
  const nextKeys = [...new Set(spellings.filter(s => s.startsWith(prefix)).map(s => s.charAt(prefix.length)))];

  function update(raw: string, play = true) {
    const next = raw.normalize("NFKC").toLowerCase();
    const retry = (done || !valid) && next.startsWith(typed) && next.length > typed.length;
    // Keep an extra key so a pasted word like "ship" isn't accepted as "shi".
    const letters = (retry ? next.slice(typed.length) : next).slice(0, 4);
    if (play && letters) {
      const result = judge(kana, letters);
      playStroke(letters.at(-1)!, !result.valid ? "miss" : result.done ? "clear" : "hit");
    }
    setTyped(letters);
  }

  return (
    <>
      <p id="guide-romaji-note">
        表示されるローマ字は一例です。<br />
        下の打ち方はどれも正解です。
      </p>
      <div className="mt-1 flex items-center justify-between">
        <p id="guide-kana" className="text-[15px] font-bold">試す文字を選ぶ</p>
        <div className="practice-tools"><SoundToggle /></div>
      </div>
      <div className="settings-choices romaji-examples" role="group" aria-labelledby="guide-kana">
        {(Object.keys(examples) as Kana[]).map(letter => (
          <button key={letter} type="button" aria-pressed={kana === letter} onClick={() => {
            setKana(letter);
            setTyped("");
            if (window.matchMedia?.("(pointer: fine)").matches) input.current?.focus();
          }}>
            <span className="text-base">{letter}</span>
            <span className="font-mono">{examples[letter].join("／")}</span>
          </button>
        ))}
      </div>
      <label className="my-4 flex items-center justify-center gap-5 text-3xl font-bold">
        {kana}
        <input ref={input} aria-label={`${kana}をローマ字で入力`} autoComplete="off" autoCapitalize="off" spellCheck={false}
          className="w-28 rounded border border-rule-strong bg-paper px-2 py-1 text-center font-mono text-2xl text-pine"
          placeholder={spellings[0]} value={typed} maxLength={5}
          onChange={event => {
            const change = event.nativeEvent as InputEvent;
            const value = event.target.value;
            update(value, !change.isComposing && (change.inputType?.startsWith("insert") || value.length > typed.length));
          }} />
      </label>
      <div className="flex justify-center gap-1.5" role="group" aria-label="画面のキーで入力">
        {keys.map(key => (
          <button key={key} type="button" className="btn-keycap-light size-11 font-mono font-bold" onClick={() => update(typed + key)}>
            {key.toUpperCase()}
          </button>
        ))}
        <button type="button" className="btn-keycap-light size-11" aria-label="打ち直す" onClick={() => setTyped("")}>
          <Delete size={18} aria-hidden />
        </button>
      </div>
      <p role="status" className="mt-4 text-center font-bold text-pine">
        {done ? "正解！ ほかの打ち方も試せます。"
          : !valid ? <>もう一度、<span className="font-mono">{nextKeys.join(" か ")}</span> から打ってみよう。</>
          : typed ? <>次は <span className="font-mono">{nextKeys.join(" か ")}</span> を打ってみよう。</>
          : <>見本は <span className="font-mono">{spellings[0]}</span>。<span className="font-mono">{spellings[1]}</span> で打ってみよう。</>}
      </p>
    </>
  );
}

function SoundToggle() {
  const { enabled } = useSoundSettings();
  return (
    <button type="button" aria-pressed={enabled} onClick={toggleSound} title="打鍵音の設定はすべての練習で共通です">
      {enabled ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
      <span>打鍵音 {enabled ? "ON" : "OFF"}</span>
    </button>
  );
}

function CheerTrial({ onSaveError }: { onSaveError: (failed: boolean) => void }) {
  const [practice, setPractice] = useState<"基礎練習" | "耐久練習">("基礎練習");
  return (
    <>
      <fieldset className="cheer-style">
        <legend>応援を設定する練習</legend>
        <div className="settings-choices">
          {(["基礎練習", "耐久練習"] as const).map(name => (
            <button key={name} type="button" aria-pressed={practice === name} onClick={() => {
              if (practice !== name) {
                setPractice(name);
                onSaveError(false);
              }
            }}>{name}</button>
          ))}
        </div>
      </fieldset>
      <GuideCheers key={practice} practice={practice} onSaveError={onSaveError} />
    </>
  );
}

function GuideSounds() {
  const { enabled, keyboard, miss } = useSoundSettings();
  return (
    <>
      <SettingSwitch label="打鍵音" checked={enabled} onClick={toggleSound} />
      <p className="settings-note">{enabled ? "3種類の打鍵音を聴き比べてみよう。" : "打鍵音をオンにすると試聴できます。"}</p>
      <SoundChoices keyboard={keyboard} miss={miss} />
      <p role="status" className="mt-3 font-bold text-pine">
        {!enabled ? "打鍵音はオフです。"
          : miss === "silent" ? "正しく打ったときだけ音が鳴ります。"
          : "「なし」でミスの音だけ消せます。"}
      </p>
    </>
  );
}
