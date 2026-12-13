import { type FormEvent, useEffect, useState } from "react";
import { RESERVED_ADMIN_NAME_ERROR, isReservedAdminName } from "../../shared/admin-name";
import type { AuthUser } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { navigate, useLocation } from "../lib/router";

interface LoginPageProps {
  googleEnabled: boolean;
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

export function LoginPage({ googleEnabled, onAuthSuccess }: LoginPageProps) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const initialMode = params.get("mode") === "register" ? "register" : "login";
  const nextTarget = params.get("next") === "webhook" ? "/dashboard?next=webhook" : "/dashboard";

  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(() => authErrorMessage(params.get("auth_error")));
  const [submitting, setSubmitting] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resentNotice, setResentNotice] = useState(false);

  useEffect(() => {
    const sp = new URLSearchParams(search);
    setMode(sp.get("mode") === "register" ? "register" : "login");
    setError(authErrorMessage(sp.get("auth_error")));
    setPendingEmail(null);
    setResentNotice(false);
  }, [search]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResentNotice(false);
    if (mode === "register" && isReservedAdminName(name)) {
      setError(RESERVED_ADMIN_NAME_ERROR);
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "register") {
        const res = await api.register({ email, name, password });
        if ("pendingVerification" in res) {
          setPendingEmail(res.email);
          return;
        }
        onAuthSuccess(res.user);
        window.location.assign(nextTarget);
        return;
      }

      const res = await api.login({ email, password });
      onAuthSuccess(res.user);
      // Full navigation helps Safari / macOS Passwords.app detect credential submission reliably
      window.location.assign(nextTarget);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "認証に失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setResentNotice(false);
    setSubmitting(true);
    try {
      const res = await api.register({ email, name, password });
      if ("pendingVerification" in res) {
        setPendingEmail(res.email);
        setResentNotice(true);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "確認メールの再送に失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  if (pendingEmail) {
    return (
      <div className="mx-auto max-w-md px-5 py-14">
        <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
          <div className="text-xs font-bold text-[#176448]">仮登録を受け付けました</div>
          <h1 className="mt-1 text-xl font-bold text-[#202622]">確認メールを送信しました</h1>
          <p className="mt-3 text-sm leading-relaxed text-[#58605A]">
            <strong className="font-mono text-[#202622]">{pendingEmail}</strong>{" "}
            宛に確認リンクを送りました。メール内のリンクを開いて登録を完了してください。
          </p>
          <p className="mt-3 text-xs leading-relaxed text-[#7E857F]">
            リンクの有効期限は 30 分です。届かない場合は迷惑メールフォルダもご確認ください。
          </p>

          {resentNotice && (
            <div className="mt-4 border-l-2 border-[#176448] bg-[#E7F0EC] px-3.5 py-2.5 text-xs font-medium text-[#176448]">
              確認メールを再送しました。最新のメール内のリンクを開いてください。
            </div>
          )}

          {error && (
            <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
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
              onClick={() => {
                setPendingEmail(null);
                setError(null);
                setResentNotice(false);
              }}
              className="w-full py-2 text-xs text-[#7E857F] underline underline-offset-2 hover:text-[#202622] cursor-pointer"
            >
              入力画面に戻る
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md px-5 py-14">
      <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
        <div className="flex gap-6 border-b border-[#D6D3C7] pb-2 text-sm">
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
              navigate("/login?mode=register");
            }}
            className={`-mb-[9px] border-b-2 pb-2 transition cursor-pointer ${
              mode === "register"
                ? "border-[#176448] font-bold text-[#202622]"
                : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
            }`}
          >
            ルームを作る（新規登録）
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
              navigate("/login");
            }}
            className={`-mb-[9px] border-b-2 pb-2 transition cursor-pointer ${
              mode === "login"
                ? "border-[#176448] font-bold text-[#202622]"
                : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
            }`}
          >
            ログイン
          </button>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-[#58605A]">
          ルームの作成・お題の編集・Slack / Discord / Teams / Google Chat 通知の設定を行う管理者アカウントです。
          参加するユーザは登録不要です。
        </p>

        {googleEnabled && (
          <div className="mt-5">
            <a
              href="/api/auth/google"
              className="block w-full rounded-sm border border-[#B8B4A4] bg-[#F7F6F0] px-4 py-2.5 text-center text-sm font-bold text-[#202622] transition hover:bg-[#EFECE2]"
            >
              Google アカウントで続ける
            </a>
            <div className="my-4 flex items-center gap-3 text-xs text-[#7E857F]">
              <div className="h-px flex-1 bg-[#D6D3C7]" />
              <span>またはメール</span>
              <div className="h-px flex-1 bg-[#D6D3C7]" />
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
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
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例：藤本（埼玉大学）"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="mb-1 block text-xs font-bold text-[#202622]">
              メールアドレス
            </label>
            <input
              id="auth-email"
              name="username"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@university.ac.jp"
              className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="mb-1 block text-xs font-bold text-[#202622]">
              パスワード{mode === "register" && "（8文字以上）"}
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              required
              minLength={mode === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="8文字以上"
              className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-keycap w-full py-2.5 text-sm font-bold"
          >
            {submitting
              ? "処理中…"
              : mode === "register"
                ? "アカウントを作成してルームを作る"
                : "ログイン"}
          </button>
        </form>
      </div>
    </div>
  );
}
