const MAX_BYTES = 96 * 1024 * 1024;
const STOP_WAIT = 5000;

export type CaptureFailure = "recorder" | "too-large" | "finalize-timeout" | "empty" | "format";

export function cleanup(action: () => void) {
  try { action(); } catch { /* ほかの資源も必ず解放する */ }
}

/** 列挙の一つが失敗しても、取得済みの分とほかの方法で見つかる分を止める。 */
export function stopTracks(stream: MediaStream, known: MediaStreamTrack[] = []) {
  const tracks = new Set(known);
  for (const get of ["getTracks", "getVideoTracks", "getAudioTracks"] as const) {
    cleanup(() => stream[get]().forEach(track => tracks.add(track)));
  }
  for (const track of tracks) {
    try { track.stop(); } catch {
      cleanup(() => { if (track.readyState !== "ended") track.stop(); });
    }
  }
}

function extension(type: string) {
  switch (type.split(";", 1)[0].trim().toLowerCase()) {
    case "video/mp4": return "mp4";
    case "video/webm": return "webm";
    default: return null;
  }
}

function matchesFormat(part: Blob, ext: string) {
  return !part.type || extension(part.type) === ext;
}

/** 1回の録画器と、その動画だけを所有する。共有元は受け取らない。 */
export class RecordingCapture {
  private recorder?: MediaRecorder;
  private tracks: MediaStreamTrack[] = [];
  private parts: Blob[] = [];
  private bytes = 0;
  private type = "";
  private stopBy = 0;
  private timer?: number;
  private url?: string;

  constructor(
    private readonly fail: (reason: CaptureFailure) => void,
    private readonly ready: () => void,
  ) {}

  start(canvas: HTMLCanvasElement, mimeType: string, audio: MediaStreamTrack | undefined, check: () => boolean) {
    const stream = canvas.captureStream(30);
    try {
      this.tracks = stream.getTracks();
    } catch (error) {
      stopTracks(stream);
      throw error;
    }
    if (this.tracks.length !== 1 || this.tracks[0].kind !== "video") throw new Error();
    // 音声トラックは準備した側で解放する。収録中は構成を変えない。
    if (audio) stream.addTrack(audio);
    const recorder = this.recorder = new MediaRecorder(stream, { mimeType });
    recorder.onerror = () => {
      if (this.recorder === recorder) this.fail("recorder");
    };
    const current = () => this.recorder === recorder && !this.expired();
    let startReceived = false;
    const validFormat = (part?: Blob) => {
      const ext = extension(this.type);
      return ext && (part ? matchesFormat(part, ext) : this.parts.every(item => matchesFormat(item, ext)));
    };
    recorder.onstart = () => {
      if (!current()) return;
      this.type = recorder.mimeType;
      startReceived = true;
      if (!validFormat()) return this.fail("format");
      if (!this.stopBy) check();
    };
    recorder.ondataavailable = ({ data }) => {
      if (!current()) return;
      if (data.size) {
        if (data.size > MAX_BYTES - this.bytes) return this.fail("too-large");
        if (data.type && !extension(data.type)) return this.fail("format");
        this.bytes += data.size;
        this.parts.push(data);
        if (startReceived && !validFormat(data)) return this.fail("format");
      }
      // 照合で stop() が最終分を同期通知しても、この通知の後に並べる。空でも期限は照合する。
      if (!this.stopBy) check();
    };
    recorder.onstop = () => {
      if (!current()) return;
      // 停止要求のない終了は、練習期限と重なっても録画器の異常を優先する。
      if (!this.stopBy) return this.fail("recorder");
      this.detach();
      if (!this.bytes) return this.fail("empty");
      if (!validFormat()) return this.fail("format");
      try {
        const blob = new Blob(this.parts, { type: this.type });
        this.parts = [];
        this.url = URL.createObjectURL(blob);
        this.ready();
      } catch {
        this.fail("recorder");
      }
    };
    if (!check()) {
      this.discard();
      return false;
    }
    recorder.start(1000);
    if (this.recorder !== recorder) return false;
    if (!startReceived) this.type = recorder.mimeType;
    return true;
  }

  expired() {
    if (!this.recorder || !this.stopBy || performance.now() <= this.stopBy) return false;
    this.fail("finalize-timeout");
    return true;
  }

  /** stop の通知までは最終 dataavailable を受け付ける。 */
  finish() {
    if (!this.recorder || this.stopBy) return;
    this.stopBy = performance.now() + STOP_WAIT;
    const check = () => {
      if (this.recorder && !this.expired()) {
        this.timer = window.setTimeout(check, Math.max(1, Math.ceil(this.stopBy - performance.now())));
      }
    };
    try {
      this.recorder.stop();
      check();
    } catch {
      this.fail("recorder");
    } finally {
      this.releaseTracks();
    }
  }

  private releaseTracks() {
    for (const track of this.tracks.splice(0)) cleanup(() => track.stop());
  }

  private detach() {
    const recorder = this.recorder;
    this.recorder = undefined;
    cleanup(() => window.clearTimeout(this.timer));
    if (!recorder) return;
    for (const handler of ["onstart", "ondataavailable", "onstop", "onerror"] as const) {
      cleanup(() => { recorder[handler] = null; });
    }
  }

  /** true はダウンロード要求を出したことだけを表す。動画は再試行のため残す。 */
  download(): boolean {
    const ext = extension(this.type);
    if (!this.url || !ext) return false;
    try {
      const link = document.createElement("a");
      link.href = this.url;
      link.download = `dakenbu-typing.${ext}`;
      link.click();
      return true;
    } catch {
      return false;
    }
  }

  discard() {
    const { recorder, url } = this;
    this.detach();
    this.url = undefined;
    this.parts = [];
    if (recorder && !this.stopBy) {
      let inactive = false;
      cleanup(() => { inactive = recorder.state === "inactive"; });
      if (!inactive) cleanup(() => recorder.stop());
    }
    this.releaseTracks();
    if (url) cleanup(() => URL.revokeObjectURL(url));
  }
}
