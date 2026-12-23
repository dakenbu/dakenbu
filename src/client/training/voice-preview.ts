// Several samples start speaking within 30 ms. Give a cold output a short
// head start on its own clock, overlapping the download and decode.
const OUTPUT_LEAD_SECONDS = 0.25;
const CLOCK_GRACE_MS = 100;
export const PREVIEW_TIMEOUT_MS = 5000;

export function createVoicePreview(src: string) {
  // iOS treats Web Audio and media elements differently in silent mode.
  // Keep the same playback path as the spoken cues, including on desktop-mode iPad.
  const agent = globalThis.navigator?.userAgent ?? "";
  if (/iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1)) return;

  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    // Keep the media element path on browsers without usable Web Audio.
    return;
  }

  const controller = new AbortController();
  let buffer: AudioBuffer | undefined;
  let source: AudioBufferSourceNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onLoading: ((loading: boolean) => void) | undefined;

  function finishLoading() {
    clearTimeout(timer);
    timer = undefined;
    onLoading?.(false);
    onLoading = undefined;
  }

  function stopSource() {
    if (!source) return;
    source.onended = null;
    try { source.stop(); } catch { /* A lost device must not prevent cleanup. */ }
    source = undefined;
  }

  function stop() {
    controller.abort();
    finishLoading();
    stopSource();
    void ctx.close().catch(() => {});
  }

  async function download() {
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok) throw new Error("Voice preview unavailable");
    return response.arrayBuffer();
  }

  function play(onError: (reason: "audio" | "download") => void, loading?: (busy: boolean) => void) {
    if (timer !== undefined || controller.signal.aborted) return;
    stopSource();
    const clickedAt = performance.now();
    const loadBy = clickedAt + PREVIEW_TIMEOUT_MS;
    function failed(reason: "audio" | "download") {
      if (controller.signal.aborted) return;
      stop();
      onError(reason);
    }

    let received = !!buffer;
    async function load() {
      // Network errors can arrive before resume() settles.
      const bytes = await download().catch(() => failed("download"));
      if (!bytes || controller.signal.aborted) return;
      if (performance.now() >= loadBy) return failed("download");
      received = true;
      return ctx.decodeAudioData(bytes);
    }

    function waitForStart(at: number) {
      clearTimeout(timer);
      // A sample ready just before the timeout still needs a render block
      // after its scheduled start, even with a coarse audio clock.
      const leadMs = Math.max(0, at - ctx.currentTime) * 1000;
      const renderBy = Math.max(loadBy, performance.now() + leadMs + CLOCK_GRACE_MS);
      function check() {
        if (controller.signal.aborted) return;
        const left = at - ctx.currentTime;
        if (left < 0) return finishLoading();
        // Scheduling can succeed while a "running" output's clock is frozen.
        const now = performance.now();
        if (now >= renderBy) return failed("audio");
        if (!onLoading && loading && now - clickedAt >= CLOCK_GRACE_MS) {
          onLoading = loading;
          onLoading(true);
        }
        const nextCheck = Math.max(32, left * 1000);
        timer = setTimeout(check, Math.ceil(Math.min(renderBy - now, nextCheck)));
      }
      check();
    }

    onLoading = buffer && ctx.state === "running" ? undefined : loading;
    onLoading?.(true);
    timer = setTimeout(() => failed(!received && ctx.state === "running" ? "download" : "audio"), PREVIEW_TIMEOUT_MS);

    async function start() {
      // Resume during the button gesture, before waiting for the network.
      const cold = ctx.state !== "running";
      // A running context only needs the lead once, measured from its own time zero.
      const readyAt = cold ? ctx.currentTime + OUTPUT_LEAD_SECONDS : OUTPUT_LEAD_SECONDS;
      const resumed = cold ? ctx.resume() : undefined;
      const [, decoded] = await Promise.all([resumed, buffer ?? load()]);
      if (!decoded || controller.signal.aborted) return;
      if (ctx.state !== "running" || performance.now() >= loadBy) return failed("audio");
      buffer = decoded;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      node.onended = () => { if (source === node) source = undefined; };
      const scheduledAt = Math.max(ctx.currentTime, readyAt);
      node.start(scheduledAt, 0);
      source = node;
      waitForStart(scheduledAt);
    }
    void start().catch(() => failed("audio"));
  }

  return { src, play, stop };
}
