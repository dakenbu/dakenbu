import { Delete, Volume2, VolumeX } from "lucide-react";
import { type RefObject, useState } from "react";
import { BASE_KANA_MAP, JapaneseTypingEngine, normalizeReading } from "../../shared/typing-engine";
import { soundEngine } from "../lib/sound";
import { toggleSound } from "./PracticeSettings";

export function RomajiSoundToggle({ enabled }: { enabled: boolean }) {
  return (
    <button type="button" aria-pressed={enabled} onClick={toggleSound} title="打鍵音の設定はすべての練習で共通です">
      {enabled ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
      <span>打鍵音 {enabled ? "ON" : "OFF"}</span>
    </button>
  );
}

function judge(kana: string, typed: string) {
  const engine = new JapaneseTypingEngine(kana);
  const ascii = /^[ -~]*$/.test(typed);
  const valid = ascii && [...typed].every(key => engine.inputKey(key).accepted);
  return {
    ascii, valid, done: valid && engine.isCompleted(),
    next: (valid ? engine : new JapaneseTypingEngine(kana)).nextKeys(),
  };
}

interface TrialProps {
  kana: string;
  spellings: readonly string[];
  example?: string;
  input: RefObject<HTMLInputElement | null>;
  typed: string;
  setTyped: (value: string) => void;
}

export function RomajiTrial({ kana, spellings, example, input, typed, setTyped }: TrialProps) {
  const [composing, setComposing] = useState(false);
  const { ascii, valid, done, next } = judge(kana, typed);
  // Keep keys in place between strokes. Include the keys for typing し + ゃ separately.
  const parts = [...normalizeReading(kana)].flatMap(letter => BASE_KANA_MAP[letter] ?? [letter]);
  const keys = [...new Set([...spellings, ...parts].join(""))];

  function update(value: string, edit?: InputEvent) {
    // Let the IME own its preedit. Rewriting even one full-width letter here
    // can cause a browser to append the conversion instead of replacing it.
    if (edit && (composing || edit.isComposing)) {
      setTyped(value);
      return;
    }
    // Another keystroke starts a fresh attempt. Always judge a paste as a whole.
    const singleKey = !edit || (edit.inputType === "insertText" && edit.data?.length === 1);
    const retry = singleKey && (done || !valid) && value.startsWith(typed) && value.length === typed.length + 1;
    // A native maxlength would also block the next attempt after a long paste.
    const letters = retry ? value.slice(typed.length) : value.slice(0, 32);
    if (letters && (!edit || edit.inputType?.startsWith("insert") || value.length > typed.length)) {
      const result = judge(kana, letters);
      // Screen keys and input events have no matching keyup in the practice board.
      if (result.ascii) {
        soundEngine.press("RomajiTrial", letters.at(-1)!, !result.valid ? "miss" : result.done ? "clear" : "hit");
        soundEngine.release("RomajiTrial");
      }
    }
    setTyped(letters);
  }

  function press(key: string) {
    if (composing) {
      // A screen key takes over from the IME. End its composition before
      // replacing the text, or the browser can drop compositionend entirely.
      input.current?.blur();
      if (window.matchMedia?.("(pointer: fine)").matches) input.current?.focus({ preventScroll: true });
    }
    if (!key) setTyped("");
    else update(composing ? key : typed + key);
  }

  function hint() {
    if (!ascii || composing) return "半角英数に切り替えるか、画面のキーを使ってください。";
    if (done) return spellings.length > 1 ? "正解！ ほかの打ち方も試せます。" : "正解！";
    if (!valid) return <>もう一度、<code>{next.join(" か ")}</code> から打ってみよう。</>;
    if (typed) return <>次は <code>{next.join(" か ")}</code> を打ってみよう。</>;
    return <>半角で <code>{example ?? spellings[1] ?? spellings[0]}</code> と打ってみよう。</>;
  }

  return (
    <>
      <label className="my-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-3xl font-bold">
        {kana}
        <input ref={input} aria-label={`${kana}をローマ字で入力`} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          className="w-[10ch] min-w-0 max-w-full rounded border border-rule-strong bg-paper px-2 py-1 text-center font-mono text-2xl text-pine focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine"
          placeholder={spellings[0]} value={typed}
          onBlur={() => setComposing(false)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={event => {
            setComposing(false);
            setTyped(event.currentTarget.value.slice(0, 32));
          }}
          onChange={event => update(event.target.value, event.nativeEvent as InputEvent)} />
      </label>
      <div className="flex flex-wrap justify-center gap-x-1.5 gap-y-3" role="group" aria-label="画面のキーで入力">
        {keys.map(key => (
          <button key={key} type="button" className="btn-keycap-light size-11 font-mono font-bold" onClick={() => press(key)}>
            {key.toUpperCase()}
          </button>
        ))}
        <button type="button" className="btn-keycap-light size-11" aria-label="打ち直す" onClick={() => press("")}>
          <Delete size={18} aria-hidden />
        </button>
      </div>
      <p role="status" className="mt-4 text-center font-bold text-pine">{hint()}</p>
    </>
  );
}
