import { useEffect, useState } from "react";
import type { AuthUser } from "../shared/types";
import { Footer } from "./components/Footer";
import { Navbar } from "./components/Navbar";
import { api } from "./lib/api";
import { navigate, useLocationPath } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { RoomAdminPage } from "./pages/RoomAdminPage";
import { RoomPlayPage } from "./pages/RoomPlayPage";
import { RoomRankingPage } from "./pages/RoomRankingPage";
import { TermsPage } from "./pages/TermsPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";

export function App() {
  const path = useLocationPath();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [authLoaded, setAuthLoaded] = useState(false);

  useEffect(() => {
    void api
      .getMe()
      .then((res) => {
        setUser(res.user);
        setGoogleEnabled(res.googleEnabled);
      })
      .catch(() => undefined)
      .finally(() => setAuthLoaded(true));
  }, []);

  useEffect(() => {
    if (path === "/" || path === "" || path === "/demo") {
      document.title = "打鍵部 — チームでタイピングの週間番付をつける";
    } else if (path === "/login") {
      document.title = "ログイン・新規登録 | 打鍵部";
    } else if (path === "/verify-email") {
      document.title = "メールアドレスの確認 | 打鍵部";
    } else if (path === "/dashboard") {
      document.title = "管理画面 | 打鍵部";
    } else if (/^\/dashboard\/rooms\/[^/]+$/.test(path)) {
      document.title = "ルーム設定 | 打鍵部";
    } else if (/^\/r\/[^/]+\/ranking$/.test(path)) {
      document.title = "週間番付表 | 打鍵部";
    } else if (/^\/r\/[^/]+$/.test(path)) {
      document.title = "ルームプレイ | 打鍵部";
    } else if (path === "/terms") {
      document.title = "利用規約 | 打鍵部";
    } else if (path === "/privacy") {
      document.title = "プライバシーポリシー | 打鍵部";
    } else {
      document.title = "ページが見つかりません | 打鍵部";
    }
  }, [path]);

  // Perform auth route redirects inside useEffect (never synchronously during render)
  useEffect(() => {
    if (!authLoaded) return;
    const isProtected = path === "/dashboard" || /^\/dashboard\/rooms\/[^/]+$/.test(path);
    if (isProtected && !user) {
      navigate("/login");
    } else if (path === "/login" && user) {
      navigate("/dashboard");
    }
  }, [authLoaded, path, user]);

  const renderPage = () => {
    if (path === "/" || path === "" || path === "/demo") {
      return <HomePage user={user} />;
    }

    if (path === "/terms") {
      return <TermsPage />;
    }

    if (path === "/privacy") {
      return <PrivacyPage />;
    }

    if (path === "/login") {
      if (authLoaded && user) return null;
      return <LoginPage googleEnabled={googleEnabled} onAuthSuccess={(u) => setUser(u)} />;
    }

    if (path === "/verify-email") {
      return <VerifyEmailPage onAuthSuccess={(u) => setUser(u)} />;
    }

    if (path === "/dashboard") {
      if (!authLoaded || !user) {
        return <div className="p-12 text-center text-sm text-[#7E857F]">認証確認中…</div>;
      }
      return <DashboardPage user={user} onAccountDeleted={() => setUser(null)} />;
    }

    const adminRoomMatch = path.match(/^\/dashboard\/rooms\/([^/]+)$/);
    if (adminRoomMatch) {
      if (!authLoaded || !user) {
        return <div className="p-12 text-center text-sm text-[#7E857F]">認証確認中…</div>;
      }
      return <RoomAdminPage roomId={adminRoomMatch[1]} />;
    }

    const rankingMatch = path.match(/^\/r\/([^/]+)\/ranking$/);
    if (rankingMatch) {
      return <RoomRankingPage slug={rankingMatch[1]} />;
    }

    const playMatch = path.match(/^\/r\/([^/]+)$/);
    if (playMatch) {
      return <RoomPlayPage slug={playMatch[1]} />;
    }

    return (
      <div className="mx-auto max-w-md px-5 py-20 text-center">
        <h1 className="font-mono text-3xl font-bold text-[#202622]">404</h1>
        <p className="mt-2 text-sm text-[#58605A]">ページが見つかりませんでした。</p>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#F7F6F0] text-[#202622]">
      <Navbar user={user} onUserChange={setUser} />
      <main className="flex-1">{renderPage()}</main>
      <Footer />
    </div>
  );
}
