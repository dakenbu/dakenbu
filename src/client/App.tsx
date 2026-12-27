import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { matchPage, type PageRoute } from "../shared/page-routes";
import { trainingTitle } from "../shared/training-page";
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
  AboutPage, GoogleChatGuidePage, PrivacyPage, RankingApiPage, RomajiGuidePage, roomAdminPage, RoomGuidePage, RoomIntroPage, TeamsGuidePage, TermsPage,
} from "./pages/routes";
import PracticePage from "./practice/PracticePage";
import { practiceRoute } from "./practice/routes";
import { trainingPage } from "./training/route";
import type { KanaSlot } from "./training/kana/history";

const RoomLivePage = lazy(() => import("./live/RoomLivePage"));
const TemporaryStart = lazy(() => import("./live/TemporaryRoom"));
const ChallengePage = lazy(() => import("./pages/ChallengePage"));

export function App() {
  const path = useLocationPath();
  const redirectTarget = legacyChallengeRedirect(path);
  const route = matchPage(path);
  // A trip to the home page must not cancel an accepted save or erase.
  // Entering a room ends the personal visit, including queued operations.
  const [personal] = useState<KanaSlot>({});
  const room = route?.page === "room" || route?.page === "invite" || route?.page === "/live" || route?.page === "settings";
  useLayoutEffect(() => {
    if (room) {
      personal.current?.leave();
      personal.current = undefined;
    }
  }, [personal, room]);
  useLayoutEffect(() => () => personal.current?.leave(), [personal]);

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
  return <Site route={route} personal={personal} />;
}

