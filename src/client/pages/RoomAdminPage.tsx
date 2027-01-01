import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isTeamsProvider,
  providerDisplayName,
  type NotifyConfig,
  type WordPackDetail,
} from "../../shared/types";
import { normalizeWordReading, ROOM_PACK_LIMITS, samePackWords, wordReadingError, type WordDraft } from "../../shared/csv-import";
import { AiImportModal } from "../components/AiImportModal";
import { AdminLoadError } from "../components/AdminLoadError";
import { GoogleChatSetupModal } from "../components/GoogleChatSetup";
import { RankingKeySettings } from "../components/RankingKeySettings";
import { RoomSetup, setupStep } from "../components/RoomSetup";
import { RoomLinks } from "../components/RoomLinks";
import { TeamsSetupModal } from "../components/TeamsSetup";
import { ApiError, api } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";
import { Link, navigate, useLocation } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { RoomGuideLink } from "./room-guide";

type RoomDetail = Awaited<ReturnType<typeof api.getRoomDetail>>;
type NotificationDraft = { version: string; url: string; enabled: boolean; config: NotifyConfig };

interface RoomAdminPageProps {
  roomId: string;
}

function isRejection(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status < 500 && err.status !== 408;
}

export default function RoomAdminPage({ roomId }: RoomAdminPageProps) {
  const { search } = useLocation();
  const setup = setupStep(search);
  const initialTab = (() => {
    const q = new URLSearchParams(search).get("tab");
    return q === "packs" || q === "settings" ? q : "webhook";
  })();

  const [detail, setDetail] = useState<RoomDetail>();
  const room = detail?.room;
  const detailRequest = useRef<AbortController | null>(null);
  const active = useRef(false);
  const [loadError, setLoadError] = useState<{ status: number; context?: string }>();
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"packs" | "webhook" | "settings">(initialTab);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [notificationDraft, setNotificationDraft] = useState<NotificationDraft>();
  const [notificationError, setNotificationError] = useState("");
  const savedNotifications = detail && {
    version: detail.notificationVersion, url: "",
    enabled: detail.room.webhookEnabled || !detail.room.webhookUrlHint, config: detail.room.notifyConfig,
  };
  const notifications = notificationDraft ?? savedNotifications;
  const staleDraft = notifications?.version !== detail?.notificationVersion;
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [deliveryWarning, setDeliveryWarning] = useState("");
  const destinationVersion = useRef(0);
  const resetDelivery = useCallback(() => {
    destinationVersion.current++;
    setTestingWebhook(false);
    setDeliveryWarning("");
  }, []);
  // A destination can also change through OAuth or the Teams link flow.
  // Saving just the event preferences must keep any pending warning.
  useEffect(resetDelivery, [resetDelivery, room?.webhookVersion, room?.webhookProvider, room?.webhookUrlHint,
    room?.webhookWorkspaceName, room?.webhookChannelLabel]);

  const [nameDraft, setNameDraft] = useState<string>();
  const roomName = nameDraft ?? room?.name ?? "";
  const [passcode, setPasscode] = useState("");
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [deletingRoom, setDeletingRoom] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  // A refresh of the room must not advance the version of a draft already on screen.
  const [editingPack, setEditingPack] = useState<WordPackDetail | "new" | null>(null);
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
  const [showTeamsModal, setShowTeamsModal] = useState(false);
  const [showGoogleChatModal, setShowGoogleChatModal] = useState(false);
  const [savingPack, setSavingPack] = useState(false);
  const [deletingPack, setDeletingPack] = useState(false);
  const [packDeleteError, setPackDeleteError] = useState("");
  const [saveCheck, setSaveCheck] = useState<{ message: string; checked: boolean } | null>(null);
  const needsCheck = editingPack === "new" && saveCheck?.checked === false;

  const toastTimer = useRef<number>(undefined);
  const showMessage = (type: "ok" | "err", text: string) => {
    if (!active.current) return;
    setToast({ type, text });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4500);
  };

  // A pack can disappear or hit its own quota without revoking room access.
  // For those responses recheck the room, never clear an unrelated draft.
  const rejectAccess = useCallback((err: unknown, pack = false) => {
    if (!(err instanceof ApiError) || !(err.status === 401 || (!pack && [403, 404].includes(err.status)))) return false;
    active.current = false;
    detailRequest.current?.abort();
    setDetail(undefined);
    setNotificationDraft(undefined);
    setPasscode("");
    setLoadError({ status: err.status });
    setLoading(false);
    return true;
  }, []);

  const loadDetail = useCallback(async (context?: string) => {
    if (!active.current) return;
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setLoading(true);
    setLoadError(undefined);
    try {
      const latest = await api.getRoomDetail(roomId, request.signal);
      if (request.signal.aborted) return;
      setDetail(latest);
      return latest;
    } catch (err) {
      if (request.signal.aborted || rejectAccess(err)) return;
      setLoadError({ status: err instanceof ApiError ? err.status : 0, context });
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [roomId, rejectAccess]);

  const handleCodeError = useCallback((err: unknown) => {
    if (rejectAccess(err)) return;
    if (err instanceof ApiError && err.status === 409) {
      setShowTeamsModal(false);
      setNotificationError(err.message);
      void loadDetail();
    }
  }, [loadDetail, rejectAccess]);

  useLayoutEffect(() => {
    active.current = true;
    void loadDetail();
    return () => {
      active.current = false;
      detailRequest.current?.abort();
      window.clearTimeout(toastTimer.current);
    };
  }, [loadDetail]);

  const blocked = loading || loadError !== undefined;

  // Surface OAuth callback status messages cleanly
  useEffect(() => {
    const params = new URLSearchParams(search);
    const connected = params.get("connected");
    const intErr = params.get("integration_error");
    if (connected === "slack") {
      showMessage("ok", "Slack との連携が完了しました。「テスト送信」で動作確認できます。");
    } else if (connected === "discord") {
      showMessage("ok", "Discord との連携が完了しました。「テスト送信」で動作確認できます。");
    } else if (intErr) {
      const map: Record<string, string> = {
        cancelled: "連携がキャンセルされました。",
        notification_conflict: "通知設定が変更されたため連携しませんでした。最新の設定を確認してください。",
        slack_unconfigured: "Slack App の認証情報が未設定です。",
        discord_unconfigured: "Discord App の認証情報が未設定です。",
        invalid_state: "認証セッションの有効期限が切れました。もう一度お試しください。",
      };
      showMessage("err", map[intErr] ?? "連携処理に失敗しました。もう一度お試しください。");
    }
  }, [search]);

  const copyInviteUrl = async () => {
    if (!room) return;
    const url = `${siteOrigin()}/r/${room.slug}`;
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } else {
      showMessage("err", `自動コピーできなかったため、URL欄から手動でコピーしてください： ${url}`);
    }
  };

  const saveNotifications = async (
    change: Omit<Parameters<typeof api.saveNotifications>[1], "version">, success: string, modal = false,
  ) => {
    if (!room || !notifications || staleDraft || blocked || savingWebhook || (notificationDraft && (modal || change.remove))) return;
    setSavingWebhook(true);
    setNotificationError("");
    let resultNotice: string | undefined;
    try {
      await api.saveNotifications(room.id, { version: notifications.version, ...change });
      if (change.url || change.remove) resetDelivery();
      showMessage("ok", success);
    } catch (err) {
      if (rejectAccess(err)) return;
      // Keep a rejected input editable. If the write may have reached D1
      // or the version is stale, show only the server's current choices.
      if (isRejection(err) && err.status !== 409) {
        if (modal) throw err;
        setNotificationError(err.message);
        return;
      }
      const conflict = err instanceof ApiError && err.status === 409;
      const result = conflict ? "通知設定が変更されていたため保存しませんでした。" : "通知設定の保存結果を確認できませんでした。";
      if (change.url) {
        resultNotice = result + "URLの入力欄は空になりました。";
        const settings = setup ? "連携状況" : "連携状況と通知条件";
        setNotificationError(resultNotice + `再取得後に${settings}を確認し、通知先を変更する場合だけURLをもう一度入力してください。`);
      } else {
        setNotificationError(result + (conflict ? "最新の設定を確認してください。" : "再取得した通知先と通知条件を確認してください。"));
      }
    } finally {
      setSavingWebhook(false);
    }
    setNotificationDraft(undefined);
    await loadDetail(resultNotice);
    if (active.current) window.scrollTo({ top: 0 });
  };

  const handleSaveWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!room || !notifications) return;
    const url = notifications.url.trim() || undefined;
    if (url && room.webhookUrlHint &&
        !window.confirm("現在の通知先を置き換えます。今後の通知は新しい通知先にだけ届きます。保存しますか？")) return;
    await saveNotifications({
      url, enabled: url || room.webhookUrlHint ? notifications.enabled : undefined,
      notifyConfig: setup ? undefined : notifications.config,
    }, "Webhook・通知設定を保存しました");
  };

  const connectWebhook = (provider: string, url: string) => saveNotifications({ url, enabled: true },
    `${provider} との連携が完了しました。「テスト送信」で動作確認できます。`, true);

  const handleRemoveWebhook = async () => {
    if (!room || !window.confirm("登録済みのWebhook URLを削除しますか？")) return;
    await saveNotifications({ remove: true }, "Webhookを削除しました");
  };

  const sendNotification = async (kind: "test" | "digest") => {
    if (!room || blocked || staleDraft || savingWebhook || testingWebhook || deliveryWarning) return;
    const destination = destinationVersion.current;
    setTestingWebhook(true);
    try {
      const send = kind === "test" ? api.testWebhook : api.sendWeeklyDigest;
      await send(room.id, room.webhookVersion);
      if (destination !== destinationVersion.current) return;
      if (kind === "test") {
        showMessage("ok", isTeamsProvider(room.webhookProvider)
          ? "Teams が送信を受け付けました。チャネルに「打鍵部｜接続テスト」が届いたか確認してください。"
          : "テスト通知を送信しました。通知先をご確認ください。");
      } else {
        showMessage("ok", isTeamsProvider(room.webhookProvider)
          ? "Teams が週次まとめを受け付けました。チャネルでご確認ください。"
          : "今週のダイジェストを送信しました。");
      }
    } catch (err) {
      if (destination !== destinationVersion.current || rejectAccess(err)) return;
      if (err instanceof ApiError && err.status === 409) {
        setNotificationError(err.message);
        await loadDetail();
        return;
      }
      // An HTTP 400 may itself carry a missing provider receipt. If its
      // body was lost, the status alone cannot establish a refusal.
      if (isRejection(err) && err.code !== "delivery_unconfirmed" &&
          !(err.status === 400 && err.code === "response_unreadable")) showMessage("err", err.message);
      else setDeliveryWarning(kind === "test" ? "テスト通知" : "週次まとめ");
    } finally {
      if (destination === destinationVersion.current) setTestingWebhook(false);
    }
  };

  const refreshBasicSettings = async (err: unknown, context: string) => {
    if (rejectAccess(err)) throw err;
    const latest = await loadDetail(context);
    if (!latest) throw new Error("unconfirmed");
    return latest.room;
  };

  const saveBasicSettings = async (clearPasscode = false) => {
    if (!room || settingsBusy || blocked) return;
    const nextPasscode = clearPasscode ? null : passcode.trim() || undefined;
    let resultNotice: string | undefined;
    setSettingsBusy(true);
    setSettingsError("");
    try {
      await api.updateRoom(room.id, {
        name: clearPasscode ? undefined : roomName.trim(),
        passcode: nextPasscode,
      });
      setPasscode("");
      if (!clearPasscode) setNameDraft(undefined);
      showMessage("ok", clearPasscode ? "合言葉の制限を解除しました" : "基本設定を保存しました");
    } catch (err) {
      if (rejectAccess(err)) return;
      if (isRejection(err) && err.status !== 409) {
        setSettingsError(err.message);
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        setSettingsError(err.message);
      } else {
        resultNotice = "保存結果を確認できませんでした。入力内容は残っています。";
        setSettingsError(resultNotice + "設定を再取得したら、ページ上部のルーム名と合言葉欄の「現在」（設定の有無）をご確認ください。");
      }
    } finally {
      setSettingsBusy(false);
    }
    await loadDetail(resultNotice);
  };

  const handleDeleteRoom = async () => {
    if (!room || blocked || deletingRoom) return;
    if (!window.confirm(`ルーム「${room.name}」と全スコア履歴を削除しますか？`)) return;
    setDeleteError("");
    setDeletingRoom(true);
    try {
      await api.deleteRoom(room.id);
      if (active.current) navigate("/dashboard");
    } catch (err) {
      if (rejectAccess(err)) return;
      setDeleteError(err instanceof ApiError ? err.message : "ルームを削除できたか確認できませんでした。画面を更新してください。");
    } finally {
      setDeletingRoom(false);
    }
  };

  const openNewPack = () => {
    setSaveCheck(null);
    setEditingPack("new");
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
    setSaveCheck(null);
    setEditingPack(pack);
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

  const hasInput = (w: WordDraft) => Boolean(w.display.trim() || w.reading.trim() || w.hint.trim());
  const usedRows = wordDrafts.filter(hasInput);
  const handleAiImported = (imported: WordDraft[]) => {
    setWordDrafts(prev => [...prev.filter(hasInput), ...imported]);
    showMessage("ok", `${imported.length} 問を取り込みました。内容を確認して保存してください。`);
  };

  const handleSavePack = async (e: FormEvent) => {
    e.preventDefault();
    if (!room || blocked || !editingPack || savingPack || needsCheck) return;
    const original = editingPack === "new" ? undefined : editingPack;
    const metadataOnly = original && samePackWords(original.words, usedRows);
    const validate = !metadataOnly || (!original.isActive && packActive);
    const cleanedWords: Array<{ display: string; reading: string; hint: string | null }> = [];
    for (const [index, draft] of (validate ? wordDrafts : []).entries()) {
      const display = draft.display.trim();
      const reading = normalizeWordReading(draft.reading);
      const hint = draft.hint.trim() || null;
      if (!display && !reading && !hint) continue;
      const error = !display ? "表示テキストが空です" : wordReadingError(reading);
      if (error) {
        showMessage("err", `${index + 1}問目の${error}`);
        return;
      }
      cleanedWords.push({ display, reading, hint });
    }

    if (validate && (cleanedWords.length < ROOM_PACK_LIMITS.min || cleanedWords.length > ROOM_PACK_LIMITS.max)) {
      showMessage("err", `お題は${ROOM_PACK_LIMITS.min}〜${ROOM_PACK_LIMITS.max}問で入力してください`);
      return;
    }

    setSavingPack(true);
    try {
      if (editingPack === "new") {
        await api.createPack(room.id, {
          title: packTitle.trim(),
          description: packDesc.trim(),
          isActive: packActive,
          notifyOnCreate,
          words: cleanedWords,
        });
        showMessage("ok", "カスタム問題集を作成しました");
      } else {
        await api.updatePack(room.id, editingPack.id, {
          editVersion: editingPack.editVersion,
          title: packTitle.trim(),
          description: packDesc.trim(),
          isActive: packActive,
          words: metadataOnly ? undefined : cleanedWords,
        });
        showMessage("ok", "カスタム問題集を更新しました");
      }
      setEditingPack(null);
      await loadDetail();
    } catch (err) {
      if (rejectAccess(err, true)) return;
      if (isRejection(err)) {
        showMessage("err", err.message);
        if (err.status === 404) await loadDetail();
      } else {
        // Keep the draft and original edit version across a guarded refresh.
        const latest = await loadDetail();
        let message = "一覧を取得できませんでした。";
        if (latest) {
          if (editingPack === "new") {
            const matches = latest.packs.some(pack => pack.roomId === room.id &&
              pack.title === packTitle.trim() && samePackWords(pack.words, cleanedWords));
            message = matches ? "一覧に同じタイトルとお題の問題集があります。" : "一覧にはまだ同じ問題集がありません。";
          } else {
            const saved = latest.packs.find(pack => pack.id === editingPack.id);
            message = saved ? `一覧のタイトルは「${saved.title}」です。` : "一覧にこの問題集が見つかりません。";
          }
        }
        if (active.current) setSaveCheck({ message, checked: false });
      }
    } finally {
      setSavingPack(false);
    }
  };

  const handleDeletePack = async (pack: WordPackDetail) => {
    if (!room || blocked || deletingPack) return;
    const { editVersion, scoreCount } = pack;
    if (editVersion === undefined || scoreCount === undefined) {
      setPackDeleteError("問題集の最新版を確認できません。ページを再読み込みしてください。");
      return;
    }
    const loss = scoreCount ? `と、この問題集のスコア履歴${scoreCount}件をすべて` : "を";
    if (!window.confirm(`カスタム問題集「${pack.title}」${loss}削除しますか？ この操作は取り消せません。\n\n出題をやめるだけなら「編集」で「プレイ画面に表示する」をオフにしてください。`)) return;
    setDeletingPack(true);
    setPackDeleteError("");
    try {
      await api.deletePack(room.id, pack.id, editVersion, scoreCount);
      showMessage("ok", "問題集を削除しました");
    } catch (err) {
      if (rejectAccess(err, true)) return;
      setPackDeleteError(isRejection(err) ? err.message : "削除結果を確認できませんでした。最新の一覧を確認してください。");
    } finally {
      if (active.current) await loadDetail();
      setDeletingPack(false);
    }
  };

  const loadNotice = loadError !== undefined
    ? <AdminLoadError status={loadError.status} retry={() => void loadDetail(loadError.context)}
        message={loadError.context
          ? loadError.context + "最新の設定を取得できませんでした。「もう一度試す」で設定だけを再取得します。"
          : detail ? "最新の設定を取得できませんでした。再取得するまで操作を停止しています。"
            : "ルーム設定を読み込めませんでした。"} />
    : loading && <p role="status" className="mx-auto max-w-5xl px-5 py-12 text-center text-sm text-ink-muted">
      ルーム設定を読み込み中…
    </p>;
  if (!detail || !room || !notifications || !savedNotifications) return loadNotice;
  const { packs, integrations } = detail;
  const { url: webhookUrl, enabled: webhookEnabled, config: notifyConfig } = notifications;
  // A separate connection flow cannot carry unsaved event selections.
  const connectingBlocked = !!notificationDraft || blocked || savingWebhook;
  const connectUrl = (provider: "slack" | "discord") => {
    if (connectingBlocked) return;
    const query = new URLSearchParams({ roomId: room.id, version: detail.notificationVersion });
    if (setup) query.set("setup", "notify");
    return `/api/integrations/${provider}/connect?${query}`;
  };
  const editNotifications = (change: Partial<NotificationDraft>) => {
    setNotificationError("");
    const next = { ...notifications, ...change };
    if (!room.webhookUrlHint && !next.url.trim()) next.enabled = savedNotifications.enabled;
    const keys = Object.keys(next.config) as (keyof NotifyConfig)[];
    const dirty = next.url || next.enabled !== savedNotifications.enabled ||
      keys.some(key => next.config[key] !== savedNotifications.config[key]);
    setNotificationDraft(dirty ? next : undefined);
  };
  const toggleEvent = (key: keyof NotifyConfig) => {
    editNotifications({ config: { ...notifyConfig, [key]: !notifyConfig[key] } });
  };
  const customPacks = packs.filter((p) => p.roomId !== null);
  const presetPacks = packs.filter((p) => p.roomId === null);
  const inviteUrl = `${siteOrigin()}/r/${room.slug}`;

  return (
    <>
    {loadNotice}
    <div inert={blocked || savingWebhook} aria-busy={loading || savingWebhook}
      className={`mx-auto px-5 py-8 sm:px-6 ${setup ? "max-w-2xl" : "max-w-5xl"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link to="/dashboard" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
          ← 管理ルーム一覧へ
        </Link>
        <RoomGuideLink />
      </div>

      {setup ? (
        <RoomSetup step={setup} room={room} inviteUrl={inviteUrl} />
      ) : (
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-4 border-b border-[#202622] pb-4">
          <div>
            <h1 className="text-2xl font-bold text-[#202622]">{room.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
              <input
                type="text"
                readOnly
                aria-label="招待URL"
                value={inviteUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="w-64 border border-[#D6D3C7] bg-[#FCFBF7] px-2 py-0.5 font-mono text-xs text-[#58605A] focus:border-[#176448] focus:outline-none sm:w-80"
              />
              <button
                type="button"
                onClick={() => void copyInviteUrl()}
                className="btn-scissor-light text-[11px]"
              >
                <span className="px-2.5 py-1">{copiedUrl ? "URLをコピー済み" : "招待URLをコピー"}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <RoomLinks slug={room.slug} rankingLabel="今週の番付" />
            <Link to={`/r/${room.slug}/live`} className="btn-scissor"><span className="px-3 py-1.5">全体練習</span></Link>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`mt-4 border-l-2 px-4 py-2.5 text-sm font-medium ${
            toast.type === "ok"
              ? "border-[#176448] bg-[#E7F0EC] text-[#114D37]"
              : "border-[#B83B2A] bg-[#FBECE9] text-[#B83B2A]"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Classic folder-style section tabs with clean continuous base line */}
      {!setup && (
        <div
          role="tablist"
          aria-label="ルーム設定メニュー"
          className="mt-7 flex flex-wrap items-end gap-1.5 border-b-2 border-[#176448]"
        >
          {(
            [
              { id: "webhook", label: "通知設定" },
              {
                id: "packs",
                label: `問題集（専用 ${customPacks.length} ／ 標準 ${presetPacks.length}）`,
              },
              { id: "settings", label: "基本設定" },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`rounded-t-[5px] px-4 text-sm font-bold transition sm:px-5 sm:text-base cursor-pointer ${
                  active
                    ? "-mb-[2px] border-x-2 border-t-2 border-[#176448] bg-[#176448] py-2.5 text-[#F7F6F0]"
                    : "border-x border-t border-[#B8B4A4] bg-[#EFECE2] py-2 text-[#202622] hover:bg-[#FCFBF7]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 1: PACKS */}
      {!setup && tab === "packs" && (
        <div className="mt-6 space-y-8">
          {editingPack ? (
            <form
              onSubmit={(e) => void handleSavePack(e)}
              className="border border-[#B8B4A4] bg-[#FCFBF7] p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D6D3C7] pb-3">
                <h2 className="text-base font-bold text-[#202622]">
                  {editingPack === "new" ? "カスタム問題集を作成" : "カスタム問題集を編集"}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAiModal(true)}
                  className="btn-scissor-light text-xs"
                >
                  <span className="px-3.5 py-1.5">CSV / AI出力から一括取込</span>
                </button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-[#202622]">問題集のタイトル</label>
                  <input
                    type="text"
                    required
                    value={packTitle}
                    onChange={(e) => setPackTitle(e.target.value)}
                    placeholder="例：機械学習研究室 基礎用語30選"
                    className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] focus:border-[#176448] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-[#202622]">説明（任意）</label>
                  <input
                    type="text"
                    value={packDesc}
                    onChange={(e) => setPackDesc(e.target.value)}
                    placeholder="例：新B4配属時に覚えておきたい用語"
                    className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] focus:border-[#176448] focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-5 text-xs text-[#202622]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={packActive}
                    onChange={(e) => setPackActive(e.target.checked)}
                    className="h-4 w-4 accent-[#176448]"
                  />
                  <span>プレイ画面に表示する</span>
                </label>
                {editingPack === "new" && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifyOnCreate}
                      onChange={(e) => setNotifyOnCreate(e.target.checked)}
                      className="h-4 w-4 accent-[#176448]"
                    />
                    <span>作成時に連携先へ通知する</span>
                  </label>
                )}
              </div>

              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-pretty text-[#202622]">
                    収録ワード（現在 {usedRows.length} 問 / {ROOM_PACK_LIMITS.min}〜{ROOM_PACK_LIMITS.max}問）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setWordDrafts((prev) => [...prev, { display: "", reading: "", hint: "" }])
                    }
                    className="btn-scissor-light shrink-0 text-xs"
                  >
                    <span className="px-2.5 py-1">＋ 行を追加</span>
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
                        placeholder="表示（例：勾配降下法）"
                        className="col-span-4 border border-[#D6D3C7] bg-[#F7F6F0] px-2.5 py-1.5 text-xs text-[#202622] focus:border-[#176448] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={row.reading}
                        onChange={(e) =>
                          setWordDrafts((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, reading: e.target.value } : w)),
                          )
                        }
                        placeholder="読み（ひらがな・英数字）"
                        className="col-span-4 border border-[#D6D3C7] bg-[#F7F6F0] px-2.5 py-1.5 font-mono text-xs text-[#176448] focus:border-[#176448] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={row.hint}
                        onChange={(e) =>
                          setWordDrafts((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, hint: e.target.value } : w)),
                          )
                        }
                        placeholder="メモ・解説（任意）"
                        className="col-span-3 border border-[#D6D3C7] bg-[#F7F6F0] px-2.5 py-1.5 text-xs text-[#58605A] focus:border-[#176448] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setWordDrafts((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 text-xs text-[#7E857F] hover:text-[#B83B2A] cursor-pointer"
                      >
                        削除
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {saveCheck && (
                <div role="alert" className="mt-5 space-y-2 border-l-2 border-[#B83B2A] pl-3 text-sm">
                  <p>{editingPack === "new" ? "作成" : "更新"}を確認できませんでした。{saveCheck.message}</p>
                  <a href={`/dashboard/rooms/${room.id}?tab=packs`} target="_blank" rel="noopener noreferrer" className="text-pine underline">
                    問題集の一覧を別のタブで開く
                  </a>
                  {editingPack === "new" && (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={saveCheck.checked} disabled={savingPack}
                        onChange={e => setSaveCheck({ ...saveCheck, checked: e.target.checked })} />
                      一覧を確認したので、新しく作成する
                    </label>
                  )}
                </div>
              )}
              <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-[#D6D3C7] pt-4">
                <button
                  type="button"
                  disabled={savingPack}
                  onClick={() => setEditingPack(null)}
                  className="btn-scissor-light text-xs"
                >
                  <span className="px-4 py-2">キャンセル</span>
                </button>
                <button
                  type="submit"
                  disabled={savingPack || needsCheck}
                  className="btn-keycap px-5 py-2 text-xs font-bold"
                >
                  {savingPack ? "保存中…" : "問題集を保存"}
                </button>
              </div>
            </form>
          ) : (
            <>
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[#D6D3C7] pb-3">
                  <div>
                    <h2 className="text-base font-bold text-[#202622]">このルーム専用の問題集</h2>
                    {packDeleteError && <p role="alert" className="my-2 text-sm text-shu">{packDeleteError}</p>}
                    <p className="text-xs text-[#58605A]">
                      研究室の専門用語や論文表現をCSV・AI出力から登録できます
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={deletingPack}
                    onClick={openNewPack}
                    className="btn-keycap px-4 py-2 text-xs font-bold"
                  >
                    ＋ カスタム問題集を作る
                  </button>
                </div>

                {customPacks.length === 0 ? (
                  <div className="border-b border-[#D6D3C7] py-10 text-center text-sm text-[#58605A]">
                    まだ専用の問題集はありません。「カスタム問題集を作る」から追加できます。
                  </div>
                ) : (
                  <div className="divide-y divide-[#D6D3C7] border-b border-[#D6D3C7]">
                    {customPacks.map((pack) => (
                      <div
                        key={pack.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-4"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-[#202622]">{pack.title}</span>
                            {!pack.isActive && (
                              <span className="border border-[#D6D3C7] px-1.5 py-0.5 text-[10px] text-[#7E857F]">
                                非公開
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-[#58605A]">
                            {pack.description || "説明なし"} · 全 {pack.wordCount} 問
                          </p>
                        </div>
                        <div className="flex items-center gap-3 text-xs">
                          <button
                            type="button"
                            disabled={deletingPack}
                            onClick={() => openEditPack(pack)}
                            className="font-bold text-[#176448] hover:underline cursor-pointer"
                          >
                            編集
                          </button>
                          <button
                            type="button"
                            disabled={deletingPack}
                            onClick={() => void handleDeletePack(pack)}
                            className="text-[#7E857F] hover:text-[#B83B2A] cursor-pointer"
                          >
                            削除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h2 className="border-b border-[#D6D3C7] pb-2 text-base font-bold text-[#202622]">
                  標準の問題集
                </h2>
                <div className="divide-y divide-[#D6D3C7] border-b border-[#D6D3C7]">
                  {presetPacks.map((pack) => (
                    <div key={pack.id} className="flex items-baseline justify-between gap-4 py-3.5">
                      <div>
                        <span className="text-sm font-bold text-[#202622]">{pack.title}</span>
                        <span className="ml-3 text-xs text-[#58605A]">{pack.description}</span>
                      </div>
                      <span className="shrink-0 font-mono text-xs text-[#7E857F]">
                        {pack.wordCount} 問
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Practical Tips for Custom Word Packs */}
              <div className="border border-[#D6D3C7] bg-[#FCFBF7] p-5">
                <h3 className="border-l-4 border-[#176448] pl-3 text-sm font-bold text-[#202622]">
                  カスタム問題集の作り方メモ
                </h3>
                <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[#58605A]">
                  <li>
                    <strong className="text-[#202622]">ローマ字の表記揺れは自動対応：</strong>
                    読み欄はひらがなを入れるだけで、
                    <code className="text-[#202622]">shi / si</code>・
                    <code className="text-[#202622]">tsu / tu</code>・
                    <code className="text-[#202622]">n / nn</code>・促音（
                    <code className="text-[#202622]">っ</code>
                    ）・拗音の分解打ちまで自動で受け付けます。
                  </li>
                  <li>
                    <strong className="text-[#202622]">英数字混在もそのまま登録可能：</strong>
                    <code className="text-[#202622]">apiれんけい</code> や{" "}
                    <code className="text-[#202622]">gitぶらんち</code>{" "}
                    のように半角英数字を混ぜると、英数字は直接入力・かなはローマ字入力で判定されます（カタカナ・全角英数・空白は保存時に自動正規化）。
                  </li>
                  <li>
                    <strong className="text-[#202622]">AI出力をコピペで一括取込：</strong>
                    作成画面の「CSV / AI出力から一括取込」に専用プロンプトを用意しています。ChatGPT や Gemini の出力をそのまま貼って専門用語集を作れます。
                  </li>
                  <li>
                    <strong className="text-[#202622]">解説メモはプレイ後に表示：</strong>
                    任意の「メモ・解説」を入れておくと、打鍵中の集中を妨げず、終了後の記録票に「今回打った用語メモ」として表示されます。
                  </li>
                </ul>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: WEBHOOK */}
      {(setup === "notify" || (!setup && tab === "webhook")) && (notificationError || staleDraft) && (
        <div className="mt-4 border-l-2 border-shu px-4 py-2 text-sm">
          <p role="alert" className="text-shu">{staleDraft
            ? "編集中に通知設定が変わりました。この下書きは保存できません。" : notificationError}</p>
          {staleDraft && <button type="button" className="mt-2 font-bold text-pine underline"
            onClick={() => { setNotificationDraft(undefined); setNotificationError(""); }}>下書きを破棄して最新の設定を表示</button>}
        </div>
      )}
      {(setup === "notify" || (!setup && tab === "webhook")) && (
        <form inert={staleDraft || showTeamsModal || showGoogleChatModal} onSubmit={(e) => void handleSaveWebhook(e)} className="mt-6 space-y-8">
          <div className="border-b border-[#D6D3C7] pb-6">
            <h2 className="text-base font-bold text-[#202622]">
              Slack・Discord・Teams・Google Chat 連携
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#58605A]">
              通知先は1ルームにつき1か所です。新しく連携すると、以前の通知先には届かなくなります。
            </p>

            {notificationDraft && !staleDraft && (
              <p role="status" className="mt-3 text-sm text-ink">
                通知設定を編集中です。別の方法で連携する前に、変更を保存するか破棄してください。
                <button type="button" className="ml-2 font-bold text-pine underline"
                  onClick={() => { setNotificationDraft(undefined); setNotificationError(""); }}>変更を破棄</button>
              </p>
            )}

            {/* Connected status banner */}
            {room.webhookUrlHint && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-l-2 border-[#176448] bg-[#E7F0EC] px-4 py-3 text-xs">
                <div>
                  <strong className="text-[#114D37]">
                    連携済み（{providerDisplayName(room.webhookProvider)}）
                  </strong>{" "}
                  {room.webhookWorkspaceName || room.webhookChannelLabel ? (
                    <span className="font-bold text-[#202622]">
                      {[room.webhookWorkspaceName, room.webhookChannelLabel]
                        .filter(Boolean)
                        .join(" / ")}
                    </span>
                  ) : room.webhookProvider === "teams" || room.webhookProvider === "google_chat" ? null : (
                    <code className="text-[#202622]">{room.webhookUrlHint}</code>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={testingWebhook || savingWebhook || !!deliveryWarning || Boolean(webhookUrl.trim())}
                    onClick={() => void sendNotification("test")}
                    className="btn-scissor"
                  >
                    <span className="px-3 py-1.5">テスト送信</span>
                  </button>
                  <button
                    type="button"
                    disabled={testingWebhook || savingWebhook || !!deliveryWarning || Boolean(webhookUrl.trim())}
                    onClick={() => void sendNotification("digest")}
                    className="btn-scissor-light"
                  >
                    <span className="px-3 py-1.5">週次まとめを今すぐ送信</span>
                  </button>
                  <button
                    type="button"
                    disabled={connectingBlocked}
                    onClick={() => void handleRemoveWebhook()}
                    className="px-2 py-1 text-[#B83B2A] hover:underline cursor-pointer"
                  >
                    解除
                  </button>
                </div>
              </div>
            )}

            {room.webhookUrlHint && deliveryWarning && (
              <p role="alert" className="mt-2 text-sm text-[#B83B2A]">
                {deliveryWarning}の送信を確認できませんでした。再送する前に通知先を確認してください。
                <button type="button" className="ml-2 text-pine underline" onClick={() => setDeliveryWarning("")}>
                  確認しました
                </button>
              </p>
            )}

            {/* Unified Slack / Discord / Teams buttons */}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              {integrations.slack ? (
                <a
                  href={connectUrl("slack")}
                  aria-disabled={connectingBlocked}
                  className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
                >
                  {room.webhookProvider === "slack" ? "Slack 連携先を変更" : "Slack に追加"}
                </a>
              ) : !setup && (
                <button
                  type="button"
                  disabled
                  title="SLACK_CLIENT_ID / SLACK_CLIENT_SECRET を設定すると有効になります"
                  className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
                >
                  Slack に追加（環境変数未設定）
                </button>
              )}

              {integrations.discord ? (
                <a
                  href={connectUrl("discord")}
                  aria-disabled={connectingBlocked}
                  className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
                >
                  {room.webhookProvider === "discord" ? "Discord 連携先を変更" : "Discord に追加"}
                </a>
              ) : !setup && (
                <button
                  type="button"
                  disabled
                  title="DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET を設定すると有効になります"
                  className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
                >
                  Discord に追加（環境変数未設定）
                </button>
              )}

              <button
                type="button"
                disabled={connectingBlocked}
                onClick={() => setShowTeamsModal(true)}
                className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
              >
                {isTeamsProvider(room.webhookProvider) ? "Teams 連携先を変更" : "Teams に追加"}
              </button>

              <button
                type="button"
                disabled={connectingBlocked}
                onClick={() => setShowGoogleChatModal(true)}
                className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
              >
                {room.webhookProvider === "google_chat"
                  ? "Google Chat 連携先を変更"
                  : "Google Chat に追加"}
              </button>
            </div>

            {!setup && (!integrations.slack || !integrations.discord) && (
              <p className="mt-2 text-[11px] text-[#7E857F]">
                ※ Slack / Discord のワンクリック追加を有効にするには、サーバー環境変数に各アプリの Client ID・Secret を設定してください（手動 Webhook URL は下の欄からすぐ使えます）。
              </p>
            )}

            {/* Manual Webhook URL fallback */}
            <details className="mt-5 border border-[#D6D3C7] bg-[#FCFBF7] px-4 py-3">
              <summary className="text-xs font-bold text-[#58605A] cursor-pointer hover:text-[#202622]">
                Webhook URL を手動で入力する（上級者向け）
              </summary>
              <div className="mt-3">
                <label htmlFor="webhook-url" className="mb-1 block text-xs font-bold text-[#202622]">
                  Webhook URL（Slack・Discord・Teams・Google Chat 共通）
                </label>
                <input
                  id="webhook-url"
                  type="password"
                  autoComplete="off"
                  value={webhookUrl}
                  onChange={(e) => editNotifications({ url: e.target.value })}
                  placeholder={room.webhookUrlHint ? "通知先を変更する場合のみ入力" : "コピーした URL をここに貼り付け"}
                  className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 font-mono text-xs text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
                />
                <p className="mt-1 text-xs text-[#58605A]">
                  URL は暗号化して保存します。テスト送信は保存済みの通知先に届きます（手順：
                  <a
                    href="/guide/teams#workflows"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-[#176448] underline"
                  >
                    Teams
                  </a>
                  {" / "}
                  <a
                    href="/guide/google-chat"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-[#176448] underline"
                  >
                    Google Chat
                  </a>
                  ）。
                </p>
              </div>
              {setup && (
                <button type="submit" disabled={savingWebhook || !webhookUrl.trim()}
                  className="btn-keycap mt-4 px-5 py-2 text-sm font-bold">
                  {savingWebhook ? "保存中…" : "通知先を保存"}
                </button>
              )}
            </details>

            {!setup && (room.webhookUrlHint || webhookUrl.trim()) && (
              <div className="mt-4 flex items-center gap-3 text-xs text-[#202622]">
                <button
                  type="button"
                  role="switch"
                  aria-label="Webhook 通知を有効にする"
                  aria-checked={webhookEnabled}
                  data-checked={webhookEnabled}
                  onClick={() => editNotifications({ enabled: !webhookEnabled })}
                  className="toggle-switch"
                >
                  <span className="toggle-switch-thumb" />
                </button>
                <span className="font-bold">Webhook 通知を有効にする</span>
              </div>
            )}
          </div>

          {!setup && (
            <div>
              <h2 className="text-base font-bold text-[#202622]">通知するイベント</h2>
              <div className="mt-3 divide-y divide-[#D6D3C7] border-y border-[#D6D3C7]">
                {(
                  [
                    {
                      key: "onNewLeader",
                      label: "王座交代（今週の1位更新）",
                      desc: "別のメンバーが問題集の今週1位を更新したとき",
                    },
                    {
                      key: "onPersonalBest",
                      label: "自己ベスト更新",
                      desc: "初記録、または前回ベストから5%以上更新したとき（1人1日1回まで）",
                    },
                    {
                      key: "onTrainingPass",
                      label: "基礎練習の昇級・昇段",
                      desc: "本人が選んだ級・段位の初合格を、ニックネームとともに各1回だけ通知",
                    },
                    {
                      key: "onNewPack",
                      label: "新しい問題集の追加",
                      desc: "管理者がカスタム問題集を追加したとき",
                    },
                    {
                      key: "onWeeklyDigest",
                      label: "週次まとめ（毎週金曜 12:00 JST）",
                      desc: "今週TOP3・伸び幅賞・最多プレイ・ルーム累計打鍵数を自動投稿",
                    },
                    {
                      key: "onEveryPlay",
                      label: "全プレイ結果を毎回通知",
                      desc: "動作確認や少人数イベント時のみオン推奨",
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    onClick={() => toggleEvent(item.key)}
                    className="flex items-center justify-between gap-4 py-3.5 cursor-pointer"
                  >
                    <div>
                      <div className="text-sm font-bold text-[#202622]">{item.label}</div>
                      <div className="text-xs text-[#58605A]">{item.desc}</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={item.label}
                      aria-checked={notifyConfig[item.key]}
                      data-checked={notifyConfig[item.key]}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleEvent(item.key);
                      }}
                      className="toggle-switch"
                    >
                      <span className="toggle-switch-thumb" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="mt-5">
                <button
                  type="submit"
                  disabled={savingWebhook}
                  className="btn-keycap px-6 py-2.5 text-sm font-bold"
                >
                  {savingWebhook ? "保存中…" : "通知設定を保存"}
                </button>
              </div>
            </div>
          )}
        </form>
      )}

      {/* TAB 3: SETTINGS */}
      {!setup && tab === "settings" && (
        <div className="mt-6 space-y-8">
          <form onSubmit={e => { e.preventDefault(); void saveBasicSettings(); }} className="space-y-4 border-b border-[#D6D3C7] pb-8">
            <h2 className="text-base font-bold text-[#202622]">ルーム基本設定</h2>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#202622]">ルーム名</label>
              <input
                type="text"
                required
                disabled={settingsBusy}
                value={roomName}
                onChange={(e) => setNameDraft(e.target.value)}
                className="w-full max-w-md border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 text-sm text-[#202622] focus:border-[#176448] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-[#202622]">
                参加時の合言葉（現在：{room.hasPasscode ? "設定済み" : "未設定"}）
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  disabled={settingsBusy}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="変更する場合のみ入力"
                  className="w-full max-w-md border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 text-sm text-[#202622] focus:border-[#176448] focus:outline-none"
                />
                {room.hasPasscode && (
                  <button
                    type="button"
                    disabled={settingsBusy}
                    onClick={() => void saveBasicSettings(true)}
                    className="btn-scissor-light text-xs"
                  >
                    <span className="px-3 py-2">合言葉を解除</span>
                  </button>
                )}
              </div>
            </div>

            {settingsError && <p role="alert" className="text-sm text-shu">{settingsError}</p>}
            <button
              type="submit"
              disabled={settingsBusy}
              className="btn-keycap px-5 py-2 text-sm font-bold"
            >
              基本設定を保存
            </button>
          </form>

          <div className="border-b border-rule pb-6">
            <h3 className="text-sm font-bold">大会の運営</h3>
            <p className="mt-1 text-sm text-ink-muted">大会運営の申請はアカウントごとに行います。ルームごとの申請は不要です。</p>
            <Link to="/dashboard?tab=organizer" className="btn-scissor-light mt-3 text-sm">
              <span className="px-4 py-2">大会運営の申請・確認</span>
            </Link>
          </div>

          <RankingKeySettings key={room.id} room={room}
            busy={settingsBusy} blocked={blocked} setBusy={setSettingsBusy} onRefresh={refreshBasicSettings}
            onChange={rankingKeyVersion => setDetail(prev => prev && { ...prev, room: {
              ...prev.room, rankingKeyVersion, rankingApiEnabled: Boolean(rankingKeyVersion),
            } })} />

          <div>
            <h3 className="text-sm font-bold text-[#B83B2A]">ルームの削除</h3>
            <p className="mt-1 text-xs text-[#58605A]">
              ルームを削除すると、カスタム問題集・参加者・スコア履歴・Webhook設定がすべて削除されます。
            </p>
            {deleteError && <p role="alert" className="mt-3 text-sm font-bold text-shu">{deleteError}</p>}
            <button
              type="button"
              disabled={deletingRoom}
              onClick={() => void handleDeleteRoom()}
              className="mt-3 rounded-sm border border-[#B83B2A] bg-[#FBECE9] px-4 py-2 text-xs font-bold text-[#B83B2A] hover:bg-[#f6dad4] disabled:opacity-50 cursor-pointer"
            >
              {deletingRoom ? "削除中…" : "このルームを削除する"}
            </button>
          </div>
        </div>
      )}

      {showAiModal && (
        <AiImportModal
          remaining={Math.max(0, ROOM_PACK_LIMITS.max - usedRows.length)}
          onClose={() => setShowAiModal(false)}
          onImport={handleAiImported}
        />
      )}

      {showTeamsModal && (
        <TeamsSetupModal
          roomId={room.id}
          notificationVersion={detail.notificationVersion}
          onCodeError={handleCodeError}
          teamsAppEnabled={integrations.teamsApp}
          teamsAppInstallUrl={integrations.teamsAppInstallUrl}
          hasExistingWebhook={Boolean(room.webhookUrlHint)}
          isReplacingTeams={isTeamsProvider(room.webhookProvider)}
          onClose={() => setShowTeamsModal(false)}
          onSaveWebhookUrl={url => connectWebhook("Microsoft Teams", url)}
          onRefresh={async () => { await loadDetail(); }}
        />
      )}

      {showGoogleChatModal && (
        <GoogleChatSetupModal
          hasExistingWebhook={Boolean(room.webhookUrlHint)}
          isReplacingGoogleChat={room.webhookProvider === "google_chat"}
          onClose={() => setShowGoogleChatModal(false)}
          onSaveWebhookUrl={url => connectWebhook("Google Chat", url)}
        />
      )}
    </div>
    </>
  );
}
