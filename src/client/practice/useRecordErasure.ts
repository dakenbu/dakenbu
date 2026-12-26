import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { Erasure, recordWrites } from "./record-erasure";

type Pending<T> = { which: T; result: Promise<Erasure | null> };
export type EraseSlot<T> = { pending?: Pending<T> };

// Each activity has one screen at a time. Keep only the operation in the
// document while the menu is open. The next mount can still receive the
// result, even if the lock was released while the screen was absent.
export function useRecordErasure<T>(
  slot: EraseSlot<T>,
  writes: ReturnType<typeof recordWrites>,
  prepare: (which: T | undefined, refresh: boolean) => (result: Erasure | null) => void,
) {
  const [job, setJob] = useState(() => slot.pending);
  const listen = useEffectEvent(prepare);
  // An erase requested on re-entry must still wait for settings saved
  // by the previous screen. Keep that wait until the result is applied.
  const earlier = useRef<ReturnType<typeof writes.wait>>(undefined);
  useLayoutEffect(() => { earlier.current = writes.wait(); }, [writes]);
  useLayoutEffect(() => {
    const prior = earlier.current;
    if (!job && !prior) return;
    // Capture this mount's settings before any later choices. Do not
    // re-subscribe just because a setting or the active round changes.
    let apply: ReturnType<typeof prepare> | undefined = listen(job?.which, !!prior);
    void Promise.all([job?.result, prior]).then(([result]) => {
      if (!apply || slot.pending !== job) return;
      delete slot.pending;
      earlier.current = undefined;
      setJob(undefined);
      apply(result ?? null);
    });
    return () => { apply = undefined; };
  }, [slot, job, writes]);

  function begin(which: T, erase: () => Promise<Erasure | null>) {
    if (slot.pending) return;
    slot.pending = { which, result: erase().catch(() => null) };
    setJob(slot.pending);
  }

  return { busy: !!job, begin };
}
