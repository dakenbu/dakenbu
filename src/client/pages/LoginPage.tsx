import { type FormEvent, useEffect, useRef, useState } from "react";
import { RESERVED_ADMIN_NAME_ERROR, isReservedAdminName } from "../../shared/admin-name";
import type { AuthUser } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { Link, navigate, useLocation } from "../lib/router";

interface LoginPageProps {
  googleEnabled: boolean;
  passwordResetEnabled?: boolean;
  onResetRequest?: () => void;
  retryOptions?: () => void;
  onAuthSuccess: (user: AuthUser) => void;
}

function authErrorMessage(code: string | null): string | null {
  if (!code) return null;
  switch (code) {
    case "email_exists":
      return "このメールアドレスはすでにパスワードで登録されています。メールアドレスとパスワードでログインしてください。";
    case "unverified_email":
      return "Google アカウントのメールアドレスが確認されていません。";
    case "reserved_name":
      return "この管理者名は予約されているため使用できません。Google アカウントの表示名を変更するか、メールアドレスで登録してください。";
    case "invalid_state":
      return "認証セッションの有効期限が切れました。もう一度お試しください。";
    default:
      return "Google ログインに失敗しました。もう一度お試しください。";
  }
}

function registrationError(error: unknown, resend: boolean) {
  if (error instanceof ApiError && error.message.trim()) {
    // The registration endpoint replaces the previous link before issuing a new one.
    if (error.status === 502) return error.message + "以前の確認メールのリンクは使えません。";
    if ((error.status >= 400 && error.status < 500) || error.status === 503) return error.message;
  }
  return resend
    ? "確認メールを再送できたか分かりません。もう一度送る前に、受信箱や迷惑メールフォルダで最新のメールを確認してください。"
    : "確認メールを送れたか分かりません。もう一度申し込む前に、受信箱や迷惑メールフォルダで最新の確認メールを探してください。";
}

