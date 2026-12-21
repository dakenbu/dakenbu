import { lazy, Suspense, useEffect, useState } from "react";
import { isTrainingPath, trainingTitle } from "../shared/training-page";
import type { AuthUser } from "../shared/types";
import { Footer } from "./components/Footer";
import { Navbar } from "./components/Navbar";
import { api } from "./lib/api";
import { challengeForPath, legacyChallengeRedirect } from "./lib/challenges";
import { navigate, useLocationPath } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { GoogleChatGuidePage } from "./pages/GoogleChatGuidePage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { RankingApiPage } from "./pages/RankingApiPage";
import { RoomAdminPage } from "./pages/RoomAdminPage";
import { RoomGuidePage, roomGuidePath, roomGuideTitle } from "./pages/RoomGuidePage";
import { RoomIntroPage, roomIntroTitle } from "./pages/RoomIntroPage";
import { RoomPlayPage } from "./pages/RoomPlayPage";
import { RoomRankingPage } from "./pages/RoomRankingPage";
import { TeamsGuidePage } from "./pages/TeamsGuidePage";
import { TermsPage } from "./pages/TermsPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";
import { practiceRoute } from "./practice/routes";

const PracticePage = lazy(() => import("./practice/PracticePage"));
const TrainingPage = lazy(() => import("./training/TrainingPage"));
const RoomLivePage = lazy(() => import("./live/RoomLivePage"));
const TemporaryStart = lazy(() => import("./live/TemporaryRoom"));
const ChallengePage = lazy(() => import("./pages/ChallengePage"));

export function App() {
  const path = useLocationPath();
  const redirectTarget = legacyChallengeRedirect(path);

  useEffect(() => {
    if (redirectTarget) {
      navigate(redirectTarget, { replace: true });
    }
  }, [redirectTarget]);

  if (redirectTarget) {
    return null;
  }

  const topic = challengeForPath(path);
  if (topic) {
    return (
      <Suspense fallback={<p className="p-10 text-center text-ink-muted">お題を読み込み中…</p>}>
        <ChallengePage key={topic} topic={topic} />
      </Suspense>
    );
  }
  return <Site path={path} />;
}

