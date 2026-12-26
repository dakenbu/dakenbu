import { useRef, type KeyboardEvent, type MouseEvent } from "react";

// Space activates a button on keyup. A pending lesson must yield as soon
// as the user presses another button, even if it already had focus.
export function useButtonActivation(onPress?: (button: HTMLButtonElement) => void) {
  const repeating = useRef<HTMLButtonElement | null>(null);
  return {
    onKeyDownCapture(event: KeyboardEvent) {
      repeating.current = null;
      if (event.defaultPrevented || !(event.target instanceof HTMLButtonElement) ||
          (event.key !== "Enter" && event.key !== " ")) return;
      const key = event.nativeEvent;
      if (key.isComposing || key.keyCode === 229 || key.altKey || key.ctrlKey || key.metaKey ||
          key.getModifierState("AltGraph")) return;
      if (!event.repeat) onPress?.(event.target);
      // Keep native key events intact. A held Enter can follow focus from
      // a retry or a closing dialog onto a different button.
      if (event.key === "Enter" && event.repeat && event.isTrusted) repeating.current = event.target;
    },
    onKeyUpCapture() { repeating.current = null; },
    onBlurCapture() { repeating.current = null; },
    onClickCapture(event: MouseEvent) {
      if (event.isTrusted && event.detail === 0 && event.target === repeating.current) event.stopPropagation();
      repeating.current = null;
    },
  };
}
