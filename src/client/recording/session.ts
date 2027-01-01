import { recordingMimeType } from "./availability";
import { captureDimension, RecordingCanvas } from "./canvas";
import { cleanup, RecordingCapture, stopTracks, type CaptureFailure } from "./capture";
import type { RecordingTarget } from "./frame";

type SoundOutput = { track: MediaStreamTrack; disconnect(): void };
export type RecordingSound = {
  /** 同意クリック中に Web Audio を再開する。 */
  resume(): Promise<void>;
  /** 初めて見本を検出してから、この回だけの練習音を準備する。トラックは録画側で止める。 */
  prepare(signal: AbortSignal): Promise<SoundOutput>;
};

type Stop = "user" | "settings" | "interrupted" | "timeout";
type Reason = Stop | "denied" | "monitor" | "changed" | "ended" | "muted" | "hidden" | "sound" |
  "no-preview" | "not-started" | "start-timeout" | "lost" | "limit" | "capture" | CaptureFailure;

export type RecordingState =
  | { phase: "idle" | "requesting" | "waiting" | "discarded" }
  | { phase: "preview"; target: RecordingTarget; image: HTMLCanvasElement | null;
      needsSurfaceConfirmation: boolean; soundPending: boolean }
  | { phase: "preparing" | "recording"; target: RecordingTarget }
  | { phase: "stopped"; reason: Reason; confirmed: boolean; soundInterrupted: boolean }
  | { phase: "finishing"; reason: Reason }
  | { phase: "ready"; reason: Reason; complete: boolean; soundInterrupted: boolean };

// 選択ダイアログはページ側の取消では閉じられない。所有者を破棄しても応答までは次を開かない。
let choosing = false;
let owner: RecordingSession | undefined;

function releaseSound(sound: SoundOutput) {
  cleanup(() => sound.disconnect());
  cleanup(() => sound.track.stop());
}

function surface(track: MediaStreamTrack) {
  const settings: MediaTrackSettings & { mediaSource?: string } = track.getSettings?.() ?? {};
  return { kind: settings.displaySurface ?? settings.mediaSource, device: settings.deviceId, label: track.label };
}

/** 同意から記録票を閉じるまで1個。画面側には状態の変化だけを通知し、画像は直接更新する。 */
export class RecordingSession {
  private value: RecordingState = { phase: "idle" };
  private readonly page = new AbortController();
  private readonly input = new AbortController();
  private inputClosed = false;
  private source?: MediaStream;
  private tracks: MediaStreamTrack[] = [];
  private sourceIssue?: () => Reason | undefined;
  private video?: HTMLVideoElement;
  private canvas?: RecordingCanvas;
  private frame?: number;
  private processing = false;
  private runId = 0;
  private confirmedAt?: number;
  private stageBy = Infinity;
  private frameBy = Infinity;
  private wakeAt = Infinity;
  private timer?: number;
  private getGameDeadline?: () => number;
  private sound?: RecordingSound;
  private audio?: SoundOutput;
  private soundInterrupted = false;
  private mime = "";
  private silentMime = "";
  private capture?: RecordingCapture;

  constructor(private readonly changed: (state: RecordingState) => void) {}

  get state() { return this.value; }
  private get active() { return owner === this && !this.inputClosed; }

  private update(value: RecordingState) {
    this.value = value;
    this.changed(value);
  }

