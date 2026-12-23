import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { isTrainingPath, trainingTitle } from "../shared/training-page";
import type { AuthUser } from "../shared/types";
import { Footer } from "./components/Footer";
import { Navbar } from "./components/Navbar";
import { api } from "./lib/api";
import { challengeForPath, legacyChallengeRedirect } from "./lib/challenges";
import { navigate, useLocationPath } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { RoomPlayPage } from "./pages/RoomPlayPage";
import { RoomRankingPage } from "./pages/RoomRankingPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";
import { roomGuidePath, roomGuideTitle, roomIntroTitle } from "./pages/room-guide";
import {
  AboutPage, GoogleChatGuidePage, PrivacyPage, RankingApiPage, roomAdminPage, RoomGuidePage, RoomIntroPage, TeamsGuidePage, TermsPage,
} from "./pages/routes";
import PracticePage from "./practice/PracticePage";
import { practiceRoute } from "./practice/routes";
import { trainingPage } from "./training/route";

const RoomLivePage = lazy(() => import("./live/RoomLivePage"));
const TemporaryStart = lazy(() => import("./live/TemporaryRoom"));
const ChallengePage = lazy(() => import("./pages/ChallengePage"));

export function App() {
  const path = useLocationPath().replace(/\/$/, "") || "/";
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
  const isHome = path === "/" || path === "/demo";
  const [demoFocused, setDemoFocused] = useState(false);
  const resetDemo = useRef<() => void>(null);
  const practice = practiceRoute(path);
  const isRoomIntro = path === "/guide/start";
  const isRoomGuide = path === roomGuidePath;
  const isApiGuide = path === "/docs/api";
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
    if (isHome) {
      document.title = "打鍵部 — ひとりでも仲間とも楽しめるタイピング練習";
    } else if (practice) {
      // PassageRun sets its own title when the selected manuscript opens.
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
    } else if (path === "/about") {
      document.title = "打鍵部について | 打鍵部";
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
    if (isHome) {
      return <HomePage user={user} focused={demoFocused} onFocusModeChange={setDemoFocused} resetDemo={resetDemo} />;
    }

    if (practice) return <PracticePage route={practice} />;

    if (isTrainingPath(path)) return <trainingPage.Page />;

    if (path === "/about") return <AboutPage />;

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
      return <roomAdminPage.Page key={adminRoomMatch[1]} roomId={adminRoomMatch[1]} />;
    }

    const temporary = path.match(/^\/live(?:\/([a-zA-Z0-9_-]{22}))?\/?$/);
    if (temporary) {
      const signedIn = identity === undefined ? null : !!user;
      return <Suspense fallback={<p className="p-10 text-center text-ink-muted">一時ルームを読み込み中…</p>}>
        {temporary[1] ? <RoomLivePage key={"temp:" + temporary[1]} slug={temporary[1]} temporary signedIn={signedIn} /> :
          <TemporaryStart signedIn={signedIn} />}
      </Suspense>;
    }
    if (path.startsWith("/live/")) {
      return <section className="mx-auto max-w-xl px-5 py-12 text-center">
        <h1 className="text-2xl font-bold">全体練習</h1>
        <p className="mt-4">この招待リンクは使えません。</p>
        <a className="btn-keycap mt-6 min-h-11 px-5 py-3 font-bold" href="/live">全体練習に戻る</a>
      </section>;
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
      <Navbar user={user} onLogout={signedOutHere}
        home={isHome ? { focused: demoFocused, reset: () => resetDemo.current?.() } : undefined} />
      <main className="flex-1">{renderPage()}</main>
      <Footer />
    </div>
  );
}
