import { type AnchorHTMLAttributes, type MouseEvent, useEffect, useState } from "react";
import { scrollWithinPage } from "./page-scroll";

// Only the initial HTML identifies a mutable policy. Back can change the
// pathname before this module runs, without changing the HTTP response.
const policy = typeof document !== "undefined" && document.head.querySelector<HTMLMetaElement>('meta[name="referrer"]');
if (policy) {
  const syncReferrer = () => {
    policy.content = /^\/live(\/|$)/.test(window.location.pathname) ? "no-referrer" : "strict-origin-when-cross-origin";
  };
  // Run before route subscribers can start a lazy import.
  window.addEventListener("popstate", syncReferrer, true);
  syncReferrer();
}

// document.referrer describes only the first navigation, even after a
// client-side transition or history traversal within this document.
let internal = false;
export const navigatedWithinSite = () => internal;

// A persistent control can keep focus across a route change. Do not retain the
// previous page, or take focus back if the reader moved while the next one loaded.
let previousFocus: WeakRef<HTMLElement> | undefined;
export function navigationFocus() {
  const control = previousFocus?.deref();
  return control === document.activeElement ? control : null;
}

function changeLocation(to: string, options?: { replace?: boolean; state?: unknown }) {
  if (window.location.pathname + window.location.search + window.location.hash === to) return false;
  if (options?.replace) {
    window.history.replaceState(options?.state ?? {}, "", to);
  } else {
    window.history.pushState(options?.state ?? {}, "", to);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
  return true;
}

export function navigate(to: string, options?: { replace?: boolean; state?: unknown }): void {
  if (changeLocation(to, options)) window.scrollTo({ top: 0, behavior: "instant" });
}

function fragmentTarget(hash: string) {
  let id = hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* Keep malformed fragments literal. */ }
  return document.getElementById(id);
}

