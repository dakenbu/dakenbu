import { useEffect, useState } from "react";
import type { AuthUser } from "../shared/types";
import { Navbar } from "./components/Navbar";
import { api } from "./lib/api";
import { navigate, useLocationPath } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { DemoPage } from "./pages/DemoPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { RoomAdminPage } from "./pages/RoomAdminPage";
import { RoomPlayPage } from "./pages/RoomPlayPage";
import { RoomRankingPage } from "./pages/RoomRankingPage";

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

  const renderPage = () => {
    if (path === "/" || path === "") {
      return <HomePage user={user} />;
    }

    if (path === "/demo") {
      return <DemoPage />;
    }

    if (path === "/login") {
      if (authLoaded && user) {
        navigate("/dashboard");
        return null;
      }
      return <LoginPage googleEnabled={googleEnabled} onAuthSuccess={(u) => setUser(u)} />;
    }

    if (path === "/dashboard") {
      if (!authLoaded) return <div className="p-12 text-center text-sm text-slate-400">認証確認中...</div>;
      if (!user) {
        navigate("/login");
        return null;
      }
      return <DashboardPage user={user} />;
    }

    const adminRoomMatch = path.match(/^\/dashboard\/rooms\/([^/]+)$/);
    if (adminRoomMatch) {
      if (!authLoaded) return <div className="p-12 text-center text-sm text-slate-400">認証確認中...</div>;
      if (!user) {
        navigate("/login");
        return null;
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
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-3xl font-black text-white">404</h1>
        <p className="mt-2 text-sm text-slate-400">お探しのページが見つかりませんでした。</p>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Navbar user={user} onUserChange={setUser} />
      <main>{renderPage()}</main>
    </div>
  );
}
