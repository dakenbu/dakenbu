import { useEffect, useState } from "react";
import type { AuthUser } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { Link } from "../lib/router";

interface VerifyEmailPageProps {
  onAuthSuccess: (user: AuthUser) => void;
}

export function VerifyEmailPage({ onAuthSuccess }: VerifyEmailPageProps) {
  const [token] = useState(() => new URLSearchParams(window.location.search).get("token")?.trim() ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    token ? null : "確認トークンが見つかりません。メール内のリンクをもう一度開いてください。",
  );

  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState({}, "", "/verify-email");
    }
  }, []);

  const handleVerify = async () => {
    if (!token) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.verifyEmail(token);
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
        <p className="mt-3 text-sm leading-relaxed text-[#58605A]">
          下のボタンを押すとメールアドレスの確認が完了し、管理者アカウントが有効になります。
        </p>

        {error && (
          <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
            {error}
          </div>
        )}

        <div className="mt-6 space-y-3">
          {token && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleVerify()}
              className="btn-keycap w-full py-2.5 text-sm font-bold"
            >
              {submitting ? "確認中…" : "確認して登録を完了する"}
            </button>
          )}

          <div className="pt-2 text-center">
            <Link
              to="/login?mode=register"
              className="text-xs text-[#7E857F] underline underline-offset-2 hover:text-[#202622]"
            >
              ログイン・新規登録画面へ戻る
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
