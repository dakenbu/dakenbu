import { isOfficialSite } from "../lib/site";
import { deviceGroup } from "../lib/traffic";
import type { RecordingState } from "./session";

// 他のブラウザも末尾に Safari を含むため、通常の Mac 版 Safari の並びを確認する。
const macSafari = /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X [\d_]+\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Version\/27\.2 Safari\/[\d.]+$/;

function isRecordingEnvironment() {
  if (import.meta.env.DEV || import.meta.env.MODE === "recording") {
    return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  }
  return import.meta.env.MODE === "production" && isOfficialSite() &&
    navigator.vendor === "Apple Computer, Inc." && navigator.platform === "MacIntel" &&
    navigator.maxTouchPoints === 0 && macSafari.test(navigator.userAgent);
}

function canCropInWorker() {
  return typeof globalThis.Worker === "function" &&
    typeof Worker.prototype?.postMessage === "function" &&
    typeof Worker.prototype?.terminate === "function" &&
    typeof globalThis.VideoFrame === "function" &&
    typeof VideoFrame.prototype?.close === "function" &&
    typeof globalThis.OffscreenCanvas === "function" &&
    typeof OffscreenCanvas.prototype?.getContext === "function" &&
    typeof OffscreenCanvas.prototype?.transferToImageBitmap === "function" &&
    typeof globalThis.OffscreenCanvasRenderingContext2D?.prototype?.drawImage === "function" &&
    typeof OffscreenCanvasRenderingContext2D.prototype.getImageData === "function" &&
    typeof OffscreenCanvasRenderingContext2D.prototype.putImageData === "function" &&
    typeof globalThis.ImageBitmap === "function" &&
    typeof ImageBitmap.prototype?.close === "function";
}

/** 能力確認では共有、Canvas 収録、音声の初期化をしない。同意時にも再確認する。 */
export function recordingMimeType(withSound = false): string | null {
  if (typeof window === "undefined" || !window.isSecureContext) return null;
  const values = new URLSearchParams(window.location.search).getAll("recording");
  if (values.length !== 1 || values[0] !== "1" || !isRecordingEnvironment() ||
      deviceGroup(navigator.userAgent, navigator.maxTouchPoints) !== "desktop") return null;

  if (typeof navigator.mediaDevices?.getDisplayMedia !== "function" ||
      typeof globalThis.MediaStream !== "function" ||
      typeof globalThis.crypto?.getRandomValues !== "function" ||
      typeof globalThis.HTMLVideoElement?.prototype.requestVideoFrameCallback !== "function" ||
      typeof globalThis.HTMLVideoElement?.prototype.cancelVideoFrameCallback !== "function" ||
      typeof globalThis.HTMLCanvasElement?.prototype.captureStream !== "function" ||
      !canCropInWorker() ||
      typeof globalThis.MediaRecorder?.isTypeSupported !== "function" ||
      typeof URL.createObjectURL !== "function" || typeof URL.revokeObjectURL !== "function" ||
      (withSound && (typeof globalThis.AudioContext?.prototype.resume !== "function" ||
        typeof AudioContext.prototype.createMediaStreamDestination !== "function"))) return null;

  // コンテナ名だけでは音声コーデックの対応を確認できない。
  const aac = withSound ? ",mp4a.40.2" : "";
  const opus = withSound ? ",opus" : "";
  for (const [container, codecs] of [
    ["mp4", "avc1.42E01E" + aac], ["mp4", "avc1" + aac],
    ["webm", "vp8" + opus], ["webm", "vp9" + opus],
  ]) {
    // 複数のコーデックを引用符で囲む形式と、引用符なしの形式を実機の API に照会する。
    for (const value of withSound ? [`"${codecs}"`, codecs] : [codecs]) {
      const type = `video/${container};codecs=${value}`;
      try {
        if (MediaRecorder.isTypeSupported(type)) return type;
      } catch { /* 次の候補を調べる */ }
    }
  }
  return null;
}

export type RecordingView = RecordingState | { phase: "consent" };

export function confirming(state: RecordingView) {
  return state.phase === "consent" || state.phase === "requesting" || state.phase === "preview";
}

// Reserve the same space through countdown, play and an early recording stop.
export function recordingLayout(state?: RecordingView) {
  return !!state && state.phase !== "idle" && state.phase !== "discarded" && state.phase !== "consent" &&
    (state.phase !== "stopped" || state.confirmed);
}
