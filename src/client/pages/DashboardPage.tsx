import {
  AlertCircle,
  Bell,
  Check,
  Copy,
  ExternalLink,
  Plus,
  Settings,
  Trophy,
  Users,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { AuthUser, RoomSummary } from "../../shared/types";
import { ApiError, api } from "../lib/api";
import { Link, navigate } from "../lib/router";

interface DashboardPageProps {
  user: AuthUser;
}

export function DashboardPage({ user }: DashboardPageProps) {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadRooms = async () => {
    setLoading(true);
    try {
      const res = await api.listRooms();
      setRooms(res.rooms);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "ルームの読み込みに失敗しました");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRooms();
  }, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const res = await api.createRoom({
        name: name.trim(),
        passcode: passcode.trim() || undefined,
      });
      setName("");
      setPasscode("");
      setShowCreate(false);
      navigate(`/dashboard/rooms/${res.room.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "ルーム作成に失敗しました");
    } finally {
      setCreating(false);
    }
  };

  const copyInviteUrl = async (room: RoomSummary) => {
    const url = `${window.location.origin}/r/${room.slug}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(room.id);
    window.setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
            ADMIN DASHBOARD · {user.plan.toUpperCase()} PLAN
          </div>
          <h1 className="mt-1 text-2xl font-extrabold text-white">
            {user.name} さんの管理ルーム
          </h1>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreate((s) => !s);
            setError(null);
          }}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-md shadow-indigo-500/20 transition hover:brightness-110 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>新しいルームを作成</span>
        </button>
      </div>

      {error && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Create Room Card */}
      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="mt-6 rounded-2xl border border-indigo-500/40 bg-slate-900/90 p-6 shadow-xl"
        >
          <h2 className="text-base font-bold text-white">新しい研究室・チームルームを作成</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                ルーム名 <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例: 〇〇研究室タイピング部"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                参加時の合言葉（任意・空欄ならURLのみで参加可）
              </label>
              <input
                type="text"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="例: lab2026"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
            >
              {creating ? "作成中..." : "作成して設定画面へ"}
            </button>
          </div>
        </form>
      )}

      {/* Room List */}
      <div className="mt-8">
        {loading ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
            読み込み中...
          </div>
        ) : rooms.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-12 text-center">
            <p className="text-base font-bold text-white">まだルームがありません</p>
            <p className="mt-1 text-sm text-slate-400">
              「新しいルームを作成」から研究室用の招待URLとSlack通知を1分でセットアップできます。
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-500 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>最初のルームを作る</span>
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {rooms.map((room) => (
              <div
                key={room.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg transition hover:border-slate-700"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-lg font-extrabold text-white">{room.name}</h3>
                    {room.webhookEnabled && room.webhookProvider ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                        <Bell className="h-3 w-3" />
                        {room.webhookProvider.toUpperCase()} 連携中
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-400">
                        Webhook 未設定
                      </span>
                    )}
                  </div>

                  <div className="mt-3 flex items-center gap-4 text-xs text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3.5 w-3.5 text-cyan-400" />
                      参加者 {room.memberCount} 名
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Trophy className="h-3.5 w-3.5 text-amber-400" />
                      累計 {room.totalPlays} プレイ
                    </span>
                  </div>

                  {/* Invite URL pill */}
                  <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                    <span className="truncate font-mono text-xs text-slate-300">
                      /r/{room.slug}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyInviteUrl(room)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      {copiedId === room.id ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          <span>コピー済</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>招待URL</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-4">
                  <Link
                    to={`/dashboard/rooms/${room.id}`}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-indigo-500"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>設定・お題管理</span>
                  </Link>
                  <Link
                    to={`/r/${room.slug}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>プレイ</span>
                  </Link>
                  <Link
                    to={`/r/${room.slug}/ranking`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-slate-800"
                  >
                    <Trophy className="h-3.5 w-3.5" />
                    <span>順位</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
