import { type FormEvent, useEffect, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { Link } from "../lib/router";

interface VerifyEmailPageProps {
  onAuthSuccess: (user: AuthUser) => void;
}

export function VerifyEmailPage({ onAuthSuccess }: VerifyEmailPageProps) {
  const [token] = useState(() => new URLSearchParams(window.location.search).get("token")?.trim() ?? "");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    token ? null : "この画面ではメールアドレスを確認できません。最新の確認メールのリンクを開いてください。",
  );

  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState({}, "", "/verify-email");
    }
  }, []);

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !password) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.verifyEmail({ token, password });
      onAuthSuccess(res.user);
      window.location.assign("/dashboard");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "メールアドレスの確認に失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-5 py-14">
      <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
        <div className="text-xs font-bold text-[#176448]">アカウント登録</div>
        <h1 className="mt-1 text-xl font-bold text-[#202622]">メールアドレスの確認</h1>
        {token && <p className="mt-3 text-sm leading-relaxed text-[#58605A]">
          本人確認のため、仮登録時に設定したパスワードを入力して登録を完了してください。
        </p>}

        {error && (
          <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
            {error}
          </div>
        )}

        {token ? (
          <form onSubmit={(e) => void handleVerify(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="verify-password" className="mb-1 block text-xs font-bold text-[#202622]">
                登録時に設定したパスワード
              </label>
              <input
                id="verify-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8文字以上"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !password}
              className="btn-keycap w-full py-2.5 text-sm font-bold"
            >
              {submitting ? "確認中…" : "確認して登録を完了する"}
            </button>
          </form>
        ) : null}

        <div className="mt-5 text-center">
          <Link
            to="/login?mode=register"
            className="text-xs text-[#7E857F] underline underline-offset-2 hover:text-[#202622]"
          >
            ログイン・新規登録画面へ戻る
          </Link>
        </div>
      </div>
    </div>
  );
}