  /** 同意ボタンから同期で呼ぶ。音は指定した回だけ。二度押しや利用不可なら false。 */
  share(sound?: RecordingSound): boolean {
    if (this.value.phase !== "idle" || choosing || owner?.active) return false;
    const mime = recordingMimeType(!!sound);
    // 最終確認後、最初の本番映像より先に練習音が終了しても収録できるようにする。
    const silentMime = sound ? recordingMimeType() : mime;
    if (!mime || !silentMime || document.hidden) return false;
    choosing = true;
    owner?.discard();
    owner = this;
    this.mime = mime;
    this.silentMime = silentMime;
    if (sound) {
      try {
        void sound.resume().then(() => {
          if (!this.check()) return;
          this.sound = sound;
          void this.prepareSound();
        }, this.soundFailed);
      } catch {
        choosing = false;
        this.end("sound");
        return false;
      }
    }
    try {
      for (const event of ["pagehide", "popstate", "hashchange"]) {
        window.addEventListener(event, this.discard, { signal: this.page.signal });
      }
      window.addEventListener("pageshow", this.check, { signal: this.page.signal });
      document.addEventListener("visibilitychange", this.check, { signal: this.page.signal });
      document.addEventListener("resume", this.check, { signal: this.page.signal });
      // 変数にして selfBrowserSurface のない DOM 型でも同じ要求を送る。
      const options = {
        video: {
          width: { ideal: captureDimension(window.innerWidth, window.outerWidth) },
          height: { ideal: captureDimension(window.innerHeight, window.outerHeight) },
        },
        audio: false, selfBrowserSurface: "include",
      } as const;
      void navigator.mediaDevices.getDisplayMedia(options).then(stream => {
        choosing = false;
        if (!this.active) return stopTracks(stream);
        this.source = stream;
        try {
          this.preview(stream, !!sound);
        } catch {
          this.end("capture");
        }
      }, () => {
        choosing = false;
        this.end("denied");
      });
    } catch {
      choosing = false;
      this.end("denied");
      return false;
    }
    this.update({ phase: "requesting" });
    return true;
  }

  private preview(stream: MediaStream, withSound: boolean) {
    const now = performance.now();
    this.stageBy = now + 60_000;
    this.frameBy = now + 5000;
    this.tracks = stream.getTracks();
    const [track] = stream.getVideoTracks();
    if (!track) return this.end("capture");
    const initial = surface(track);
    if (initial.kind === "monitor" || initial.kind === "screen") return this.end("monitor");
    this.sourceIssue = () => {
      if (track.muted) return "muted";
      if (track.readyState !== "live" || !stream.active) return "ended";
      const current = surface(track);
      const [video, extra] = stream.getVideoTracks();
      if (current.kind !== initial.kind || current.device !== initial.device || current.label !== initial.label ||
          video !== track || extra) return "changed";
    };
    // 解放中に同期で届く通知は照合に戻さない。取り込み中は期限を優先する。
    const stopOn = (reason: Reason) => () => {
      if (this.active && this.check()) this.end(reason);
    };
    const options = { signal: this.input.signal };
    track.addEventListener("mute", stopOn("muted"), options);
    track.addEventListener("ended", stopOn("ended"), options);
    track.addEventListener("capturehandlechange", stopOn("changed"), options);
    track.addEventListener("configurationchange", this.check, options);
    stream.addEventListener("inactive", stopOn("ended"), options);
    const tracksChanged = (event: MediaStreamTrackEvent) => {
      if (!this.active) return;
      // 期限の照合でも停止し得る。停止時の getTracks() に頼らず通知分を先に保持する。
      if (event.track) this.tracks.push(event.track);
      if (this.check()) this.end("changed");
    };
    stream.addEventListener("addtrack", tracksChanged, options);
    stream.addEventListener("removetrack", tracksChanged, options);
    if (!this.check()) return;
    this.runId = crypto.getRandomValues(new Uint32Array(1))[0];
    const captureFailed = stopOn("capture");
    this.canvas = new RecordingCanvas(captureFailed);
    const video = this.video = document.createElement("video");
    video.muted = video.playsInline = true;
    video.addEventListener("error", captureFailed, options);
    video.srcObject = new MediaStream([track]);
    void video.play().catch(captureFailed);
    if (!this.check()) return;
    const target: RecordingTarget = { runId: this.runId, phase: "preview" };
    this.update({ phase: "preview", target, image: null, soundPending: withSound,
      needsSurfaceConfirmation: initial.kind !== "browser" && initial.kind !== "window" });
    this.requestFrame();
  }

  private soundFailed = () => {
    if (this.active) this.checkedTime("sound");
  };

  private async prepareSound() {
    if (!this.sound || this.value.phase !== "preview" || !this.value.image) return;
    const sound = this.sound;
    this.sound = undefined;
    try {
      const audio = await sound.prepare(this.input.signal);
      if (!this.check()) return releaseSound(audio);
      this.audio = audio;
      if (audio.track.kind !== "audio") return this.soundFailed();
      for (const event of ["mute", "ended"]) {
        audio.track.addEventListener(event, this.soundFailed, { signal: this.input.signal });
      }
      if (this.check() && this.value.phase === "preview") this.update({ ...this.value, soundPending: false });
    } catch {
      this.soundFailed();
    }
  }

