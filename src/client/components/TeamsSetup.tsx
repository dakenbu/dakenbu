import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { TeamsLinkCodeResponse } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";

interface TeamsSetupModalProps {
  roomId: string;
  notificationVersion: string;
  onCodeError: (err: unknown) => void;
  teamsAppEnabled: boolean;
  teamsAppInstallUrl: string | null;
  hasExistingWebhook: boolean;
  isReplacingTeams: boolean;
  onClose: () => void;
  onSaveWebhookUrl: (url: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function TeamsSetupModal({
  roomId,
  notificationVersion,
  onCodeError,
  teamsAppEnabled,
  teamsAppInstallUrl,
  hasExistingWebhook,
  isReplacingTeams,
  onClose,
  onSaveWebhookUrl,
  onRefresh,
}: TeamsSetupModalProps) {
  const [linkData, setLinkData] = useState<TeamsLinkCodeResponse | null>(null);
  const [loadingCode, setLoadingCode] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = saving || refreshing;

  const issuing = useRef<AbortController | null>(null);
  const issueCode = useCallback(async () => {
    issuing.current?.abort();
    const request = new AbortController();
    issuing.current = request;
    setLoadingCode(true);
    setLinkData(null);
    setError(null);
    try {
      const res = await api.createTeamsLinkCode(roomId, notificationVersion, request.signal);
      if (!request.signal.aborted) setLinkData(res);
    } catch (err) {
      if (request.signal.aborted) return;
      onCodeError(err);
      setError(err instanceof ApiError ? err.message : "連携コードの発行に失敗しました。");
    } finally {
      if (!request.signal.aborted) setLoadingCode(false);
    }
  }, [roomId, notificationVersion, onCodeError]);

  useEffect(() => {
    if (teamsAppEnabled) {
      void issueCode();
    }
    return () => issuing.current?.abort();
  }, [teamsAppEnabled, issueCode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  const handleCopyCommand = async () => {
    if (!linkData) return;
    const ok = await copyToClipboard(linkData.command);
    if (ok) {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 2000);
    }
  };

  const handleConfirmLinked = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
      onClose();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmitWebhook = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Teams の Webhook URL を貼り付けてください。");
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
      !parsed.hostname.endsWith(".environment.api.powerplatform.com")
    ) {
      setError(
        "Teams のワークフローで発行した Webhook URL（.environment.api.powerplatform.com）を末尾まで貼り付けてください。",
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

  const installUrl = linkData?.installUrl ?? teamsAppInstallUrl;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#202622]/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="teams-setup-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden border border-[#B8B4A4] bg-[#F7F6F0]">
        <div className="flex items-center justify-between gap-2 border-b border-[#D6D3C7] px-6 py-4">
          <h3 id="teams-setup-title" className="text-base font-bold text-[#202622]">
            {isReplacingTeams ? "Microsoft Teams 連携先を変更" : "Microsoft Teams に追加"}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="shrink-0 text-sm text-[#58605A] hover:text-[#202622] disabled:opacity-50 cursor-pointer"
          >
            閉じる
          </button>
        </div>

        {teamsAppEnabled ? (
          <>
            <div className="space-y-5 overflow-y-auto p-6">
              <p className="text-xs leading-relaxed text-[#58605A]">
                Teams の通知先チャネルに「打鍵部」アプリを追加し、下の連携コマンドを送信するだけで連携できます。
                {hasExistingWebhook && "（新しく連携すると、以前の通知先には届かなくなります）"}
              </p>

              <ol className="list-decimal space-y-4 pl-5 text-xs leading-6 text-[#202622] marker:font-bold marker:text-[#176448]">
                <li>
                  <strong>チームに「打鍵部」アプリを追加する</strong>
                  {installUrl && (
                    <div className="mt-2">
                      <a
                        href={installUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-scissor-light text-xs"
                      >
                        <span className="px-4 py-2">Teams で「打鍵部」を開く（別タブ）</span>
                      </a>
                    </div>
                  )}
                </li>
                <li>
                  <strong>通知先チャネルで連携コマンドを送信する</strong>
                  <div className="mt-2 border border-[#D6D3C7] bg-[#FCFBF7] p-3">
                    {loadingCode ? (
                      <div className="font-mono text-xs text-[#7E857F]">連携コードを発行中…</div>
                    ) : linkData ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <code className="font-mono text-sm font-bold text-[#176448]">
                            {linkData.command}
                          </code>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyCommand()}
                              className="btn-scissor text-xs"
                            >
                              <span className="px-3 py-1.5">{copiedCmd ? "コピーしました" : "コマンドをコピー"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void issueCode()}
                              className="btn-scissor-light text-xs"
                            >
                              <span className="px-2.5 py-1.5">再発行</span>
                            </button>
                          </div>
                        </div>
                        <p className="mt-2 text-[11px] text-[#7E857F]">
                          有効期限：10分間（1回限り有効）。送信後、Bot から完了メッセージが届きます。
                        </p>
                      </>
                    ) : (
                      <button type="button" className="font-bold text-pine underline" onClick={() => void issueCode()}>
                        連携コードを再発行
                      </button>
                    )}
                  </div>
                </li>
              </ol>

              {error && (
                <div className="border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3 py-2 text-xs leading-relaxed text-[#B83B2A]">
                  {error}
                </div>
              )}

              <p className="border-t border-[#D6D3C7] pt-3 text-xs leading-relaxed text-[#58605A]">
                組織の制限で Teams アプリを追加できない場合は、
                <a
                  href="/guide/teams#workflows"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-[#176448] underline"
                >
                  Workflows 連携手順（別タブ）
                </a>
                を確認のうえ、設定画面下の「Webhook URL を手動で入力する」から登録してください。
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#D6D3C7] px-6 py-4">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="btn-scissor-light text-xs"
              >
                <span className="px-4 py-2">閉じる</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmLinked()}
                className="btn-keycap px-5 py-2 text-xs font-bold"
              >
                {refreshing ? "確認中…" : "連携状態を更新"}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => void handleSubmitWebhook(e)} className="flex min-h-0 flex-1 flex-col">
            <div className="space-y-4 overflow-y-auto p-6">
              <p className="text-xs leading-relaxed text-[#58605A]">
                Microsoft Teams の「ワークフロー（Workflows）」で発行した Webhook URL を登録して連携します。
                詳しい取得手順は{" "}
                <a
                  href="/guide/teams#workflows"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-[#176448] underline"
                >
                  Microsoft Teams 連携ガイド（別タブ）
                </a>{" "}
                をご覧ください。
              </p>

              <div>
                <label
                  htmlFor="teams-webhook-url"
                  className="mb-1 block text-xs font-bold text-[#202622]"
                >
                  Teams の Webhook URL
                </label>
                <input
                  id="teams-webhook-url"
                  type="password"
                  autoComplete="off"
                  autoFocus
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="コピーした Workflows の Webhook URL を末尾まで貼り付け"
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

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#D6D3C7] px-6 py-4">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="btn-scissor-light text-xs"
              >
                <span className="px-4 py-2">キャンセル</span>
              </button>
              <button
                type="submit"
                disabled={!url.trim() || saving}
                className="btn-keycap px-5 py-2 text-xs font-bold"
              >
                {saving ? "保存中…" : isReplacingTeams ? "連携先を更新" : "Teams に連携する"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
