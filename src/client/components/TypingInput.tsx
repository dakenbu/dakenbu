import type { ComponentPropsWithRef } from "react";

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
