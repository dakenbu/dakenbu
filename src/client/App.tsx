import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { matchPage, type PageRoute } from "../shared/page-routes";
import { homeTitle } from "../shared/search-copy";
import { trainingTitle } from "../shared/training-page";
import type { AuthUser } from "../shared/types";
import { Footer } from "./components/Footer";
import { Navbar } from "./components/Navbar";
import { AdminLoadError } from "./components/AdminLoadError";
import { api } from "./lib/api";
import { asyncPage } from "./lib/async-page";
import { challengeForPath, legacyChallengeRedirect } from "./lib/challenges";
import { updateSeo } from "./lib/seo";
import { Link, navigate, useLocation } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PasswordResetForm, ResetNotice, useResetReturn } from "./pages/PasswordResetForm";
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

const TournamentOrganizerPage = asyncPage("大会の運営画面", async () => ({
  default: (await import("./tournament/TournamentOrganizerPage")).TournamentOrganizerPage,
})).Page;
const TournamentJoinPage = asyncPage("大会の受付", async () => ({
  default: (await import("./tournament/TournamentJoinPage")).TournamentJoinPage,
})).Page;
const RoomLivePage = asyncPage("全体練習", () => import("./live/RoomLivePage")).Page;
const TemporaryStart = asyncPage("一時ルーム", () => import("./live/TemporaryRoom")).Page;
const ChallengePage = asyncPage("お題", () => import("./pages/ChallengePage")).Page;

export function App() {
  const { pathname: path, search } = useLocation();
  useLayoutEffect(() => updateSeo(path), [path]);
  const redirectTarget = legacyChallengeRedirect(path);
  const route = matchPage(path);
  // A challenge replaces Site, but a submitted reset still belongs to this document.
  const resetReturn = useResetReturn(route?.page === "/login");
  // A trip to the home page must not cancel an accepted save or erase.
  // Entering a room ends the personal visit, including queued operations.
  const [personal] = useState<KanaSlot>({});
  const room = route?.page === "room" || route?.page === "invite" || route?.page === "/live" ||
    route?.page === "settings" || isTournament(route);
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
  if (topic) return <ChallengePage key={topic} topic={topic} />;
  return <Site route={route} personal={personal} resetReturn={resetReturn}
    reset={route?.page === "/login" && new URLSearchParams(search).get("mode") === "reset"} />;
}

function isTournament(route: PageRoute | null) {
  return route?.page === "/dashboard/tournaments" || route?.page === "tournament" || route?.page === "/tournaments/join";
}

