import { deviceGroup } from "../lib/traffic";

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
  if (!import.meta.env.DEV && import.meta.env.MODE !== "recording") return null;
  if (typeof window === "undefined" || !window.isSecureContext ||
      !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) ||
      new URLSearchParams(window.location.search).get("recording") !== "1" ||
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
