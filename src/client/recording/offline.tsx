import type { ReactNode } from "react";

export function useRecording() { return undefined; }
export function confirming() { return false; }
export function recordingLayout() { return false; }

export function RecordingLayout({ children }: { children: ReactNode }) {
  return children;
}

export function RecordingStart() { return null; }
export function RecordingResult() { return null; }
