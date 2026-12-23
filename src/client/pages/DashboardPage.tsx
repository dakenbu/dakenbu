import { type FormEvent, useEffect, useState } from "react";
import { providerShortName, type AuthUser, type RoomSummary } from "../../shared/types";
import { RoomLinks } from "../components/RoomLinks";
import { ApiError, api } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";
import { Link, navigate, useLocation } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { RoomGuideLink } from "./RoomGuidePage";
import { roomAdminPage } from "./routes";

interface DashboardPageProps {
  user: AuthUser;
  onAccountDeleted: () => void;
}

export function DashboardPage({ user, onAccountDeleted }: DashboardPageProps) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const wantsWebhook = params.get("next") === "webhook";
  const integrationError = params.get("integration_error");

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const loadRooms = async () => {
    setLoading(true);
    if (wantsWebhook) roomAdminPage.hint();
    try {
      const res = await api.listRooms();
      setRooms(res.rooms);
      if (wantsWebhook) {
        if (res.rooms[0]) {
          navigate(`/dashboard/rooms/${res.rooms[0].id}?tab=webhook`);
          return;
        }
        setShowCreate(true);
      } else if (res.rooms.length === 0) {
        // Automatically open room creation form for newly registered admins
        setShowCreate(true);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "ルームの読み込みに失敗しました");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRooms();
  }, [wantsWebhook]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    roomAdminPage.hint();
    try {
      const res = await api.createRoom({
        name: name.trim(),
        passcode: passcode.trim() || undefined,
      });
      setName("");
      setPasscode("");
      setShowCreate(false);
      navigate(`/dashboard/rooms/${res.room.id}?setup=invite`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "ルーム作成に失敗しました");
    } finally {
      setCreating(false);
    }
  };

  const copyInviteUrl = async (room: RoomSummary) => {
    const url = `${siteOrigin()}/r/${room.slug}`;
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedId(room.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } else {
      setError(`自動コピーできなかったため、こちらのURLを手動でコピーしてください： ${url}`);
    }
  };

  const handleDeleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (deletingAccount) return;
    if (!window.confirm("アカウントと管理している全ルーム・スコア履歴を完全に削除します。よろしいですか？")) {
      return;
    }
    setDeleteError("");
    setDeletingAccount(true);
    try {
      await api.deleteAccount({ password: deletePassword || undefined });
      onAccountDeleted();
      navigate("/");
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : "アカウントを削除できたか確認できませんでした。画面を更新してください。");
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-5 py-10 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#202622] pb-4">
        <div>
          <h1 className="text-2xl font-bold text-[#202622]">{user.name} の管理ルーム</h1>
          <p className="mt-1 text-xs text-[#58605A]">{user.email}</p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreate((s) => !s);
            setError(null);
          }}
          className="btn-keycap px-4 py-2 text-sm font-bold"
        >
          ＋ 新しいルームを作る
        </button>
      </div>

      {integrationError && (
        <p className="mt-4 text-sm text-[#B83B2A]" role="alert">
          {integrationError === "cancelled"
            ? "連携をキャンセルしました。"
            : "連携を確認できませんでした。ルームの通知設定からもう一度お試しください。"}
        </p>
      )}

      {error && (
        <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-4 py-2.5 text-sm text-[#B83B2A]">
          {error}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="mt-6 border border-[#B8B4A4] bg-[#FCFBF7] p-6"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-bold text-[#202622]">新しいルームを作成</h2>
            <RoomGuideLink />
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-[#202622]">
                ルーム名（研究室・チーム名）
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例：藤本研究室 打鍵部"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#202622]">
                合言葉（任意・空欄ならURLのみで参加可）
              </label>
              <input
                type="text"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="例：lab2026"
                aria-describedby="room-ranking-notice"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
              />
            </div>
          </div>
          <p id="room-ranking-notice" className="mt-3 text-xs leading-relaxed text-ink-muted">
            番付は入室前でも閲覧できます。
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-sm border border-[#B8B4A4] px-4 py-2 text-xs font-bold text-[#58605A] hover:bg-[#EFECE2] cursor-pointer"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-sm bg-[#176448] px-5 py-2 text-xs font-bold text-[#F7F6F0] hover:bg-[#114D37] disabled:opacity-50 cursor-pointer"
            >
              {creating ? "作成中…" : "作成してメンバーを招待"}
            </button>
          </div>
        </form>
      )}

      <div className="mt-6">
        {loading ? (
          <div className="py-12 text-center text-sm text-[#7E857F]">読み込み中…</div>
        ) : rooms.length === 0 ? (
          <div className="border-b border-[#D6D3C7] py-14 text-center">
            <p className="text-base font-bold text-[#202622]">まだルームがありません</p>
            <p className="mt-1 text-sm text-[#58605A]">
              ルームを作成すると、招待URLの発行と Slack / Discord / Teams / Google Chat 通知の設定ができます。
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-5 rounded-sm bg-[#176448] px-5 py-2.5 text-sm font-bold text-[#F7F6F0] hover:bg-[#114D37] cursor-pointer"
            >
              最初のルームを作る
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#D6D3C7] border-b border-[#D6D3C7]">
            {rooms.map((room) => (
              <div
                key={room.id}
                className="flex flex-col justify-between gap-4 py-5 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex flex-wrap items-baseline gap-3">
                    <h3 className="text-lg font-bold text-[#202622]">{room.name}</h3>
                    <span className="font-mono text-xs text-[#58605A]">
                      {room.webhookEnabled && room.webhookProvider
                        ? `${providerShortName(room.webhookProvider)} 通知中`
                        : "通知未設定"}
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-[#58605A]">
                    <span>参加者 {room.memberCount} 名</span>
                    <span>累計 {room.totalPlays} プレイ</span>
                    <span className="font-mono text-[#7E857F]">/r/{room.slug}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => void copyInviteUrl(room)}
                    className="rounded-sm border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-1.5 font-bold text-[#202622] hover:bg-[#EFECE2] cursor-pointer"
                  >
                    {copiedId === room.id ? "URLをコピー済み" : "招待URLをコピー"}
                  </button>
                  <RoomLinks slug={room.slug} rankingLabel="番付" />
                  <Link
                    {...roomAdminPage.intent}
                    to={`/dashboard/rooms/${room.id}`}
                    className="rounded-sm bg-[#176448] px-3.5 py-1.5 font-bold text-[#F7F6F0] hover:bg-[#114D37]"
                  >
                    設定・お題管理
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Account Deletion Section */}
      <section className="mt-14 border-t border-[#D6D3C7] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#202622]">アカウント管理</h2>
            <p className="mt-0.5 text-xs text-[#58605A]">
              アカウントを削除すると、管理している全ルーム・カスタム問題集・スコア履歴も同時に削除されます。
            </p>
          </div>
          {!showDeleteAccount && (
            <button
              type="button"
              onClick={() => {
                setShowDeleteAccount(true);
                setError(null);
              }}
              className="rounded-sm border border-[#B83B2A] bg-[#FBECE9] px-3.5 py-1.5 text-xs font-bold text-[#B83B2A] hover:bg-[#f6dad4] cursor-pointer"
            >
              アカウントを削除
            </button>
          )}
        </div>

        {showDeleteAccount && (
          <form
            onSubmit={(e) => void handleDeleteAccount(e)}
            className="mt-4 max-w-md border border-[#B83B2A]/40 bg-[#FBECE9]/60 p-4"
          >
            <p className="text-xs font-bold text-[#B83B2A]">
              この操作は取り消せません。確認のためパスワードを入力してください（Googleログインのみの方は空欄のまま実行できます）。
            </p>
            <input
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="現在のパスワード"
              className="mt-3 w-full border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 text-sm text-[#202622] focus:border-[#B83B2A] focus:outline-none"
            />
            {deleteError && <p role="alert" className="mt-3 text-sm font-bold text-shu">{deleteError}</p>}
            <div className="mt-3 flex items-center gap-2">
              <button
                type="submit"
                disabled={deletingAccount}
                className="rounded-sm bg-[#B83B2A] px-4 py-2 text-xs font-bold text-[#F7F6F0] hover:bg-[#992f21] disabled:opacity-50 cursor-pointer"
              >
                {deletingAccount ? "削除中…" : "完全に削除する"}
              </button>
              <button
                type="button"
                disabled={deletingAccount}
                onClick={() => {
                  setShowDeleteAccount(false);
                  setDeletePassword("");
                  setDeleteError("");
                }}
                className="rounded-sm border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 text-xs font-bold text-[#58605A] hover:bg-[#EFECE2] cursor-pointer"
              >
                キャンセル
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
