import type { ComponentPropsWithRef } from "react";

// The visible prompt paints the typed text and cursor. Keep the native input
// over it for focus, IME events and assistive technology.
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
      className="absolute inset-0 size-full touch-manipulation border-0 bg-transparent p-0 text-base text-transparent caret-transparent outline-none"
      onPaste={e => e.preventDefault()}
      onDrop={e => e.preventDefault()}
    />
  );
}