function Site({ path }: { path: string }) {
  const practice = practiceRoute(path);
  const isRoomIntro = path === "/guide/start" || path === "/guide/start/";
  const isRoomGuide = path === roomGuidePath || path === roomGuidePath + "/";
  const isApiGuide = path === "/docs/api" || path === "/docs/api/";
  // Undefined means that the identity check is pending or failed.
  const [identity, setUser] = useState<AuthUser | null>();
  const user = identity ?? null;
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [authLoaded, setAuthLoaded] = useState(false);

  const signedOutHere = () => {
    setUser(null);
    try { localStorage.setItem("dakenbu_logout", String(Date.now())); } catch { /* Storage may be disabled. */ }
  };

  useEffect(() => {
    let current = true;
    const signedOut = (event: StorageEvent) => {
      if (event.key !== "dakenbu_logout") return;
      current = false;
      setUser(null);
    };
    window.addEventListener("storage", signedOut);
    void api
      .getMe()
      .then((res) => {
        if (current) setUser(res.user);
        setGoogleEnabled(res.googleEnabled);
      })
      .catch(() => undefined)
      .finally(() => setAuthLoaded(true));
    return () => {
      current = false;
      window.removeEventListener("storage", signedOut);
    };
  }, []);

  useEffect(() => {
    if (path === "/" || path === "" || path === "/demo") {
      document.title = "打鍵部 — チームでタイピングの週間番付をつける";
    } else if (practice) {
      // The manuscript title is available only in the lazy-loaded PassageRun.
      if (practice.page !== "passage") document.title = practice.title + " | 打鍵部";
    } else if (isTrainingPath(path) || /^\/r\/[^/]+\/training$/.test(path)) {
      document.title = trainingTitle;
    } else if (path === "/login") {
      document.title = "ログイン・新規登録 | 打鍵部";
    } else if (path === "/verify-email") {
      document.title = "メールアドレスの確認 | 打鍵部";
    } else if (path === "/dashboard") {
      document.title = "管理画面 | 打鍵部";
    } else if (/^\/dashboard\/rooms\/[^/]+$/.test(path)) {
      document.title = "ルーム設定 | 打鍵部";
    } else if (path === "/live" || path.startsWith("/live/")) {
      document.title = "一時ルームで全体練習 | 打鍵部";
    } else if (/^\/r\/[^/]+\/live\/?$/.test(path)) {
      document.title = "全体練習 | 打鍵部";
    } else if (/^\/r\/[^/]+\/ranking$/.test(path)) {
      document.title = "週間番付表 | 打鍵部";
    } else if (/^\/r\/[^/]+$/.test(path)) {
      document.title = "ルームプレイ | 打鍵部";
    } else if (path === "/terms") {
      document.title = "利用規約 | 打鍵部";
    } else if (isRoomIntro) {
      document.title = roomIntroTitle + " | 打鍵部";
    } else if (isRoomGuide) {
      document.title = roomGuideTitle + " | 打鍵部";
    } else if (isApiGuide) {
      document.title = "番付API | 打鍵部";
    } else if (path === "/privacy") {
      document.title = "プライバシーポリシー | 打鍵部";
    } else if (path === "/guide/teams") {
      document.title = "Microsoft Teams 連携ガイド | 打鍵部";
    } else if (path === "/guide/google-chat") {
      document.title = "Google Chat 連携ガイド | 打鍵部";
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

    if (practice) {
      return <Suspense fallback={<p className="p-10 text-ink-muted">自主練を読み込み中…</p>}>
        <PracticePage route={practice} />
      </Suspense>;
    }

    if (isTrainingPath(path)) {
      return <Suspense fallback={<p className="p-10 text-ink-muted">基礎練習を読み込み中…</p>}>
        <TrainingPage />
      </Suspense>;
    }

    if (path === "/terms") {
      return <TermsPage />;
    }

    if (isRoomIntro) return <RoomIntroPage user={user} />;
    if (isRoomGuide) return <RoomGuidePage />;
    if (isApiGuide) return <RankingApiPage />;

    if (path === "/privacy") {
      return <PrivacyPage />;
    }

    if (path === "/guide/teams") {
      return <TeamsGuidePage />;
    }

    if (path === "/guide/google-chat") {
      return <GoogleChatGuidePage />;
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
      return <DashboardPage user={user} onAccountDeleted={signedOutHere} />;
    }

    const adminRoomMatch = path.match(/^\/dashboard\/rooms\/([^/]+)$/);
    if (adminRoomMatch) {
      if (!authLoaded || !user) {
        return <div className="p-12 text-center text-sm text-[#7E857F]">認証確認中…</div>;
      }
      return <RoomAdminPage roomId={adminRoomMatch[1]} />;
    }

    const temporary = path.match(/^\/live(?:\/([a-zA-Z0-9_-]{22}))?\/?$/);
    if (temporary) {
      const signedIn = identity === undefined ? null : !!user;
      return <Suspense fallback={<p className="p-10 text-center text-ink-muted">一時ルームを読み込み中…</p>}>
        {temporary[1] ? <RoomLivePage key={"temp:" + temporary[1]} slug={temporary[1]} temporary signedIn={signedIn} /> :
          <TemporaryStart signedIn={signedIn} />}
      </Suspense>;
    }

    const liveMatch = path.match(/^\/r\/([a-zA-Z0-9_-]+)\/live\/?$/);
    if (liveMatch) {
      return <Suspense fallback={<p className="p-10 text-center text-ink-muted">全体練習を読み込み中…</p>}>
        <RoomLivePage key={liveMatch[1]} slug={liveMatch[1]} ownerName={user?.name} />
      </Suspense>;
    }

    const rankingMatch = path.match(/^\/r\/([^/]+)\/ranking$/);
    if (rankingMatch) {
      return <RoomRankingPage slug={rankingMatch[1]} />;
    }

    const playMatch = path.match(/^\/r\/([a-zA-Z0-9_-]+)(\/training)?$/);
    if (playMatch) {
      return <RoomPlayPage key={playMatch[1]} slug={playMatch[1]} training={!!playMatch[2]} />;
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
      <Navbar user={user} onLogout={signedOutHere} />
      <main className="flex-1">{renderPage()}</main>
      <Footer />
    </div>
  );
}
