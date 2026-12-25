const duration = 240;
let cancel: (() => void) | undefined;

// Only explicit trips within the current page animate. Scroll restoration,
// direct visits and positioning the typing board must stay immediate.
export function scrollWithinPage(target: HTMLElement | null) {
  cancel?.();
  const start = window.scrollY;
  const margin = target ? parseFloat(getComputedStyle(target).scrollMarginTop) || 0 : 0;
  // The sticky header shrinks during the trip, moving the section with it.
  const destination = () => {
    if (!target) return 0;
    const top = window.scrollY + target.getBoundingClientRect().top - margin;
    const root = document.documentElement;
    return Math.max(0, Math.min(top, root.scrollHeight - root.clientHeight));
  };
  const end = destination();
  if (Math.abs(end - start) < 2 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    window.scrollTo({ top: end, behavior: "instant" });
    return;
  }

  const events = new AbortController();
  const began = performance.now();
  let frame = requestAnimationFrame(step);
  function stop() {
    cancelAnimationFrame(frame);
    events.abort();
    cancel = undefined;
  }
  function step(now: number) {
    if (target && !target.isConnected) return stop();
    const t = Math.max(0, Math.min(1, (now - began) / duration));
    const eased = t * t * (3 - 2 * t);
    window.scrollTo({ top: start + (destination() - start) * eased, behavior: "instant" });
    if (t < 1) frame = requestAnimationFrame(step);
    else stop();
  }
  cancel = stop;
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown", "popstate", "pagehide"]) {
    window.addEventListener(event, stop, { capture: true, passive: true, signal: events.signal });
  }
}