function isPlainClick(e: MouseEvent | globalThis.MouseEvent) {
  return !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

// Store the position on the history entry we are leaving. A link can be
// activated before scrollend, including when Tab has just scrolled it into view.
function saveArticlePosition(article: HTMLElement, articleLink?: string) {
  const articleTop = window.scrollY <= 0 ? "start" : article.getBoundingClientRect().top;
  // Scroll anchoring during header animation can move the article by a
  // fraction of a pixel. Preserve the link for another Back/Forward trip.
  const previous = history.state?.articleTop;
  const samePosition = previous === articleTop ||
    (typeof previous === "number" && typeof articleTop === "number" && Math.abs(previous - articleTop) < 1);
  if (samePosition && (!articleLink || history.state?.articleLink === articleLink)) return;
  try {
    history.replaceState({ ...history.state, articleTop, articleLink }, "");
  } catch { /* The document may already be inactive. */ }
}

// A lazy article can mount after the browser has already tried to restore
// the reading position or follow the fragment in a much shorter placeholder.
// Pass the previous focus on in-page visits or when a control stays mounted.
// Leave the reader alone if they move focus before restoration finishes.
export function restoreArticlePosition(article: HTMLElement | null, focusFrom?: Element | null) {
  if (!article) return;
  const saved = history.state?.articleTop;
  const link = history.state?.articleLink;
  let target: HTMLElement | null = link
    ? Array.from(article.querySelectorAll("a")).find(el => el.getAttribute("href") === link) ?? null
    : null;
  if (!target && window.location.hash) {
    const element = fragmentTarget(window.location.hash);
    if (element && article.contains(element)) target = element;
  } else if (!target && focusFrom) {
    target = article.querySelector("h1");
  }
  // On Back, a header or footer control may still have keyboard focus. Only take
  // it back for the saved link, and never after the reader has moved on.
  const restoreFocus = focusFrom !== undefined || !!link;
  const origin = focusFrom ?? (link ? navigationFocus() : null);
  const canResume = () => {
    const active = document.activeElement;
    // Chrome may focus the URL fragment on Back before our animation frame.
    return active === document.body || active === origin || (!!link && active === article.querySelector(":target"));
  };
  const header = article.closest("main")?.previousElementSibling;
  const headerBottom = () => header?.matches("header") ? header.getBoundingClientRect().bottom : 0;
  let frame: number | undefined;
  if (saved === "start" || (typeof saved === "number" && Number.isFinite(saved))) {
    // Wait for native scroll restoration and account for the sticky header.
    frame = requestAnimationFrame(() => {
      frame = undefined;
      // Ordinary guides restore scroll only. A persistent footer link must
      // not prevent a lazily loaded guide from resuming its saved position.
      if (restoreFocus && !canResume()) return;
      if (saved === "start") window.scrollTo({ top: 0, behavior: "instant" });
      else window.scrollBy({ top: article.getBoundingClientRect().top - saved, behavior: "instant" });
      if (!restoreFocus || !target) return;
      const visibleTop = headerBottom();
      if (link && target instanceof HTMLAnchorElement) {
        // Rotation or text reflow may have moved the link past the saved position.
        const rect = target.getBoundingClientRect();
        if (rect.top < visibleTop || rect.bottom > window.innerHeight) {
          target.scrollIntoView({ block: "center", behavior: "instant" });
          saveArticlePosition(article, link);
        }
        target.focus({ preventScroll: true });
        return;
      }
      const visible = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        if (rect.bottom <= visibleTop || rect.top >= window.innerHeight) return false;
        // A paragraph can be visible even though its first link is hidden.
        const first = el.querySelector("a[href], button");
        return !first || first.getBoundingClientRect().bottom > visibleTop;
      };
      if (visible(target)) target.focus({ preventScroll: true });
      else if (focusFrom) {
        // Resume in the visible text when the saved position is past the title.
        const start = Array.from(article.querySelectorAll<HTMLElement>('[tabindex="-1"]')).find(visible);
        if (start) start.focus({ preventScroll: true });
      }
    });
  } else if (target) {
    if (window.location.hash && (!restoreFocus || canResume())) target.scrollIntoView();
    if (canResume()) target.focus({ preventScroll: true });
  }

  // Keep this in the current history entry only. A new visit starts fresh.
  const path = window.location.pathname;
  let width = window.innerWidth;
  const remember = () => {
    if (frame !== undefined || window.location.pathname !== path) return;
    // Keep the focused link through reflow. Scrolling away at the same
    // width means the new reading position takes precedence instead.
    const resized = width !== window.innerWidth;
    width = window.innerWidth;
    const rect = link && target === document.activeElement ? target?.getBoundingClientRect() : null;
    const keepLink = rect && (resized || (rect.bottom > headerBottom() && rect.top < window.innerHeight));
    saveArticlePosition(article, keepLink ? link : undefined);
  };
  // Record both native and SPA links before the router changes the URL.
  // New tabs, downloads and mail clients do not replace the current page.
  const rememberLink = (event: globalThis.MouseEvent) => {
    if (!isPlainClick(event) || !(event.target instanceof Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
    if (anchor.protocol !== "https:" && anchor.protocol !== "http:") return;
    if (article.contains(anchor)) saveArticlePosition(article, anchor.getAttribute("href") ?? undefined);
    else if (history.state?.articleLink) {
      // A new trip via the header or footer supersedes the previous link.
      history.replaceState({ ...history.state, articleLink: undefined }, "");
    }
  };
  if (article.hasAttribute("data-restore-links")) document.addEventListener("click", rememberLink, true);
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
    document.removeEventListener("click", rememberLink, true);
  };
}

export function restoreArticleHistory(article: HTMLElement | null, focusFrom: Element | null) {
  if (!article) return;
  let current = location.href;
  const path = location.pathname.replace(/\/$/, "");
  let cleanup = restoreArticlePosition(article, focusFrom);

  // Back and Forward between fragments reuse the mounted article.
  const revisit = () => {
    if (location.pathname.replace(/\/$/, "") !== path || location.href === current) return;
    current = location.href;
    cleanup?.();
    cleanup = restoreArticlePosition(article, document.activeElement);
  };
  window.addEventListener("popstate", revisit);
  return () => {
    window.removeEventListener("popstate", revisit);
    cleanup?.();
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
      const active = document.activeElement;
      previousFocus = active instanceof HTMLElement && active !== document.body ? new WeakRef(active) : undefined;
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
    onClick?.(e);
    if (!isPlainClick(e)) return;
    const anchor = e.currentTarget;
    if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download") || anchor.origin !== location.origin) return;
    const samePage = anchor.pathname === location.pathname && anchor.search === location.search;
    const target = samePage && anchor.hash ? fragmentTarget(anchor.hash) : null;
    if (samePage && anchor.hash && !target) return;
    e.preventDefault();
    onNavigate?.();
    if (samePage) {
      // Repeat clicks still scroll, without duplicating the history entry.
      changeLocation(anchor.pathname + anchor.search + anchor.hash, { state: navigationState });
      target?.focus({ preventScroll: true });
      scrollWithinPage(target);
      return;
    }
    navigate(to, { state: navigationState });
  };

  return <a href={to} onClick={handleClick} {...rest} />;
}
