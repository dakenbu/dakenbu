import { type FormEvent, useEffect, useState } from "react";
import { ApiError } from "../lib/api";

interface GoogleChatSetupModalProps {
  hasExistingWebhook: boolean;
  isReplacingGoogleChat: boolean;
  onClose: () => void;
  onSaveWebhookUrl: (url: string) => Promise<void>;
}

export function GoogleChatSetupModal({
  hasExistingWebhook,
  isReplacingGoogleChat,
  onClose,
  onSaveWebhookUrl,
}: GoogleChatSetupModalProps) {
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Google Chat の Webhook URL を貼り付けてください。");
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      setError("有効な URL 形式で入力してください。");
      return;
    }

    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== "chat.googleapis.com" ||
      !/^\/v1\/spaces\/[A-Za-z0-9_-]+\/messages$/.test(parsed.pathname) ||
      !parsed.searchParams.get("key") ||
      !parsed.searchParams.get("token")
    ) {
      setError(
        "Google Chat のスペースで発行した Webhook URL（https://chat.googleapis.com/v1/spaces/.../messages?key=...&token=...）を末尾まで貼り付けてください。",
      );
      return;
    }

    if (
      hasExistingWebhook &&
      !window.confirm(
        "現在の通知先を置き換えます。今後の通知は新しい通知先にだけ届きます。保存しますか？",
      )
    ) {
      return;
    }

    setError(null);
    setSaving(true);
    try {
      await onSaveWebhookUrl(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "保存に失敗しました。もう一度お試しください。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#202622]/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gchat-setup-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden border border-[#B8B4A4] bg-[#F7F6F0]"
      >
        <div className="flex items-center justify-between border-b border-[#D6D3C7] px-6 py-4">
          <h3 id="gchat-setup-title" className="text-base font-bold text-[#202622]">
            {isReplacingGoogleChat ? "Google Chat 連携先を変更" : "Google Chat に追加"}
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="text-sm text-[#58605A] hover:text-[#202622] disabled:opacity-50 cursor-pointer"
          >
            閉じる
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-6">
          <p className="text-xs leading-relaxed text-[#58605A]">
            Google Chat のスペースで発行した Webhook URL を貼り付けて連携します。
            詳しい発行手順は{" "}
            <a
              href="/guide/google-chat"
              target="_blank"
              rel="noopener noreferrer"
              className="font-bold text-[#176448] underline"
            >
              Google Chat 連携ガイド（別タブ）
            </a>{" "}
            をご覧ください。
          </p>

          <div>
            <label
              htmlFor="gchat-webhook-url"
              className="mb-1 block text-xs font-bold text-[#202622]"
            >
              Google Chat の Webhook URL
            </label>
            <input
              id="gchat-webhook-url"
              type="password"
              autoComplete="off"
              autoFocus
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError(null);
              }}
              placeholder="https://chat.googleapis.com/v1/spaces/.../messages?key=...&token=..."
              className="w-full border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 font-mono text-xs text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
            />
            <p className="mt-1 text-xs text-[#58605A]">
              URL はサーバー側で暗号化して保存します。保存後、「テスト送信」で動作確認できます。
            </p>
            {error && (
              <div className="mt-2 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3 py-2 text-xs leading-relaxed text-[#B83B2A]">
                {error}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#D6D3C7] px-6 py-4">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-sm border border-[#B8B4A4] px-4 py-2 text-xs font-bold text-[#58605A] hover:bg-[#EFECE2] disabled:opacity-50 cursor-pointer"
          >
            キャンセル
          </button>
          <button
            type="submit"
            disabled={!url.trim() || saving}
            className="btn-keycap px-5 py-2 text-xs font-bold"
          >
            {saving ? "保存中…" : isReplacingGoogleChat ? "連携先を更新" : "Google Chat に連携する"}
          </button>
        </div>
      </form>
    </div>
  );
}