export function LoginPage({ googleEnabled, passwordResetEnabled, onResetRequest, retryOptions, onAuthSuccess }: LoginPageProps) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const initialMode = params.get("mode") === "register" ? "register" : "login";
  const tournament = params.get("next") === "tournament";
  const nextTarget = params.get("next") === "webhook" ? "/dashboard?next=webhook" : "/dashboard";

  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(() => authErrorMessage(params.get("auth_error")));
  const [submitting, setSubmitting] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resentNotice, setResentNotice] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameError = mode === "register" && error === RESERVED_ADMIN_NAME_ERROR;
  const [announceNameError, setAnnounceNameError] = useState(false);

  useEffect(() => {
    // The error description is already in the DOM when focus arrives.
    if (nameError) nameInput.current?.focus();
  }, [nameError]);

  useEffect(() => {
    const sp = new URLSearchParams(search);
    setMode(sp.get("mode") === "register" ? "register" : "login");
    setError(authErrorMessage(sp.get("auth_error")));
    setPendingEmail(null);
    setResentNotice(false);
  }, [search]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setResentNotice(false);
    // Enter in the name field needs a notification because focus won't change.
    setAnnounceNameError(nameInput.current === document.activeElement);
    if (mode === "register" && isReservedAdminName(name)) {
      setError(RESERVED_ADMIN_NAME_ERROR);
      if (nameError) nameInput.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "register") {
        const res = await api.register({ email, name, password });
        setPendingEmail(res.email);
        return;
      }

      const res = await api.login({ email, password });
      onAuthSuccess(res.user);
      // Full navigation helps Safari / macOS Passwords.app detect credential submission reliably
      window.location.assign(nextTarget);
    } catch (err) {
      setError(mode === "register" ? registrationError(err, false)
        : err instanceof ApiError ? err.message : "認証に失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (submitting) return;
    setError(null);
    setResentNotice(false);
    setSubmitting(true);
    try {
      const res = await api.register({ email, name, password });
      setPendingEmail(res.email);
      setResentNotice(true);
    } catch (err) {
      setError(registrationError(err, true));
    } finally {
      setSubmitting(false);
    }
  };

  if (pendingEmail) {
    const sent = !error && !submitting;
    return (
      <div className="mx-auto max-w-md px-5 py-14">
        <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
          <div className="text-xs font-bold text-[#176448]">アカウント登録</div>
          <h1 className="mt-1 text-xl font-bold text-[#202622]">
            {sent ? "確認メールを送信しました" : "確認メールについて"}
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#58605A]">
            <strong className="font-mono wrap-anywhere text-[#202622]">{pendingEmail}</strong>{" "}
            {sent && "宛に届いた最新のメールのリンクから登録を完了してください。"}
          </p>
          {(tournament || sent) && <p className="mt-3 text-xs leading-relaxed text-ink-muted">
            {tournament && "このブラウザで登録を完了したら、元の大会のタブに戻ってください。"}
            {sent && "リンクの有効期限は 30 分です。届かない場合は迷惑メールフォルダもご確認ください。"}
          </p>}

          {resentNotice && (
            <div role="status" className="mt-4 border-l-2 border-[#176448] bg-[#E7F0EC] px-3.5 py-2.5 text-xs font-medium text-[#176448]">
              確認メールを再送しました。
            </div>
          )}

          {error && (
            <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
              {error}
            </div>
          )}

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleResend()}
              className="btn-keycap-light w-full py-2.5 text-xs font-bold"
            >
              {submitting ? "送信中…" : "確認メールを再送する"}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setPendingEmail(null);
                setError(null);
                setResentNotice(false);
              }}
              className="w-full py-2 text-xs text-ink-muted underline underline-offset-2 hover:text-[#202622] cursor-pointer"
            >
              入力画面に戻る
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md px-[min(1.25rem,5vw)] py-14">
      <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-[min(1.5rem,6vw)] py-8 sm:px-8">
        <h1 className="sr-only">{mode === "register" ? "新規登録" : "ログイン"}</h1>
        <div role="group" aria-label="新規登録とログインの切り替え"
          className="flex flex-wrap items-end gap-x-[min(1.5rem,4vw)] border-b border-[#D6D3C7] text-sm">
          <button
            type="button"
            disabled={mode === "register" && submitting}
            aria-pressed={mode === "register"}
            onClick={() => {
              setMode("register");
              setError(null);
              navigate(tournament ? "/login?mode=register&next=tournament" : "/login?mode=register");
            }}
            className={`-mb-px min-h-11 cursor-pointer border-b-2 py-2 transition ${
              mode === "register"
                ? "border-[#176448] font-bold text-[#202622]"
                : "border-transparent font-medium text-ink-muted hover:text-[#202622]"
            }`}
          >
            {tournament ? "新規登録" : <><span className="inline-block">ルームを作る</span><span className="inline-block">（新規登録）</span></>}
          </button>
          <button
            type="button"
            disabled={mode === "register" && submitting}
            aria-pressed={mode === "login"}
            onClick={() => {
              setMode("login");
              setError(null);
              navigate(tournament ? "/login?next=tournament" : "/login");
            }}
            className={`-mb-px min-h-11 cursor-pointer whitespace-nowrap border-b-2 py-2 transition ${
              mode === "login"
                ? "border-[#176448] font-bold text-[#202622]"
                : "border-transparent font-medium text-ink-muted hover:text-[#202622]"
            }`}
          >
            ログイン
          </button>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-[#58605A]">
          {tournament
            ? "ログインが済んだら、元の大会のタブに戻って「ログインを確認する」を押してください。"
            : "ログインすると、ルームの作成やお題の編集、通知の設定ができます。大会の運営には申請と承認が必要です。通常のルームと一時ルームには登録せずに参加できます。"}
        </p>

        {googleEnabled && (
          <div className="mt-5">
            <a
              href="/api/auth/google"
              className="btn-keycap-light w-full px-4 py-2.5 text-sm font-bold"
            >
              Google アカウントで続ける
            </a>
            <div className="my-4 flex items-center gap-3 text-xs text-ink-muted">
              <div className="h-px flex-1 bg-[#D6D3C7]" />
              <span>またはメール</span>
              <div className="h-px flex-1 bg-[#D6D3C7]" />
            </div>
          </div>
        )}

        {error && !nameError && (
          <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
            {error}
          </div>
        )}

        <form
          method="post"
          action={mode === "register" ? "/api/auth/register" : "/api/auth/login"}
          onSubmit={(e) => void handleSubmit(e)}
          className="mt-5 space-y-4"
        >
          {mode === "register" && (
            <div>
              <label htmlFor="auth-name" className="mb-1 block text-xs font-bold text-[#202622]">
                管理者名
              </label>
              <input
                ref={nameInput}
                id="auth-name"
                readOnly={submitting}
                aria-invalid={nameError || undefined}
                aria-describedby={nameError ? "auth-name-error" : undefined}
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setError(null);
                }}
                placeholder="例：藤本（埼玉大学）"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-ink-muted focus:outline-2 focus:outline-pine aria-invalid:border-shu"
              />
              {nameError && <p id="auth-name-error" role={announceNameError ? "alert" : undefined}
                className="mt-1 text-sm text-shu">{error}</p>}
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="mb-1 block text-xs font-bold text-[#202622]">
              メールアドレス
            </label>
            <input
              id="auth-email"
              readOnly={mode === "register" && submitting}
              name="username"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@university.ac.jp"
              className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-ink-muted focus:border-[#176448] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="mb-1 block text-xs font-bold text-[#202622]">
              パスワード{mode === "register" && "（8文字以上）"}
            </label>
            <input
              id="auth-password"
              readOnly={mode === "register" && submitting}
              name="password"
              type="password"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              required
              minLength={mode === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="8文字以上"
              className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-ink-muted focus:border-[#176448] focus:outline-none"
            />
            {mode === "login" && retryOptions && <div className="mt-2 text-xs">
              <p role="alert">利用できるログイン方法を確認できませんでした。</p>
              <button type="button" className="min-h-11 font-bold text-pine underline underline-offset-4"
                onClick={() => retryOptions()}>ログイン方法を再確認する</button>
            </div>}
            {mode === "login" && passwordResetEnabled &&
              <Link to={tournament ? "/login?mode=reset&next=tournament" : "/login?mode=reset"} onNavigate={onResetRequest}
                className="inline-flex min-h-11 items-center text-xs font-bold text-pine underline underline-offset-4">
                パスワードを忘れた方
              </Link>}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-keycap w-full py-2.5 text-sm font-bold"
          >
            {submitting
              ? "処理中…"
              : mode === "register"
                ? tournament ? "アカウントを作成する" : "アカウントを作成してルームを作る"
                : "ログイン"}
          </button>
        </form>
      </div>
    </div>
  );
}
