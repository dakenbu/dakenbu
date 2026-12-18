// Follow line changes without restarting the animation for every phrase on the same line.
export function passageScroller(container: HTMLElement) {
  let frame: number | undefined;
  let target = 0;

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  function follow(offsetTop: number, animate: boolean) {
    const lineHeight = parseFloat(getComputedStyle(container).lineHeight);
    const line = Math.floor(offsetTop / lineHeight);
    const top = Math.min(Math.max(0, line - 1) * lineHeight, container.scrollHeight - container.clientHeight);
    if (animate && frame !== undefined && target === top) return;

    stop();
    target = top;
    const start = container.scrollTop;
    if (start === top) return;
    if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      container.scrollTop = top;
      return;
    }

    // Shorten the catch-up if typing has already advanced another line.
    const duration = Math.abs(top - start) > lineHeight ? 180 : 340;
    const startTime = performance.now();
    function step(now: number) {
      const t = Math.max(0, Math.min(1, (now - startTime) / duration));
      const eased = t * t * (3 - 2 * t);
      container.scrollTop = start + (top - start) * eased;
      frame = t < 1 ? requestAnimationFrame(step) : undefined;
    }
    frame = requestAnimationFrame(step);
  }

  return { follow, stop };
}
