import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

// A pointer can go down before a pack change and come up after it.
// Never substitute the newly displayed recruitment for the one chosen.
export function useTarget<T>(id: T) {
  const pressed = useRef<T | undefined>(undefined);
  const cancel = () => { pressed.current = undefined; };
  const pointer = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const release = (event: Event) => {
      if (pointer.current && (pointer.current.disabled || !pointer.current.contains(event.target as Node))) cancel();
      pointer.current = null;
    };
    window.addEventListener("pointerup", release, true);
    return () => window.removeEventListener("pointerup", release, true);
  }, []);
  return {
    bind: {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0) return;
        pointer.current = event.currentTarget;
        pressed.current = id;
      },
      onPointerCancel: cancel,
      onBlur: cancel,
      onKeyDown(event: KeyboardEvent) {
        if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229 &&
            (event.key === "Enter" || event.key === " ")) pressed.current = id;
      },
    },
    consume: () => {
      const request = pressed.current ?? id;
      pressed.current = undefined;
      return request;
    },
    cancel,
  };
}
