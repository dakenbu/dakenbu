import { useLayoutEffect, useRef, useState } from "react";
import type { recordNames } from "./record-erasure";

// Each practice keeps only the latest message per operation. For example,
// retrying an erase cannot withdraw the warning about a failed run.
type Topic = keyof typeof recordNames | "choice" | "cheers" | "result";
type Notices = Map<Topic, string>;
export type SaveWarnings = {
  waiting?: Notices;
  display?: (topic: Topic, message?: string) => void;
};

function update(list: Notices, topic: Topic, message?: string) {
  if (message) list.set(topic, message);
  else list.delete(topic);
}

export function useSaveWarnings(slot: SaveWarnings, ready: boolean) {
  const [shown, setShown] = useState<Notices>(() => new Map());
  const mounted = useRef(false);
  const unseen = useRef<Notices>(new Map());
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      unseen.current.forEach((message, topic) => notify(topic, message));
    };
  }, []);
  useLayoutEffect(() => {
    if (!ready) {
      setShown(new Map());
      return;
    }
    unseen.current.clear();
    slot.display = (topic, message) => setShown(list => {
      if (list.get(topic) === message) return list;
      const next = new Map(list);
      update(next, topic, message);
      return next;
    });
    slot.waiting?.forEach((message, topic) => slot.display?.(topic, message));
    delete slot.waiting;
    return () => { delete slot.display; };
  }, [slot, ready]);

  function notify(topic: Topic, message?: string) {
    if (slot.display) slot.display(topic, message);
    else update(slot.waiting ??= new Map(), topic, message);
  }

  // Current settings and erasure have labels of their own. Retire the
  // older message, carrying the new one only if the screen disappears
  // before the label is shown, or if it has already disappeared.
  function track(topic: Topic, message?: string) {
    if (!mounted.current) return notify(topic, message);
    notify(topic);
    if (!slot.display) update(unseen.current, topic, message);
  }

  return { mounted, notify, track, message: [...shown.values()].join("") };
}
