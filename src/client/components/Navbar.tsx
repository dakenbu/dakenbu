import type { AuthUser } from "../../shared/types";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";

interface NavbarProps {
  user: AuthUser | null;
  onUserChange: (u: AuthUser | null) => void;
}

export function Navbar({ user, onUserChange }: NavbarProps) {
  const handleLogout = async () => {
    await api.logout().catch(() => undefined);
    onUserChange(null);
    navigate("/");
  };

  return (
    <header className="border-b border-[#D6D3C7] bg-[#F7F6F0]">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5 sm:px-6">
        <Link
          to="/"
          className="text-xl font-black tracking-[0.08em] text-[#202622] transition hover:text-[#176448]"
        >
          打鍵部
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
                className="rounded-sm bg-[#176448] px-3.5 py-1.5 text-sm font-bold text-[#F7F6F0] transition hover:bg-[#114D37]"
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
