import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { Wordmark } from "./Wordmark";

interface NavbarProps {
  user: AuthUser | null;
  onLogout: () => void;
  home?: { focused: boolean; reset: () => void };
}

export function Navbar({ user, onLogout, home }: NavbarProps) {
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
    navigate("/");
  };

  return (
    <header className={`sticky top-0 z-30 border-b border-rule ${home ? "bg-paper" : "bg-paper/95 backdrop-blur-sm"}`}>
      {logout === "failed" && user && <p role="alert" className="px-4 py-2 text-center text-sm text-shu">
        ログアウトを確認できませんでした。ログイン状態が続いている可能性があります。少し待って、もう一度ログアウトしてください。
      </p>}
      <div
        className={`mx-auto flex max-w-5xl items-center justify-between px-5 transition-[height] duration-200 min-[20rem]:whitespace-nowrap max-[22.5rem]:px-3 sm:px-6 ${
          scrolled ? "h-13" : "h-20"
        }`}
      >
        <Link
          to="/"
          onNavigate={home?.reset}
          aria-label="打鍵部（だけんぶ）"
          className="inline-flex items-center gap-2.5 leading-none text-[#202622] transition hover:text-[#176448]"
        >
          <Wordmark scrolled={scrolled} />
        </Link>

        <nav className={`flex items-center max-[22.5rem]:gap-2 max-[22.5rem]:text-xs ${
          home ? "gap-3 text-xs sm:gap-5 sm:text-sm" : "gap-5 text-sm"
        }`}>
          {home && !home.focused && <Link to="#how-to" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 font-bold text-pine underline-offset-4 hover:underline">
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
          ) : home ? (
            <>
              {!home.focused && <Link to="#room-guide" className="inline-flex min-h-11 items-center gap-1 font-bold text-pine underline-offset-4 hover:underline">
                仲間と使う <span aria-hidden="true" className="max-[25rem]:hidden">↓</span>
              </Link>}
              <Link to="/login" className="inline-flex min-h-11 items-center font-bold text-pine underline-offset-4 hover:underline">
                ログイン
              </Link>
            </>
          ) : (
            <>
              <Link
                to="/login"
                className="font-medium text-[#58605A] transition hover:text-[#202622]"
              >
                ログイン
              </Link>
              <Link
                to="/login?mode=register"
                className="btn-keycap px-3.5 py-1.5 text-xs font-bold"
              >
                ルームを作る
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
