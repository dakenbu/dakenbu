import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { Wordmark } from "./Wordmark";

interface NavbarProps {
  user: AuthUser | null;
  onLogout: () => void;
  temporaryRoom?: boolean;
  tournament?: boolean;
  home?: { focused: boolean; reset: () => void };
}

export function Navbar({ user, onLogout, home, temporaryRoom, tournament }: NavbarProps) {
  const [scrolled, setScrolled] = useState(false);
  const [logout, setLogout] = useState<"idle" | "pending" | "failed">("idle");
  const pending = useRef<AbortController | null>(null);

  // A different tab can sign out while this tab still awaits its response.
  // Clear the notice before painting the next account, even on a quick login.
  useLayoutEffect(() => {
    setLogout("idle");
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [user?.id]);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      // Hysteresis dead-band (12px..60px = 48px > 28px header delta) prevents sticky-height oscillation
      setScrolled((prev) => (prev ? y > 12 : y > 60));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const handleLogout = async () => {
    if (!user || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setLogout("pending");
    try {
      await api.logout(request.signal);
    } catch {
      if (!request.signal.aborted) setLogout("failed");
      return;
    } finally {
      if (pending.current === request) pending.current = null;
    }
    if (request.signal.aborted) return;
    setLogout("idle");
    onLogout();
    // The tournament tab holds the input grant for an in-progress turn.
    // Reauthentication must not discard or transfer it.
    if (tournament) window.dispatchEvent(new Event("dakenbu-logout"));
    else navigate("/");
  };

  return (
    <header className={`sticky top-0 z-30 border-b border-rule ${home ? "bg-paper" : "bg-paper/95 backdrop-blur-sm"}`}>
      {logout === "failed" && user && <p role="alert" className="px-4 py-2 text-center text-sm text-shu">
        ログアウトを確認できませんでした。ログイン状態が続いている可能性があります。少し待って、もう一度ログアウトしてください。
      </p>}
      <div
        className={`mx-auto flex max-w-5xl flex-wrap content-center items-center justify-between gap-x-[6px] whitespace-nowrap px-[min(1.25rem,6vw)] transition-[min-height] duration-200 motion-reduce:transition-none max-[22.5rem]:px-[10px] sm:px-6 ${
          scrolled ? "min-h-[52px]" : "min-h-[80px]"
        }`}
      >
        <Link
          to="/"
          onNavigate={home?.reset}
          aria-label="打鍵部（だけんぶ）"
          className={`inline-flex shrink-0 items-center gap-2.5 leading-none text-ink transition hover:text-pine ${scrolled ? "py-[6px]" : "py-[20px]"}`}
        >
          <Wordmark scrolled={scrolled} />
        </Link>

        <nav aria-label="メイン" className={`my-[4px] ml-auto flex max-w-full flex-wrap items-center justify-end gap-y-1 max-[22.5rem]:gap-x-[8px] max-[22.5rem]:text-xs ${
          home ? "gap-x-[12px] text-xs sm:gap-x-5 sm:text-sm" : "gap-x-[20px] text-sm"
        }`}>
          {home && !home.focused && <Link to="#how-to" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 font-bold text-pine underline-offset-4 hover:underline">
            使い方 <span aria-hidden="true" className="max-[25rem]:hidden">↓</span>
          </Link>}
          {user ? (
            <>
              <Link
                to="/dashboard"
                className="font-bold text-[#176448] underline-offset-4 hover:underline"
              >
                管理画面
              </Link>
              <button
                type="button"
                aria-label="ログアウト"
                aria-busy={logout === "pending"}
                disabled={logout === "pending"}
                onClick={() => void handleLogout()}
                className="text-xs font-medium text-[#58605A] hover:text-[#202622] cursor-pointer disabled:cursor-wait"
              >
                {logout === "pending" ? "処理中…" : "ログアウト"}
              </button>
            </>
          ) : tournament ? (
            <a href="/login?next=tournament" target="_blank" rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center font-bold text-pine underline-offset-4 hover:underline">
              ログイン<span className="sr-only">（別のタブ）</span>
            </a>
          ) : home ? (
            <>
              {!home.focused && <Link to="#room-guide" className="inline-flex min-h-[44px] items-center gap-1 font-bold text-pine underline-offset-4 hover:underline">
                仲間と使う <span aria-hidden="true" className="max-[25rem]:hidden">↓</span>
              </Link>}
              <Link to="/login" className="inline-flex min-h-[44px] items-center font-bold text-pine underline-offset-4 hover:underline">
                ログイン
              </Link>
            </>
          ) : (
            <>
              <Link
                to="/login"
                className="inline-flex min-h-[44px] items-center font-medium text-ink-muted transition hover:text-ink"
              >
                ログイン
              </Link>
              <Link
                to="/login?mode=register"
                className="btn-keycap min-h-[44px] px-[14px] py-[6px] text-xs font-bold max-[24rem]:px-[6px]"
              >
                {temporaryRoom ? "通常ルームを作る" : "ルームを作る"}
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
