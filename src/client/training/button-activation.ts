import { useRef, type KeyboardEvent, type MouseEvent } from "react";

// Space activates a button on keyup. A pending lesson must yield as soon
// as the user presses another button, even if it already had focus.
export function useButtonActivation(onPress?: (button: HTMLButtonElement) => void) {
  const spaceOrigin = useRef<HTMLButtonElement | null>(null);
  const repeating = useRef<HTMLButtonElement | null>(null);
  return {
    onKeyDownCapture(event: KeyboardEvent) {
      repeating.current = null;
      if (event.defaultPrevented || (event.key !== "Enter" && event.key !== " ")) return;
      const key = event.nativeEvent;
      if (key.isComposing || key.keyCode === 229 || key.altKey || key.ctrlKey || key.metaKey ||
          key.getModifierState("AltGraph")) return;
      if (!(event.target instanceof HTMLButtonElement)) {
        // Held keys can follow focus into a link or disclosure.
        if (event.repeat && event.isTrusted && (
          (event.target instanceof HTMLAnchorElement && event.key === "Enter") ||
          (event.target instanceof HTMLElement && event.target.tagName === "SUMMARY")
        )) event.preventDefault();
        return;
      }
      if (!event.repeat) onPress?.(event.target);
      // Space activates on release. A repeat after a focus change must
      // not put the new button in the pressed state.
      if (event.key === " ") {
        if (!event.repeat) spaceOrigin.current = event.target;
        else if (event.isTrusted && spaceOrigin.current !== event.target) event.preventDefault();
      }
      // Enter activates on keydown and can also follow focus across buttons.
      if (event.key === "Enter" && event.repeat && event.isTrusted) repeating.current = event.target;
    },
    onKeyUpCapture(event: KeyboardEvent) {
      if (event.key === " ") spaceOrigin.current = null;
      repeating.current = null;
    },
    onBlurCapture() {
      spaceOrigin.current = null;
      repeating.current = null;
    },
    onClickCapture(event: MouseEvent) {
      if (event.isTrusted && event.detail === 0 && event.target === repeating.current) event.stopPropagation();
      repeating.current = null;
    },
  };
}