function Site({ route, personal, reset, resetReturn }: {
  route: PageRoute | null; personal: KanaSlot; reset: boolean; resetReturn: ReturnType<typeof useResetReturn>;
}) {
  const page = route?.page;
  const room = page === "room" ? route : null;
  const isHome = page === "/" || page === "/demo";
  const [demoFocused, setDemoFocused] = useState(false);
  const resetDemo = useRef<() => void>(null);
  const practice = route && practiceRoute(route.path);
  const story = practice?.page === "ogura-story";
  const isRoomIntro = page === "/guide/start";
  const isRoomGuide = page === roomGuidePath;
  const isApiGuide = page === "/docs/api";
  // Undefined means that the identity check is pending or failed.
  const [identity, setUser] = useState<AuthUser | null>();
  // A tournament can confirm a login between two identical getMe results,
  // even if React batches the refreshing and settled renders.
  const [signOutRevision, setSignOutRevision] = useState(0);
  const user = identity ?? null;
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [passwordResetEnabled, setPasswordResetEnabled] = useState<boolean>();
  const [authStatus, setAuthStatus] = useState<"loading" | "refreshing" | "settled">("loading");
  const authLoaded = authStatus === "settled";
  const { pending, atLink, returned, startConfirmation, requestAgain, clearResult, markShown } = resetReturn;
  const holdLogin = pending || !!returned;

  const authRequest = useRef<{request: AbortController; update?: symbol} | null>(null);
  const changeUser = (next: AuthUser | null) => {
    authRequest.current?.request.abort();
    authRequest.current = null;
    setUser(next);
    if (next) clearResult();
    if (next === null) setSignOutRevision(n => n + 1);
    setAuthStatus("settled");
  };
  const signedOutHere = () => {
    changeUser(null);
    try { localStorage.setItem("dakenbu_logout", String(Date.now())); } catch { /* Storage may be disabled. */ }
  };

  const refresh = useCallback((event?: Event) => {
    const update = event instanceof CustomEvent && typeof event.detail === "symbol" ? event.detail : undefined;
    // Only coalesce a repeat of the same tournament update while it is pending.
    if (update && authRequest.current?.update === update) return;
    authRequest.current?.request.abort();
    // Hide the previous owner's controls while another tab changes the
    // session. A running tournament verifies its own connection separately.
    setAuthStatus(status => status === "loading" ? "loading" : "refreshing");
    const request = new AbortController();
    authRequest.current = {request, update};
    void api.getMe(request.signal).then(res => {
      if (request.signal.aborted) return;
      setUser(res.user);
      if (res.user === null) setSignOutRevision(n => n + 1);
      setGoogleEnabled(res.googleEnabled);
      setPasswordResetEnabled(res.passwordResetEnabled === true);
    }).catch(() => {
      if (!request.signal.aborted) setUser(undefined);
    }).finally(() => {
      if (authRequest.current?.request !== request) return;
      authRequest.current = null;
      setAuthStatus("settled");
    });
  }, []);

  useEffect(() => {
    const signedOut = (event: StorageEvent) => {
      if (event.key === "dakenbu_logout") changeUser(null);
    };
    window.addEventListener("storage", signedOut);
    window.addEventListener("dakenbu-session-changed", refresh);
    refresh();
    return () => {
      authRequest.current?.request.abort();
      authRequest.current = null;
      window.removeEventListener("storage", signedOut);
      window.removeEventListener("dakenbu-session-changed", refresh);
    };
  }, [refresh]);

  // A logout can settle the identity before /me returns the login options.
  // Only fetch them on /login. A failed check leaves identity undefined.
  const needsLoginOptions = page === "/login" && authLoaded && identity === null && passwordResetEnabled === undefined;
  useEffect(() => {
    if (needsLoginOptions && !authRequest.current) refresh();
  }, [needsLoginOptions, refresh, signOutRevision]);

  useLayoutEffect(() => {
    if (page === "/login" && !pending && authLoaded && !needsLoginOptions) markShown();
  }, [page, pending, authLoaded, needsLoginOptions, markShown]);

  useEffect(() => {
    if (isHome) {
      document.title = homeTitle;
    } else if (practice) {
      // PassageRun sets its own title when the selected manuscript opens.
      if (practice.page !== "passage" && practice.page !== "ogura" && practice.page !== "ogura-story") {
        document.title = practice.title + " | 打鍵部";
      }
    } else if (page === "/training" || room?.section === "training") {
      document.title = trainingTitle;
    } else if (page === "/login") {
      document.title = reset ? "パスワードの再設定 | 打鍵部" : "ログイン・新規登録 | 打鍵部";
    } else if (page === "/verify-email") {
      document.title = "メールアドレスの確認 | 打鍵部";
    } else if (page === "/dashboard") {
      document.title = "管理画面 | 打鍵部";
    } else if (page === "/dashboard/tournaments" || page === "tournament") {
      document.title = "大会の運営 | 打鍵部";
    } else if (page === "/tournaments/join" || page === "invalid-tournament-invite") {
      document.title = "大会の受付 | 打鍵部";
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
  }, [route?.path, reset]);

  // Perform auth route redirects inside useEffect (never synchronously during render)
  useEffect(() => {
    if (!authLoaded) return;
    const isProtected = page === "/dashboard" || page === "settings";
    if (isProtected && identity === null) {
      navigate("/login");
    } else if (page === "/login" && !reset && !holdLogin && identity) {
      navigate("/dashboard");
    }
  }, [authLoaded, page, identity, reset, holdLogin]);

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
      const session = !authLoaded || needsLoginOptions ? "checking"
        : identity === undefined ? "unknown" : user ? "signed-in" : "signed-out";
      const showResetForm = reset && (atLink || (!pending && (!returned || returned.requesting)));
      const login = <LoginPage googleEnabled={googleEnabled} passwordResetEnabled={passwordResetEnabled}
        onResetRequest={requestAgain} onAuthSuccess={changeUser}
        retryOptions={session === "unknown" && passwordResetEnabled === undefined ? refresh : undefined} />;
      if (!reset && !holdLogin) return authLoaded && user ? null : login;
      if (!showResetForm && pending) {
        return <p role="status" className="mx-auto max-w-md px-5 py-14">パスワードの変更結果を確認しています…</p>;
      }
      return <>
        {returned && <div className="mx-auto max-w-md space-y-3 px-5 pt-8 text-sm leading-relaxed">
          <ResetNotice outcome={returned.status} session={session} refresh={refresh}
            onRequest={showResetForm ? undefined : requestAgain} />
          {reset && !showResetForm && session === "signed-out" &&
            <Link className="btn-keycap w-full min-h-11 px-3 py-2.5 text-sm font-bold" to="/login">ログイン画面へ</Link>}
        </div>}
        {showResetForm ? <PasswordResetForm enabled={passwordResetEnabled} googleEnabled={googleEnabled}
          session={session} refresh={refresh} startConfirmation={startConfirmation} restarting={!!returned} onRequestStart={clearResult} />
          : !reset && session === "signed-out" && login}
      </>;
    }

    if (page === "/verify-email") {
      return <VerifyEmailPage onAuthSuccess={changeUser} />;
    }

    if (page === "invalid-tournament-invite" || (route?.page === "tournament" && !route.id)) {
      return <p role="alert" className="p-10 text-center">この大会のリンクは使えません。正しいリンクを開いてください。</p>;
    }

    if (page === "/dashboard/tournaments" || page === "tournament" || page === "/tournaments/join") {
      const loading = <p role="status" className="p-10 text-center text-ink-muted">大会を読み込み中…</p>;
      const id = route?.page === "tournament" ? route.id : undefined;
      if (page === "/tournaments/join") return <TournamentJoinPage parentId={identity && identity.id} signOutRevision={signOutRevision} />;
      return authStatus !== "loading" ? <TournamentOrganizerPage key={id ?? "list"} user={identity}
        signOutRevision={signOutRevision} tournamentId={id} /> : loading;
    }

    if (route?.page === "/dashboard" || route?.page === "settings") {
      if (authLoaded && identity === undefined) {
        return <AdminLoadError message="ログイン状態を確認できませんでした。" retry={refresh} />;
      }
      // During a same-user recheck keep in-memory drafts and operation IDs,
      // but hide the old controls until confirmed. Logout discards the tree.
      return <>
        {(!authLoaded || !identity) &&
          <div role="status" className="p-12 text-center text-sm text-ink-muted">認証確認中…</div>}
        {identity && <div hidden={!authLoaded} inert={!authLoaded}>
          {route.page === "settings"
            ? <roomAdminPage.Page key={identity.id + ":" + route.roomId} roomId={route.roomId} />
            : <DashboardPage key={identity.id} user={identity} onAccountDeleted={signedOutHere} />}
        </div>}
      </>;
    }

    const invite = route?.page === "invite" ? route.invite : undefined;
    if (page === "/live" || invite) {
      const signedIn = identity === undefined ? null : !!user;
      return invite ? <RoomLivePage key={"temp:" + invite} slug={invite} temporary signedIn={signedIn} /> :
        <TemporaryStart signedIn={signedIn} />;
    }
    if (page === "invite") {
      return <section className="mx-auto max-w-xl px-5 py-12 text-center">
        <h1 className="text-2xl font-bold">全体練習</h1>
        <p className="mt-4">この招待リンクは使えません。</p>
        <a className="btn-keycap mt-6 min-h-11 px-5 py-3 font-bold" href="/live">全体練習に戻る</a>
      </section>;
    }

    if (room?.section === "live") {
      return <RoomLivePage key={room.slug} slug={room.slug} ownerName={user?.name} signedIn={authLoaded && !!user} />;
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
      {!story && <Navbar user={authLoaded ? user : null} onLogout={signedOutHere} tournament={isTournament(route)} temporaryRoom={page === "/live" || page === "invite"}
        home={isHome ? { focused: demoFocused, reset: () => resetDemo.current?.() } : undefined} />}
      <main className="flex-1">{renderPage()}</main>
      {!story && <Footer />}
    </div>
  );
}
