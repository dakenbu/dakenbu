import { type AnchorHTMLAttributes, type MouseEvent, useEffect, useState } from "react";

export function navigate(to: string, options?: { replace?: boolean; state?: unknown }): void {
  if (window.location.pathname + window.location.search === to) return;
  if (options?.replace) {
    window.history.replaceState(options?.state ?? {}, "", to);
  } else {
    window.history.pushState(options?.state ?? {}, "", to);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo({ top: 0, behavior: "instant" });
}

export function useLocation(): { pathname: string; search: string } {
  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    const onPop = () =>
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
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
}

export function Link({ to, navigationState, onClick, ...rest }: LinkProps) {
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (onClick) onClick(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    navigate(to, { state: navigationState });
  };

  return <a href={to} onClick={handleClick} {...rest} />;
}
