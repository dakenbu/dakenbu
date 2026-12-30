import { useLayoutEffect, useState } from "react";
import { soundEngine } from "../lib/sound";
import { recordingMimeType } from "./availability";
import { RecordingSession, type RecordingState } from "./session";

export type RecordingView = RecordingState | { phase: "consent" };
const idle = { phase: "idle" } as const;

export function confirming(state: RecordingView) {
  return state.phase === "consent" || state.phase === "requesting" || state.phase === "preview";
}

export function canStopRecording(state: RecordingView) {
  return state.phase === "waiting" || state.phase === "preparing" || state.phase === "recording";
}

// Reserve the same space through countdown, play and an early recording stop.
export function recordingLayout(state?: RecordingView) {
  return !!state && state.phase !== "idle" && state.phase !== "discarded" && state.phase !== "consent" &&
    (state.phase !== "stopped" || state.confirmed);
}

// One owner on the page, above both the exercise and the scorecard. Synchronous
// decisions (including a second click before React commits) use the latest state.
function recordingActions(render: (state: RecordingView) => void) {
  let state: RecordingView = idle;
  let current: RecordingSession | undefined;

  function update(next: RecordingView) {
    state = next;
    render(next);
  }

  function close(next: RecordingView = idle) {
    const previous = current;
    current = undefined;
    previous?.discard();
    if (state !== next) update(next);
  }

  function share(withSound: boolean) {
    if (state.phase !== "consent" || current) return;
    let sound: ReturnType<typeof soundEngine.createRecordingSound> | undefined;
    let interrupted = false;
    const session = new RecordingSession(next => {
      if (current !== session) return;
      if (next.phase === "recording") sound?.activate();
      if (next.phase === "discarded" || next.phase === "stopped") current = undefined;
      if (next.phase === "discarded") update(idle);
      else if (interrupted && (next.phase === "ready" || next.phase === "stopped")) {
        update({ ...next, soundInterrupted: true });
      } else update(next);
    });
    current = session;
    if (withSound) {
      sound = soundEngine.createRecordingSound(() => {
        if (current !== session) return;
        if (confirming(state)) close({ phase: "stopped", confirmed: false, reason: "sound", soundInterrupted: false });
        else if (canStopRecording(state)) interrupted = true;
      });
    }
    // share can also report a specific synchronous failure via the callback.
    if (!session.share(sound) && current === session) {
      close({ phase: "stopped", confirmed: false, reason: "denied", soundInterrupted: false });
    }
  }

  return {
    open() {
      if (!recordingLayout(state)) update({ phase: "consent" });
    },
    share,
    cancel() {
      if (confirming(state)) close();
    },
    discard: () => close(),
    start(surfaceConfirmed?: boolean) {
      if (surfaceConfirmed !== undefined) return current?.confirm(surfaceConfirmed) === true;
      if (confirming(state) || recordingLayout(state)) return false;
      close(); // Also clear a rejected share before an ordinary start.
      return true;
    },
    countdown(now: number, deadline: () => number) {
      if (state.phase === "waiting") current?.countdown(now, deadline);
    },
    stop(reason: "timeout" | "interrupted" | "settings" | "user") {
      if (state.phase !== "finishing" && state.phase !== "ready") current?.stop(reason);
    },
    download: () => current?.download() ?? false,
  };
}

export interface Recording {
  state: RecordingView;
  actions: ReturnType<typeof recordingActions>;
}

export interface BoardRecording extends Recording {
  // An ordinary start can still be pending when the recording option disappears.
  available: boolean;
  confirmed: boolean;
  onConfirm: (surfaceConfirmed: boolean) => void;
}

export function useRecording(enabled: boolean, selection: string): Recording | undefined {
  const available = enabled && !!recordingMimeType();
  const [state, setState] = useState<RecordingView>(idle);
  const [actions] = useState(() => recordingActions(setState));
  useLayoutEffect(() => actions.discard, [actions, available]);
  // A choice made on the result screen is for the next run only.
  useLayoutEffect(() => actions.cancel(), [actions, selection]);
  const open = state.phase !== "idle";
  useLayoutEffect(() => {
    if (!open) return;
    // Include consent and failure messages, which have no live session.
    const events = ["pagehide", "popstate", "hashchange"];
    for (const event of events) window.addEventListener(event, actions.discard);
    return () => {
      for (const event of events) window.removeEventListener(event, actions.discard);
    };
  }, [actions, open]);
  return available ? { state, actions } : undefined;
}
