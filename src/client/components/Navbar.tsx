import { useEffect, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { Wordmark } from "./Wordmark";

interface NavbarProps {
  user: AuthUser | null;
  onUserChange: (u: AuthUser | null) => void;
}

export function Navbar({ user, onUserChange }: NavbarProps) {
  const [scrolled, setScrolled] = useState(false);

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
    await api.logout().catch(() => undefined);
    onUserChange(null);
    navigate("/");
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#D6D3C7] bg-[#F7F6F0]/95 backdrop-blur-sm">
      <div
        className={`mx-auto flex max-w-5xl items-center justify-between px-5 transition-[height] duration-200 min-[20rem]:whitespace-nowrap max-[22.5rem]:px-3 sm:px-6 ${
          scrolled ? "h-13" : "h-20"
        }`}
      >
        <Link
          to="/"
          aria-label="打鍵部（だけんぶ）"
          className="inline-flex items-center gap-2.5 leading-none text-[#202622] transition hover:text-[#176448]"
        >
          <Wordmark scrolled={scrolled} />
        </Link>

        <nav className="flex items-center gap-5 text-sm max-[22.5rem]:gap-2 max-[22.5rem]:text-xs">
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
                onClick={() => void handleLogout()}
                className="text-xs font-medium text-[#58605A] hover:text-[#202622] cursor-pointer"
              >
                ログアウト
              </button>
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