  /** true のときだけ、呼び出し側が通常の練習開始を一度受け付ける。 */
  confirm(surfaceConfirmed = false): boolean {
    const now = this.checkedTime();
    if (now === undefined || this.value.phase !== "preview" || !this.value.image || this.value.soundPending ||
        (this.value.needsSurfaceConfirmation && surfaceConfirmed !== true)) return false;
    try {
      this.value.image.width = 0;
    } catch {
      this.end("capture");
      return false;
    }
    this.confirmedAt = now;
    this.stageBy = now + 10_000;
    this.frameBy = Infinity;
    this.cancelFrame();
    this.update({ phase: "waiting" });
    this.check();
    return true;
  }

  /** 両方とも performance.now() と同じ時計。延長分もその場で読む。 */
  countdown(startedAt: number, getGameDeadline: () => number) {
    const now = this.checkedTime();
    if (now === undefined || this.value.phase !== "waiting" || this.confirmedAt === undefined) return;
    if (!(startedAt >= this.confirmedAt && startedAt <= now)) return this.end("capture");
    this.stageBy = startedAt + 180_000;
    this.frameBy = startedAt + 1000;
    this.getGameDeadline = getGameDeadline;
    const target: RecordingTarget = { runId: this.runId, phase: "live" };
    this.update({ phase: "preparing", target });
    this.requestFrame();
  }

  private invalidatePreview() {
    if (this.value.phase !== "preview" || !this.value.image) return;
    this.frameBy = Infinity;
    this.value.image.width = 0;
    this.update({ ...this.value, image: null });
  }

  private check = () => this.checkedTime() !== undefined;

  // 通知が遅れた場合も、先に到達した期限で決める。操作と出力には照合した時刻をそのまま使う。
  private checkedTime(notice?: "sound" | Stop): number | undefined {
    if (!this.active) {
      if (this.value.phase === "finishing") this.capture?.expired();
      return;
    }
    try {
      const issue = this.sourceIssue?.();
      const track = this.audio?.track;
      const soundFailed = notice === "sound" || (track && (track.muted || track.readyState !== "live"));
      const game = this.getGameDeadline?.() ?? Infinity;
      if (!this.active) return;
      if (this.getGameDeadline && !Number.isFinite(game)) throw new Error();
      const now = performance.now();
      if (now >= this.frameBy && this.value.phase === "preview" && this.value.image) {
        if (now >= this.stageBy) {
          this.end("not-started");
          return;
        }
        this.invalidatePreview();
        if (!this.active) return;
      }
      const next = Math.min(this.stageBy, this.frameBy, game);
      if (now >= next) {
        // 練習側が中断を決めた直後に期限を迎えても、完走にはしない。
        if (next === game) this.end(notice === "interrupted" ? notice : "timeout");
        else if (this.getGameDeadline) this.end(next === this.stageBy ? "limit" : "lost");
        else if (this.confirmedAt !== undefined) this.end("start-timeout");
        else this.end(next === this.frameBy ? "no-preview" : "not-started");
        return;
      }
      if (document.hidden || issue) {
        this.end(issue ?? "hidden");
        return;
      }
      // 音の通知とトラックの状態を一度に扱い、期限切れや停止後の途絶は記録しない。
      if (soundFailed) {
        if (this.confirmedAt === undefined) {
          this.end("sound");
          return;
        }
        this.soundInterrupted = true;
      }
      if (next < this.wakeAt) {
        window.clearTimeout(this.timer);
        this.wakeAt = next;
        this.timer = window.setTimeout(() => {
          this.wakeAt = Infinity;
          this.check();
        }, Math.ceil(next - now));
      }
      if (this.active) return now;
    } catch {
      this.end("capture");
    }
  }

  // 古い段階への応答でも、現在の段階の期限を先に照合する。
  private checkedFrameTime(target: RecordingTarget) {
    const now = this.checkedTime();
    if (now !== undefined && "target" in this.value && this.value.target === target) return now;
  }