function Site({ route, personal }: { route: PageRoute | null; personal: KanaSlot }) {
  const page = route?.page;
  const room = page === "room" ? route : null;
  const isHome = page === "/" || page === "/demo";
  const [demoFocused, setDemoFocused] = useState(false);
  const resetDemo = useRef<() => void>(null);
  const practice = route && practiceRoute(route.path);
  const isRoomIntro = page === "/guide/start";
  const isRoomGuide = page === roomGuidePath;
  const isApiGuide = page === "/docs/api";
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
    } else if (page === "/training" || room?.section === "training") {
      document.title = trainingTitle;
    } else if (page === "/login") {
      document.title = "ログイン・新規登録 | 打鍵部";
    } else if (page === "/verify-email") {
      document.title = "メールアドレスの確認 | 打鍵部";
    } else if (page === "/dashboard") {
      document.title = "管理画面 | 打鍵部";
    } else if (page === "settings") {
      document.title = "ルーム設定 | 打鍵部";
    } else if (page === "/live" || page === "invite") {
      document.title = "一時ルームで全体練習 | 打鍵部";
    } else if (room?.section === "live") {
      document.title = "全体練習 | 打鍵部";
    } else if (room?.section === "ranking") {
      document.title = "週間番付表 | 打鍵部";
    } else if (room?.section === "") {
      document.title = "ルームプレイ | 打鍵部";
    } else if (page === "/about") {
      document.title = "打鍵部について | 打鍵部";
    } else if (page === "/terms") {
      document.title = "利用規約 | 打鍵部";
    } else if (page === "/guide/romaji") {
      document.title = "ローマ字入力ガイド | 打鍵部";
    } else if (isRoomIntro) {
      document.title = roomIntroTitle + " | 打鍵部";
    } else if (isRoomGuide) {
      document.title = roomGuideTitle + " | 打鍵部";
    } else if (isApiGuide) {
      document.title = "番付API | 打鍵部";
    } else if (page === "/privacy") {
      document.title = "プライバシーポリシー | 打鍵部";
    } else if (page === "/guide/teams") {
      document.title = "Microsoft Teams 連携ガイド | 打鍵部";
    } else if (page === "/guide/google-chat") {
      document.title = "Google Chat 連携ガイド | 打鍵部";
    } else {
      document.title = "ページが見つかりません | 打鍵部";
    }
  }, [route?.path]);

  // Perform auth route redirects inside useEffect (never synchronously during render)
  useEffect(() => {
    if (!authLoaded) return;
    const isProtected = page === "/dashboard" || page === "settings";
    if (isProtected && !user) {
      navigate("/login");
    } else if (page === "/login" && user) {
      navigate("/dashboard");
    }
  }, [authLoaded, page, user]);

  const renderPage = () => {
    if (isHome) {
      return <HomePage user={user} focused={demoFocused} onFocusModeChange={setDemoFocused} resetDemo={resetDemo} />;
    }

    if (practice) return <PracticePage route={practice} />;

    if (page === "/training") return <trainingPage.Page personal={personal} />;

    if (page === "/about") return <AboutPage />;

    if (page === "/terms") {
      return <TermsPage />;
    }

    if (page === "/guide/romaji") return <RomajiGuidePage />;
    if (isRoomIntro) return <RoomIntroPage user={user} />;
    if (isRoomGuide) return <RoomGuidePage />;
    if (isApiGuide) return <RankingApiPage />;

    if (page === "/privacy") {
      return <PrivacyPage />;
    }

    if (page === "/guide/teams") {
      return <TeamsGuidePage />;
    }

    if (page === "/guide/google-chat") {
      return <GoogleChatGuidePage />;
    }

    if (page === "/login") {
      if (authLoaded && user) return null;
      return <LoginPage googleEnabled={googleEnabled} onAuthSuccess={(u) => setUser(u)} />;
    }

    if (page === "/verify-email") {
      return <VerifyEmailPage onAuthSuccess={(u) => setUser(u)} />;
    }

    if (page === "/dashboard") {
      if (!authLoaded || !user) {
        return <div className="p-12 text-center text-sm text-[#7E857F]">認証確認中…</div>;
      }
      return <DashboardPage user={user} onAccountDeleted={signedOutHere} />;
    }

    if (route?.page === "settings") {
      if (!authLoaded || !user) {
        return <div className="p-12 text-center text-sm text-[#7E857F]">認証確認中…</div>;
      }
      return <roomAdminPage.Page key={route.roomId} roomId={route.roomId} />;
    }

    const invite = route?.page === "invite" ? route.invite : undefined;
    if (page === "/live" || invite) {
      const signedIn = identity === undefined ? null : !!user;
      return <Suspense fallback={<p className="p-10 text-center text-ink-muted">一時ルームを読み込み中…</p>}>
        {invite ? <RoomLivePage key={"temp:" + invite} slug={invite} temporary signedIn={signedIn} /> :
          <TemporaryStart signedIn={signedIn} />}
      </Suspense>;
    }
    if (page === "invite") {
      return <section className="mx-auto max-w-xl px-5 py-12 text-center">
        <h1 className="text-2xl font-bold">全体練習</h1>
        <p className="mt-4">この招待リンクは使えません。</p>
        <a className="btn-keycap mt-6 min-h-11 px-5 py-3 font-bold" href="/live">全体練習に戻る</a>
      </section>;
    }

    if (room?.section === "live") {
      return <Suspense fallback={<p className="p-10 text-center text-ink-muted">全体練習を読み込み中…</p>}>
        <RoomLivePage key={room.slug} slug={room.slug} ownerName={user?.name} />
      </Suspense>;
    }

    if (room?.section === "ranking") {
      return <RoomRankingPage slug={room.slug} />;
    }

    if (room && (room.section === "" || room.section === "training")) {
      return <RoomPlayPage key={room.slug} slug={room.slug} training={room.section === "training"} />;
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
      <Navbar user={user} onLogout={signedOutHere} temporaryRoom={page === "/live" || page === "invite"}
        home={isHome ? { focused: demoFocused, reset: () => resetDemo.current?.() } : undefined} />
      <main className="flex-1">{renderPage()}</main>
      <Footer />
    </div>
  );
}
