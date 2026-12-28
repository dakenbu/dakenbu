import { Keyboard } from "lucide-react";
import { keepTypingFocus, type ScheduledPromptProps } from "../components/TypingGame";
import { TypingInput } from "../components/TypingInput";
import { useTypingInput } from "../components/useTypingInput";

export function ExchangePrompt(props: ScheduledPromptProps) {
  return <DuelPrompt {...props} label="交流戦のお題" />;
}

export function CupPrompt(props: ScheduledPromptProps) {
  return <DuelPrompt {...props} label="打鍵杯のお題" />;
}

function DuelPrompt({ children, label, ...board }: ScheduledPromptProps & { label: string }) {
  // Use the same pre-signal IME and held-key guards as timed challenges.
  // Only a tap can open the software keyboard. The server owns the start.
  const { exercise, field, inputProps, focus, compact } = useTypingInput(
    { ...board, onStart: () => {} }, true, { focusOnCountdown: false },
  );
  return <section ref={exercise} aria-label={label} className="text-center">
    <div className={`relative min-h-[calc(var(--stage-cue)+6.75rem)] focus-within:rounded focus-within:outline-2
      focus-within:outline-offset-2 focus-within:outline-pine [&_.tracking-wider]:break-all
      ${compact ? "[&_.tracking-wider]:mt-1 [&_.tracking-wider]:text-lg [&_.room-word]:text-2xl" : ""}`}>
      {children}
      <TypingInput {...inputProps} />
    </div>
    <button type="button" className="hidden min-h-11 cursor-pointer items-center gap-2 text-sm font-bold text-pine
      underline underline-offset-4 max-sm:inline-flex pointer-coarse:inline-flex"
      onMouseDown={keepTypingFocus} onClick={() => {
        // A dismissed phone keyboard can leave its field focused.
        field.current?.blur();
        focus();
      }}>
      <Keyboard size={16} aria-hidden />キーボードを開く
    </button>
  </section>;
}
