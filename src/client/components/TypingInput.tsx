import type { ComponentPropsWithRef } from "react";

// Omit the untyped portion entirely when the learner is recalling the answer.
export function RomajiGuide({ typed, remaining, showCursor = true, ariaHidden }: {
  typed: string;
  remaining?: string;
  showCursor?: boolean;
  ariaHidden?: boolean;
}) {
  return <div className="prompt-guide" aria-hidden={ariaHidden}>
    <span className="prompt-done">{typed}</span>
    {remaining !== undefined && <>
      {showCursor && <span className="prompt-cursor">{remaining[0] === " " ? "␣" : remaining[0]}</span>}
      <span>{showCursor ? remaining.slice(1) : remaining}</span>
    </>}
  </div>;
}

// Hide the entire native control, including the IME composition highlight.
// It still receives taps and input. The prompt draws the cursor and focus ring.
export function TypingInput(props: ComponentPropsWithRef<"input">) {
  return (
    <input
      {...props}
      type="text"
      inputMode="text"
      lang="en"
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      className="absolute inset-0 size-full touch-manipulation border-0 p-0 text-base opacity-0"
      onPaste={e => e.preventDefault()}
      onDrop={e => e.preventDefault()}
    />
  );
}