  private requestFrame() {
    if (!this.check() || !this.video || this.processing || this.frame !== undefined || !("target" in this.value)) return;
    const { target } = this.value;
    try {
      const id = this.video.requestVideoFrameCallback(async () => {
        const acquired = this.checkedFrameTime(target);
        if (acquired === undefined || this.frame !== id) return;
        this.frame = undefined;
        this.processing = true;
        try {
          await this.draw(target, acquired);
        } catch {
          if (this.checkedFrameTime(target) !== undefined) this.end("capture");
        } finally {
          // 見本を処理中に本番へ進んだ場合も、応答後に今の段階で一度だけ予約する。
          this.processing = false;
          this.requestFrame();
        }
      });
      this.frame = id;
    } catch {
      if (this.checkedFrameTime(target) !== undefined) this.end("capture");
    }
  }

  private async draw(target: RecordingTarget, acquired: number) {
    if (!this.canvas || !this.video) return;
    // 見本が処理中に失効して frameBy が解除されても、取得時点の期限を保つ。
    const until = Math.min(this.frameBy, acquired + 1000);
    const accept = () => (this.checkedFrameTime(target) ?? Infinity) < until;
    const canvas = this.canvas;
    const valid = await canvas.draw(this.video, target, accept);
    if (!accept()) return;
    if (!valid) return this.invalidatePreview();
    if (this.value.phase === "preparing") {
      const capture = this.capture = new RecordingCapture(this.fail, this.ready);
      const audio = this.audio?.track;
      const silent = audio?.readyState === "ended";
      const mime = silent ? this.silentMime : this.mime;
      try {
        // start が戻るまで初回の期限を保ち、以後の通知では最新の採用画像の期限を使う。
        if (!capture.start(canvas.output, mime, silent ? undefined : audio, this.check) || !accept()) return;
      } catch {
        return this.fail("recorder");
      }
    }
    this.frameBy = acquired + 1000;
    if (this.value.phase === "preparing") {
      this.update({ phase: "recording", target });
    }
    if (this.value.phase === "preview" && !this.value.image) {
      this.update({ ...this.value, image: canvas.preview });
      if (this.sound && this.check()) void this.prepareSound();
    }
  }

  private cancelFrame() {
    const id = this.frame;
    this.frame = undefined;
    if (id !== undefined) cleanup(() => this.video?.cancelVideoFrameCallback(id));
  }

  private releaseInput() {
    if (this.inputClosed) return;
    this.inputClosed = true;
    cleanup(() => this.input.abort());
    cleanup(() => window.clearTimeout(this.timer));
    this.cancelFrame();
    cleanup(() => this.canvas?.close());
    if (this.source) stopTracks(this.source, this.tracks);
    if (this.audio) releaseSound(this.audio);
    const { video, canvas } = this;
    if (video) {
      cleanup(() => video.pause());
      cleanup(() => { video.srcObject = null; });
    }
    if (canvas) cleanup(() => { canvas.preview.width = 0; });
    this.tracks = [];
    this.source = undefined;
    this.sourceIssue = undefined;
    this.video = undefined;
    this.canvas = undefined;
    this.getGameDeadline = undefined;
    this.audio = undefined;
    this.sound = undefined;
  }

  stop(reason: Stop = "user") {
    if (this.checkedTime(reason) !== undefined) this.end(reason);
  }

  private end(reason: Reason) {
    if (!this.active) return;
    if (this.value.phase !== "recording") return this.fail(reason);
    this.releaseInput();
    if (owner !== this) return;
    const pending = this.value = { phase: "finishing", reason };
    this.capture?.finish();
    if (this.value === pending) this.changed(pending);
  }

  private ready = () => {
    if (owner !== this || this.value.phase !== "finishing") return;
    const { reason } = this.value;
    this.update({ phase: "ready", reason, complete: reason === "timeout", soundInterrupted: this.soundInterrupted });
  };

  download() { return this.value.phase === "ready" && !!this.capture?.download(); }

  private fail = (reason: Reason) => {
    if (owner === this) this.close({
      phase: "stopped", reason, confirmed: this.confirmedAt !== undefined, soundInterrupted: this.soundInterrupted,
    });
  };

  /** 回を閉じるときは、確定待ちの動画も破棄する。 */
  discard = () => {
    if (this.value.phase !== "discarded") this.close({ phase: "discarded" });
  };

  private close(state: RecordingState) {
    if (owner === this) owner = undefined;
    this.value = state;
    this.releaseInput();
    cleanup(() => this.page.abort());
    this.capture?.discard();
    this.capture = undefined;
    if (this.value === state && !owner) this.changed(state);
  }
}
