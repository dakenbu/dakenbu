import { type AnchorHTMLAttributes, type MouseEvent, useEffect, useState } from "react";

// document.referrer describes only the first navigation, even after a
// client-side transition or history traversal within this document.
let internal = false;
export const navigatedWithinSite = () => internal;

export function navigate(to: string, options?: { replace?: boolean; state?: unknown }): void {
  if (window.location.pathname + window.location.search + window.location.hash === to) return;
  if (options?.replace) {
    window.history.replaceState(options?.state ?? {}, "", to);
  } else {
    window.history.pushState(options?.state ?? {}, "", to);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo({ top: 0, behavior: "instant" });
}

// A lazy article can mount after the browser has already tried to restore
// the reading position or follow the fragment in a much shorter placeholder.
export function restoreArticlePosition(article: HTMLElement | null) {
  if (!article) return;
  const saved = history.state?.articleTop;
  let frame: number | undefined;
  if (typeof saved === "number" && Number.isFinite(saved)) {
    // Wait until native fragment navigation has finished. Use the article as
    // the reference because the sticky header shrinks after scrolling.
    frame = requestAnimationFrame(() => {
      window.scrollBy({ top: article.getBoundingClientRect().top - saved, behavior: "instant" });
    });
  } else if (window.location.hash) {
    let id = window.location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* Keep malformed fragments literal. */ }
    const target = document.getElementById(id);
    if (target && article.contains(target)) {
      target.scrollIntoView();
      // Start Tab navigation here unless the reader has already focused something else.
      if (document.activeElement === document.body) target.focus({ preventScroll: true });
    }
  }

  // Keep this in the current history entry only. A new visit starts fresh.
  const path = window.location.pathname;
  const remember = () => {
    if (window.location.pathname !== path) return;
    const articleTop = article.getBoundingClientRect().top;
    if (history.state?.articleTop === articleTop) return;
    try {
      history.replaceState({ ...history.state, articleTop }, "");
    } catch { /* The document may already be inactive. */ }
  };
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(remember, 150);
  };
  if ("onscrollend" in document) document.addEventListener("scrollend", remember);
  else window.addEventListener("scroll", schedule, { passive: true });
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    window.removeEventListener("scroll", schedule);
    document.removeEventListener("scrollend", remember);
  };
}

export function useLocation(): { pathname: string; search: string } {
  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    let path = window.location.pathname;
    const onPop = () => {
      // A startup event or query cleanup on the landing page is not a visit
      // from another page. The document referrer is still authoritative.
      if (window.location.pathname !== path) internal = true;
      path = window.location.pathname;
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return loc;
}

export function useLocationPath(): string {
  return useLocation().pathname;
}

interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
  navigationState?: unknown;
  onNavigate?: () => void;
}

export function Link({ to, navigationState, onClick, onNavigate, ...rest }: LinkProps) {
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (onClick) onClick(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onNavigate?.();
    navigate(to, { state: navigationState });
  };

  return <a href={to} onClick={handleClick} {...rest} />;
}
