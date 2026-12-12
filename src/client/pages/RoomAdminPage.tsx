import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BookOpen,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Plus,
  Send,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { NotifyConfig, RoomSummary, WordPackDetail } from "../../shared/types";
import { AiImportModal, type ImportedWord } from "../components/AiImportModal";
import { ApiError, api } from "../lib/api";
import { Link, navigate } from "../lib/router";

interface RoomAdminPageProps {
  roomId: string;
}

interface WordDraft {
  display: string;
  reading: string;
  hint: string;
}

export function RoomAdminPage({ roomId }: RoomAdminPageProps) {
  const [room, setRoom] = useState<RoomSummary | null>(null);
  const [packs, setPacks] = useState<WordPackDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"packs" | "webhook" | "settings">("packs");
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Webhook form state
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEnabled, setWebhookEnabled] = useState(true);
  const [notifyConfig, setNotifyConfig] = useState<NotifyConfig | null>(null);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);

  // Room basic settings state
  const [roomName, setRoomName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Pack Editor state
  const [editingPackId, setEditingPackId] = useState<string | "new" | null>(null);
  const [packTitle, setPackTitle] = useState("");
  const [packDesc, setPackDesc] = useState("");
  const [packActive, setPackActive] = useState(true);
  const [notifyOnCreate, setNotifyOnCreate] = useState(true);
  const [wordDrafts, setWordDrafts] = useState<WordDraft[]>([
    { display: "", reading: "", hint: "" },
    { display: "", reading: "", hint: "" },
    { display: "", reading: "", hint: "" },
  ]);
  const [showAiModal, setShowAiModal] = useState(false);
  const [savingPack, setSavingPack] = useState(false);

  const showMessage = (type: "ok" | "err", text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 4500);
  };

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRoomDetail(roomId);
      setRoom(res.room);
      setPacks(res.packs);
      setRoomName(res.room.name);
      setWebhookEnabled(res.room.webhookEnabled || !res.room.webhookUrlHint);
      setNotifyConfig(res.room.notifyConfig);
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "読み込みに失敗しました");
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const copyInviteUrl = async () => {
    if (!room) return;
    await navigator.clipboard.writeText(`${window.location.origin}/r/${room.slug}`);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleSaveWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!room || !notifyConfig) return;
    setSavingWebhook(true);
    try {
      if (webhookUrl.trim() || room.webhookUrlHint) {
        await api.saveWebhook(room.id, {
          url: webhookUrl.trim() || undefined,
          enabled: webhookEnabled,
        });
      }
      await api.updateRoom(room.id, { notifyConfig });
      setWebhookUrl("");
      showMessage("ok", "Webhook・通知設定を保存しました");
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "保存に失敗しました");
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleRemoveWebhook = async () => {
    if (!room || !window.confirm("登録済みのWebhook URLを削除しますか？")) return;
    try {
      await api.saveWebhook(room.id, { remove: true });
      showMessage("ok", "Webhookを削除しました");
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "削除に失敗しました");
    }
  };

  const handleTestWebhook = async () => {
    if (!room) return;
    setTestingWebhook(true);
    try {
      await api.testWebhook(room.id);
      showMessage("ok", "テスト通知を送信しました！Slack / Discord をご確認ください。");
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "テスト送信に失敗しました");
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleSendDigest = async () => {
    if (!room) return;
    setTestingWebhook(true);
    try {
      await api.sendWeeklyDigest(room.id);
      showMessage("ok", "今週のダイジェストを送信しました！");
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "ダイジェスト送信に失敗しました");
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleSaveBasicSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!room) return;
    try {
      await api.updateRoom(room.id, {
        name: roomName.trim(),
        passcode: passcode.trim() ? passcode.trim() : undefined,
      });
      setPasscode("");
      showMessage("ok", "基本設定を保存しました");
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "保存に失敗しました");
    }
  };

  const handleClearPasscode = async () => {
    if (!room) return;
    try {
      await api.updateRoom(room.id, { passcode: null });
      showMessage("ok", "合言葉の制限を解除しました");
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "解除に失敗しました");
    }
  };

  const handleDeleteRoom = async () => {
    if (!room) return;
    if (!window.confirm(`ルーム「${room.name}」と全スコア履歴を完全に削除しますか？`)) return;
    try {
      await api.deleteRoom(room.id);
      navigate("/dashboard");
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "削除に失敗しました");
    }
  };

  // Pack Editor handlers
  const openNewPack = () => {
    setEditingPackId("new");
    setPackTitle("");
    setPackDesc("");
    setPackActive(true);
    setNotifyOnCreate(true);
    setWordDrafts([
      { display: "", reading: "", hint: "" },
      { display: "", reading: "", hint: "" },
      { display: "", reading: "", hint: "" },
    ]);
  };

  const openEditPack = (pack: WordPackDetail) => {
    setEditingPackId(pack.id);
    setPackTitle(pack.title);
    setPackDesc(pack.description);
    setPackActive(pack.isActive);
    setWordDrafts(
      pack.words.map((w) => ({
        display: w.display,
        reading: w.reading,
        hint: w.hint ?? "",
      })),
    );
  };

  const handleAiImported = (imported: ImportedWord[]) => {
    setWordDrafts((prev) => {
      const nonEmpty = prev.filter((w) => w.display.trim() || w.reading.trim());
      return [...nonEmpty, ...imported];
    });
    showMessage("ok", `${imported.length} 問を取り込みました。内容を確認して保存してください。`);
  };

  const handleSavePack = async (e: FormEvent) => {
    e.preventDefault();
    if (!room || !editingPackId) return;
    const cleanedWords = wordDrafts
      .map((w) => ({
        display: w.display.trim(),
        reading: w.reading.trim(),
        hint: w.hint.trim() || null,
      }))
      .filter((w) => w.display && w.reading);

    if (cleanedWords.length < 3) {
      showMessage("err", "お題は最低3問以上入力してください");
      return;
    }

    setSavingPack(true);
    try {
      if (editingPackId === "new") {
        await api.createPack(room.id, {
          title: packTitle.trim(),
          description: packDesc.trim(),
          isActive: packActive,
          notifyOnCreate,
          words: cleanedWords,
        });
        showMessage("ok", "新しいカスタムパックを作成しました！");
      } else {
        await api.updatePack(room.id, editingPackId, {
          title: packTitle.trim(),
          description: packDesc.trim(),
          isActive: packActive,
          words: cleanedWords,
        });
        showMessage("ok", "カスタムパックを更新しました！");
      }
      setEditingPackId(null);
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "パックの保存に失敗しました");
    } finally {
      setSavingPack(false);
    }
  };

  const handleDeletePack = async (pack: WordPackDetail) => {
    if (!room) return;
    if (!window.confirm(`カスタムパック「${pack.title}」を削除しますか？`)) return;
    try {
      await api.deletePack(room.id, pack.id);
      showMessage("ok", "パックを削除しました");
      await loadDetail();
    } catch (err) {
      showMessage("err", err instanceof ApiError ? err.message : "削除に失敗しました");
    }
  };

  if (loading || !room || !notifyConfig) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12 text-center text-sm text-slate-400">
        読み込み中...
      </div>
    );
  }

  const customPacks = packs.filter((p) => p.roomId !== null);
  const presetPacks = packs.filter((p) => p.roomId === null);
  const inviteUrl = `${window.location.origin}/r/${room.slug}`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>管理ルーム一覧へ戻る</span>
      </Link>

      {/* Header */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-white">{room.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="font-mono text-indigo-300">{inviteUrl}</span>
            <button
              type="button"
              onClick={() => void copyInviteUrl()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              {copiedUrl ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              <span>{copiedUrl ? "コピー済" : "招待URLをコピー"}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={`/r/${room.slug}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>プレイ画面</span>
          </Link>
          <Link
            to={`/r/${room.slug}/ranking`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/20"
          >
            <span>ランキング</span>
          </Link>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div
          className={`mt-4 flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium ${
            toast.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-300"
          }`}
        >
          {toast.type === "ok" ? (
            <Check className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="mt-6 flex gap-2 border-b border-slate-800 pb-px">
        <button
          type="button"
          onClick={() => setTab("packs")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-bold transition cursor-pointer ${
            tab === "packs"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <BookOpen className="h-4 w-4" />
          <span>お題パック管理 ({customPacks.length + presetPacks.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("webhook")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-bold transition cursor-pointer ${
            tab === "webhook"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Bell className="h-4 w-4" />
          <span>Slack / Discord 通知</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("settings")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-bold transition cursor-pointer ${
            tab === "settings"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Settings className="h-4 w-4" />
          <span>基本設定</span>
        </button>
      </div>

      {/* TAB 1: PACKS */}
      {tab === "packs" && (
        <div className="mt-6 space-y-6">
          {editingPackId ? (
            <form
              onSubmit={(e) => void handleSavePack(e)}
              className="rounded-2xl border border-indigo-500/40 bg-slate-900/85 p-6 shadow-xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-white">
                  {editingPackId === "new" ? "カスタムお題パックを新規作成" : "カスタムパックを編集"}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAiModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-md transition hover:brightness-110 cursor-pointer"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>AI生成リストを一括インポート</span>
                </button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    パック名 <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={packTitle}
                    onChange={(e) => setPackTitle(e.target.value)}
                    placeholder="例: 機械学習研究室 基礎用語30選"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">説明（任意）</label>
                  <input
                    type="text"
                    value={packDesc}
                    onChange={(e) => setPackDesc(e.target.value)}
                    placeholder="例: 新B4配属時に覚えておきたい用語集"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-5 text-xs text-slate-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={packActive}
                    onChange={(e) => setPackActive(e.target.checked)}
                    className="h-4 w-4 rounded accent-indigo-500"
                  />
                  <span>学生のプレイ画面に表示する</span>
                </label>
                {editingPackId === "new" && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifyOnCreate}
                      onChange={(e) => setNotifyOnCreate(e.target.checked)}
                      className="h-4 w-4 rounded accent-indigo-500"
                    />
                    <span>作成と同時に Slack / Discord へ新パック追加を通知する</span>
                  </label>
                )}
              </div>

              {/* Word rows */}
              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-300">
                    収録ワード一覧（現在 {wordDrafts.filter((w) => w.display && w.reading).length} 問 / 最低3問）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setWordDrafts((prev) => [...prev, { display: "", reading: "", hint: "" }])
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>行を追加</span>
                  </button>
                </div>

                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {wordDrafts.map((row, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2">
                      <input
                        type="text"
                        value={row.display}
                        onChange={(e) =>
                          setWordDrafts((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, display: e.target.value } : w)),
                          )
                        }
                        placeholder="表示テキスト (例: 勾配降下法)"
                        className="col-span-4 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={row.reading}
                        onChange={(e) =>
                          setWordDrafts((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, reading: e.target.value } : w)),
                          )
                        }
                        placeholder="読み (ひらがな・英数字)"
                        className="col-span-4 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-cyan-200 focus:border-indigo-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={row.hint}
                        onChange={(e) =>
                          setWordDrafts((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, hint: e.target.value } : w)),
                          )
                        }
                        placeholder="ひとこと解説 (任意)"
                        className="col-span-3 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 focus:border-indigo-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setWordDrafts((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="col-span-1 flex items-center justify-center rounded-lg text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                        title="削除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-6 flex justify-end gap-2 border-t border-slate-800 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingPackId(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={savingPack}
                  className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingPack ? "保存中..." : "パックを保存"}
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Custom Packs Section */}
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white">研究室・チーム専用カスタムパック</h2>
                  <p className="text-xs text-slate-400">
                    専門用語・論文表現・研究室あるあるをAIで作って追加できます
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openNewPack}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-indigo-500 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  <span>カスタムパックを追加</span>
                </button>
              </div>

              {customPacks.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-8 text-center">
                  <Sparkles className="mx-auto h-7 w-7 text-cyan-400" />
                  <p className="mt-2 text-sm font-bold text-white">
                    まだカスタムお題パックがありません
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    AIプロンプトコピー機能を使えば、研究室の専門用語集を30秒で追加できます。
                  </p>
                  <button
                    type="button"
                    onClick={openNewPack}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    <span>最初のカスタムパックを作成</span>
                  </button>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {customPacks.map((pack) => (
                    <div
                      key={pack.id}
                      className="rounded-xl border border-indigo-500/30 bg-slate-900/75 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-white">{pack.title}</span>
                            {!pack.isActive && (
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                非公開
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-400">{pack.description || "説明なし"}</p>
                          <div className="mt-2 text-[11px] font-medium text-cyan-300">
                            全 {pack.wordCount} 問
                          </div>
                        </div>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => openEditPack(pack)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                            title="編集"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePack(pack)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                            title="削除"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Built-in Preset Packs */}
              <div className="pt-4">
                <h2 className="text-base font-bold text-white">標準プリセットパック</h2>
                <p className="text-xs text-slate-400">
                  すべてのルームで最初からプレイできる標準コースです
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  {presetPacks.map((pack) => (
                    <div
                      key={pack.id}
                      className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
                    >
                      <div className="text-sm font-bold text-slate-100">{pack.title}</div>
                      <p className="mt-1 text-xs text-slate-400">{pack.description}</p>
                      <div className="mt-2 text-[11px] font-medium text-indigo-300">
                        全 {pack.wordCount} 問
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: WEBHOOK & NOTIFICATIONS */}
      {tab === "webhook" && (
        <form onSubmit={(e) => void handleSaveWebhook(e)} className="mt-6 space-y-6">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-6">
            <h2 className="text-base font-bold text-white">Slack / Discord Incoming Webhook 設定</h2>
            <p className="mt-1 text-xs text-slate-400">
              URLはサーバー側で AES-256-GCM 暗号化して保存され、ブラウザへは一切返却されません。
              Slack・Discord のURL形式を自動判別します。
            </p>

            {room.webhookUrlHint && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs">
                <div>
                  <span className="font-bold text-emerald-300">
                    登録済み ({room.webhookProvider?.toUpperCase()}):
                  </span>{" "}
                  <code className="text-slate-200">{room.webhookUrlHint}</code>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingWebhook}
                    onClick={() => void handleTestWebhook()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>テスト送信</span>
                  </button>
                  <button
                    type="button"
                    disabled={testingWebhook}
                    onClick={() => void handleSendDigest()}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                  >
                    週次ダイジェスト送信
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemoveWebhook()}
                    className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    title="Webhookを削除"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}

            <div className="mt-4">
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {room.webhookUrlHint ? "Webhook URLを変更する場合のみ入力" : "Webhook URL"}
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.slack.com/services/... または https://discord.com/api/webhooks/..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <label className="mt-3 flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={webhookEnabled}
                onChange={(e) => setWebhookEnabled(e.target.checked)}
                className="h-4 w-4 rounded accent-indigo-500"
              />
              <span>Webhook通知を有効にする</span>
            </label>
          </div>

          {/* Notification Triggers */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-6">
            <h2 className="text-base font-bold text-white">通知トリガー（通知疲れ防止設定）</h2>
            <div className="mt-4 space-y-3 text-sm">
              {(
                [
                  {
                    key: "onNewLeader",
                    label: "👑 王座交代（今週の1位更新）",
                    desc: "別メンバーがパック内の今週1位を塗り替えた時に通知（おすすめ）",
                  },
                  {
                    key: "onPersonalBest",
                    label: "🔥 自己ベスト更新（クールダウン付）",
                    desc: "初記録、または前回ベストから+5%以上更新時（同一メンバー・パック1日1回まで）",
                  },
                  {
                    key: "onNewPack",
                    label: "🆕 新しいお題パックの追加",
                    desc: "管理者がカスタムパックを追加した時にメンバーへお知らせ",
                  },
                  {
                    key: "onWeeklyDigest",
                    label: "📊 週次ダイジェスト自動送信（毎週金曜17:00 JST）",
                    desc: "今週TOP3・成長賞・最多プレイ賞・研究室合計打鍵数をまとめて投稿",
                  },
                  {
                    key: "onEveryPlay",
                    label: "⌨️ 全プレイ結果を毎回通知",
                    desc: "少人数イベントやテスト時のみON推奨（通常はOFF推奨）",
                  },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-start gap-3 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3.5 cursor-pointer hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={notifyConfig[item.key]}
                    onChange={(e) =>
                      setNotifyConfig((prev) =>
                        prev ? { ...prev, [item.key]: e.target.checked } : prev,
                      )
                    }
                    className="mt-0.5 h-4 w-4 rounded accent-indigo-500"
                  />
                  <div>
                    <div className="text-sm font-bold text-white">{item.label}</div>
                    <div className="text-xs text-slate-400">{item.desc}</div>
                  </div>
                </label>
              ))}
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="submit"
                disabled={savingWebhook}
                className="rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-bold text-white shadow-md hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
              >
                {savingWebhook ? "保存中..." : "Webhook・通知設定を保存"}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: SETTINGS */}
      {tab === "settings" && (
        <div className="mt-6 space-y-6">
          <form
            onSubmit={(e) => void handleSaveBasicSettings(e)}
            className="rounded-2xl border border-slate-800 bg-slate-900/75 p-6 space-y-4"
          >
            <h2 className="text-base font-bold text-white">ルーム基本設定</h2>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">ルーム名</label>
              <input
                type="text"
                required
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                参加時の合言葉（現在: {room.hasPasscode ? "設定済み" : "未設定"}）
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="新しい合言葉を入力（変更する場合のみ）"
                  className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
                />
                {room.hasPasscode && (
                  <button
                    type="button"
                    onClick={() => void handleClearPasscode()}
                    className="rounded-xl border border-slate-700 px-3 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    合言葉を解除
                  </button>
                )}
              </div>
            </div>

            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-500 cursor-pointer"
            >
              基本設定を保存
            </button>
          </form>

          <div className="rounded-2xl border border-rose-500/30 bg-rose-950/15 p-6">
            <h3 className="text-sm font-bold text-rose-300">危険な操作</h3>
            <p className="mt-1 text-xs text-slate-400">
              ルームを削除すると、カスタムパック・参加者・スコア履歴・Webhook設定がすべて削除されます。
            </p>
            <button
              type="button"
              onClick={() => void handleDeleteRoom()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/25 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>このルームを削除する</span>
            </button>
          </div>
        </div>
      )}

      {showAiModal && (
        <AiImportModal
          onClose={() => setShowAiModal(false)}
          onImport={handleAiImported}
        />
      )}
    </div>
  );
}
