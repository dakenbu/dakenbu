import { useEffect, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";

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
        className={`mx-auto flex max-w-5xl items-center justify-between px-5 transition-[height] duration-200 sm:px-6 ${
          scrolled ? "h-13" : "h-20"
        }`}
      >
        <Link
          to="/"
          aria-label="打鍵部（だけんぶ）"
          className="inline-flex items-center gap-2.5 leading-none text-[#202622] transition hover:text-[#176448]"
        >
          <img
            src="/icon-512.png"
            alt=""
            className={`shrink-0 rounded-[4px] transition-all duration-200 ${
              scrolled ? "h-[20px] w-[20px]" : "h-[24px] w-[24px] sm:h-[30px] sm:w-[30px]"
            }`}
          />
          <span className="relative inline-flex items-center">
            <span
              className={`pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 whitespace-nowrap pb-1 pl-[0.3em] text-[10px] font-bold leading-none tracking-[0.32em] text-[#58605A] transition-opacity duration-200 sm:text-[11px] ${
                scrolled ? "opacity-0" : "opacity-100"
              }`}
            >
              だけんぶ
            </span>
            <span
              className={`pl-[0.12em] font-black leading-none tracking-[0.12em] transition-all duration-200 ${
                scrolled ? "text-xl" : "text-2xl sm:text-3xl"
              }`}
            >
              打鍵部
            </span>
          </span>
        </Link>

        <nav className="flex items-center gap-5 text-sm">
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
