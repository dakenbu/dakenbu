import { Keyboard, LayoutDashboard, LogOut, Sparkles } from "lucide-react";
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
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-400 text-slate-950 shadow-md shadow-indigo-500/20">
            <Keyboard className="h-4.5 w-4.5 stroke-[2.4]" />
          </div>
          <span className="text-lg font-extrabold tracking-tight text-white">
            打鍵<span className="text-indigo-400">部</span>
          </span>
          <span className="hidden rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-indigo-300 sm:inline-block">
            dakenbu
          </span>
        </Link>

        <nav className="flex items-center gap-2 sm:gap-3">
          <Link
            to="/demo"
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-300 transition hover:bg-slate-800/70 hover:text-white"
          >
            <Sparkles className="h-4 w-4 text-cyan-400" />
            <span>お試しプレイ</span>
          </Link>

          {user ? (
            <>
              <Link
                to="/dashboard"
                className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-indigo-500"
              >
                <LayoutDashboard className="h-4 w-4" />
                <span>管理画面</span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                title={`${user.name} (${user.email}) からログアウト`}
                className="flex items-center gap-1 rounded-lg border border-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">ログアウト</span>
              </button>
            </>
          ) : (
            <Link
              to="/login"
              className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:bg-indigo-500"
            >
              管理者ログイン
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
