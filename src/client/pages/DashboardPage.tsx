import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { ROOM_CREATE_RECOVERY_MS } from "../../shared/room-limits";
import { providerShortName, type AuthUser, type RoomSummary } from "../../shared/types";
import { OrganizerSettings } from "../tournament/OrganizerSettings";
import { RoomLinks } from "../components/RoomLinks";
import { AdminLoadError } from "../components/AdminLoadError";
import { ApiError, api } from "../lib/api";
import { useInviteCopy } from "../lib/clipboard";
import { randomRequestId } from "../lib/request-id";
import { Link, navigate, useLocation } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { RoomGuideLink } from "./room-guide";
import { roomAdminPage } from "./routes";

interface DashboardPageProps {
  user: AuthUser;
  onAccountDeleted: () => void;
}

function InviteCopy({ slug }: { slug: string }) {
  const url = `${siteOrigin()}/r/${slug}`;
  const { copied, copy } = useInviteCopy();
  const [busy, setBusy] = useState(false);
  return (
    <div className="min-w-0">
      <button type="button" className="action-link" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await copy(url); } finally { setBusy(false); }
      }}>
        <span>{copied ? "URLをコピー済み" : "招待URLをコピー"}</span>
      </button>
      {copied === false && <p role="alert" className="mt-2 text-sm text-shu wrap-anywhere">
        コピーできませんでした。次のURLを手動でコピーしてください。<br />
        <span className="select-all">{url}</span>
      </p>}
    </div>
  );
}

export function DashboardPage({ user, onAccountDeleted }: DashboardPageProps) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const wantsWebhook = params.get("next") === "webhook";
  const showOrganizer = params.get("tab") === "organizer";
  const integrationError = params.get("integration_error");

  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [loadError, setLoadError] = useState<number>();
  const [loginNotice, setLoginNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [expired, setExpired] = useState<{ name: string; passcode: string; checked: boolean }>();
  const sameExpired = expired && name.trim() === expired.name && passcode.trim() === expired.passcode;
  const creation = useRef<AbortController | null>(null);
  // Only the submitted values identify a retry. A user may clear and retype
  // either field while recovering a lost response. Keep these in memory only.
  const receipt = useRef<{ key: string; started: number; name: string; passcode: string } | null>(null);

  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [checkDelete, setCheckDelete] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState("");

  useLayoutEffect(() => {
    const request = new AbortController();
    setRooms(undefined);
    setLoadError(undefined);
    setCreating(false);
    if (wantsWebhook) roomAdminPage.hint();
    void api.listRooms(request.signal).then(res => {
      if (request.signal.aborted) return;
      if (wantsWebhook && res.rooms[0]) {
        navigate(`/dashboard/rooms/${res.rooms[0].id}?tab=webhook`);
        return;
      }
      setRooms(res.rooms);
      if (!showOrganizer && !res.rooms.length) setShowCreate(true);
    }).catch(err => {
      if (!request.signal.aborted) setLoadError(err instanceof ApiError ? err.status : 0);
    });
    return () => {
      request.abort();
      creation.current?.abort();
      creation.current = null;
    };
  }, [wantsWebhook, attempt, showOrganizer]);

  const cancelCreate = () => {
    if (expired && !expired.checked) setAttempt(n => n + 1);
    setExpired(undefined);
    receipt.current = null;
    setName("");
    setPasscode("");
    setError(null);
    setShowCreate(false);
  };

  const refreshRooms = async () => {
    if (!expired || creation.current) return;
    const request = new AbortController();
    creation.current = request;
    setCreating(true);
    setError(null);
    setExpired({ ...expired, checked: false });
    try {
      const { rooms } = await api.listRooms(request.signal);
      const { user: current } = await api.getMe(request.signal);
      if (request.signal.aborted) return;
      if (current?.id !== user.id) {
        setLoginNotice("作成時のアカウントでログインしていません。別のアカウントでログイン中なら、いったんログアウトしてからログインし直してください。");
        return;
      }
      setRooms(rooms);
      setExpired({ ...expired, checked: true });
    } catch (err) {
      if (request.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) setLoadError(401);
      else setError("ルーム一覧を更新できませんでした。入力は残っています。もう一度一覧を更新してください。");
    } finally {
      if (creation.current === request) {
        creation.current = null;
        setCreating(false);
      }
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creation.current || !rooms || sameExpired) return;
    const values = { name: name.trim(), passcode: passcode.trim() };
    const previous = receipt.current;
    if (previous && (previous.name !== values.name || previous.passcode !== values.passcode)) {
      if (!window.confirm("前回の作成結果を確認できていません。変更した内容で別のルームを作成しますか？")) return;
      receipt.current = null;
      setExpired(undefined);
    }
    const retrying = receipt.current !== null;
    const operation = receipt.current ??= { ...values, key: randomRequestId(), started: Date.now() };
    if (Date.now() - operation.started >= ROOM_CREATE_RECOVERY_MS) {
      setError(null);
      setExpired({ ...values, checked: false });
      return;
    }
    const request = new AbortController();
    creation.current = request;
    setError(null);
    setCreating(true);
    roomAdminPage.hint();
    try {
      const res = await api.createRoom({
        name: operation.name, passcode: operation.passcode || undefined, createRequest: operation.key,
      }, request.signal);
      if (request.signal.aborted) return;
      cancelCreate();
      navigate(`/dashboard/rooms/${res.room.id}?setup=invite`);
    } catch (err) {
      if (request.signal.aborted) return;
      if (err instanceof ApiError && err.status < 500 && err.status !== 408) {
        if (err.status === 401) {
          cancelCreate();
          setLoadError(401);
          return;
        }
        // A rejection on a retry does not rule out a previous commit.
        if (!retrying && err.status !== 409) receipt.current = null;
        setError(err.message);
      } else {
        setError("ルームの作成結果を確認できませんでした。最初の操作から24時間たつまでは、この画面で同じ内容をもう一度送れます。");
      }
    } finally {
      if (creation.current === request) {
        creation.current = null;
        setCreating(false);
      }
    }
  };

  const handleDeleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (deletingAccount || checkDelete || creation.current) return;
    if (!window.confirm("アカウントと管理している全ルーム・スコア履歴・大会を削除し、開催中の試合も終了します。よろしいですか？")) {
      return;
    }
    setDeleteError("");
    setDeletingAccount(true);
    try {
      await api.deleteAccount({ password: deletePassword || undefined });
      onAccountDeleted();
      navigate("/");
    } catch (err) {
      // A 401 can mean either an incorrect password or an expired login.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 &&
          err.status !== 408 && err.code !== "response_unreadable") {
        if (err.status === 401 && err.code !== "incorrect_password") {
          setDeletePassword("");
          setLoadError(401);
        } else {
          setDeleteError(err.message);
        }
        return;
      }
      setDeletePassword("");
      setCheckDelete(true);
      setDeleteError("アカウントを削除できたか分かりません。ログイン状態を確認してください。削除の要求は送り直しません。");
    } finally {
      setDeletingAccount(false);
    }
  };

  const checkAccount = async () => {
    if (!checkDelete || deletingAccount) return;
    const unavailable = "元のアカウントでログインしていません。削除の結果は確認できません。";
    setDeletingAccount(true);
    try {
      const { user: current } = await api.getMe();
      if (current?.id !== user.id) {
        setLoginNotice(current
          ? unavailable + "いったんログアウトしてから、元のアカウントでログインし直してください。"
          : unavailable);
        return;
      }
      setCheckDelete(false);
      setShowDeleteAccount(false);
      setDeleteError("");
      setDeleteNotice("同じアカウントでログイン中です。削除する場合は、改めて「アカウントを削除」を選んでください。");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setLoginNotice(unavailable);
      else setDeleteError("ログイン状態を確認できませんでした。削除の結果はまだ分かりません。もう一度確認してください。");
    } finally {
      setDeletingAccount(false);
    }
  };

  if (loginNotice) return <section className="mx-auto max-w-lg px-5 py-8 text-center text-sm">
    <p role="alert" className="mb-4 text-shu">{loginNotice}</p>
    <a className="font-bold text-pine underline" href="/login">ログインし直す</a>
  </section>;
  if (loadError !== undefined) return <AdminLoadError message="ルーム一覧を読み込めませんでした。"
    status={loadError === 401 ? loadError : undefined} retry={() => setAttempt(n => n + 1)} />;
  if (!rooms) return <p role="status" className="py-12 text-center text-sm text-ink-muted">ルーム一覧を読み込み中…</p>;

  const roomControls = (
    <div inert={deletingAccount || checkDelete}>
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#202622] pb-4">
        <div className="min-w-0 wrap-anywhere">
          <h1 className="text-2xl font-bold text-[#202622]">{user.name} の管理ルーム</h1>
          <p className="mt-1 text-xs text-[#58605A]">{user.email}</p>
        </div>

        {!showCreate && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="btn-keycap px-4 py-2 text-sm font-bold"
          >
            ＋ 新しいルームを作る
          </button>
        )}
      </div>

      <OrganizerSettings key={user.id} userId={user.id} expanded={showOrganizer} />

      {integrationError && (
        <p className="mt-4 text-sm text-[#B83B2A]" role="alert">
          {integrationError === "cancelled"
            ? "連携をキャンセルしました。"
            : "連携を確認できませんでした。ルームの通知設定からもう一度お試しください。"}
        </p>
      )}

      {error && (
        <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-4 py-2.5 text-sm text-[#B83B2A]">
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
                disabled={creating}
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
                disabled={creating}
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
          {expired && (
            <div className="mt-4 space-y-2 text-sm">
              {!error && (expired.checked
                ? <p role="status">ルーム一覧を更新しました。前回のルームがあるか、下の一覧で確認してください。</p>
                : <p role="alert">作成結果の確認期限が過ぎました。再送していません。入力を残したまま一覧を更新して、ルームがあるか確認できます。</p>)}
              <button type="button" className="action-link" disabled={creating} onClick={() => void refreshRooms()}>
                {creating ? "一覧を更新中…" : "ルーム一覧を更新"}
              </button>
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={cancelCreate}
              disabled={creating}
              className="btn-scissor-light text-xs"
            >
              <span className="px-4 py-2">キャンセル</span>
            </button>
            <button
              type="submit"
              disabled={creating || !!sameExpired}
              className="btn-keycap px-5 py-2 text-xs font-bold"
            >
              {creating && !expired ? "作成中…" : "作成してメンバーを招待"}
            </button>
          </div>
        </form>
      )}

      {(!expired || expired.checked) && <div className="mt-6">
        {rooms.length === 0 ? (
          <div className="border-b border-[#D6D3C7] py-14 text-center">
            <p className="text-base font-bold text-[#202622]">まだルームがありません</p>
            <p className="mt-1 text-sm text-[#58605A]">
              ルームを作成すると、招待URLの発行と Slack / Discord / Teams / Google Chat 通知の設定ができます。
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="btn-keycap mt-5 px-5 py-2.5 text-sm font-bold"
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
                <div className="min-w-0 wrap-anywhere">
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

                <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                  <InviteCopy key={room.slug} slug={room.slug} />
                  <RoomLinks slug={room.slug} rankingLabel="番付" inBody />
                  <Link
                    {...roomAdminPage.intent}
                    to={`/dashboard/rooms/${room.id}`}
                    className="btn-keycap min-h-11 px-4 py-2 text-sm font-bold"
                  >
                    <span>設定・お題管理</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>}
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl px-5 py-10 sm:px-6">
      {roomControls}

      {/* Account Deletion Section */}
      <section className="mt-14 border-t border-[#D6D3C7] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#202622]">アカウント管理</h2>
            <p className="mt-0.5 text-xs text-[#58605A]">
              アカウントを削除すると、管理している全ルーム・カスタム問題集・スコア履歴と大会を削除し、開催中の試合も終了します。他の人の大会に出場したときの表示名と成績は残ります。
            </p>
          </div>
          {!showDeleteAccount && (
            <button
              type="button"
              onClick={() => {
                setShowDeleteAccount(true);
                setDeleteNotice("");
              }}
              className="rounded-sm border border-[#B83B2A] bg-[#FBECE9] px-3.5 py-1.5 text-xs font-bold text-[#B83B2A] hover:bg-[#f6dad4] cursor-pointer"
            >
              アカウントを削除
            </button>
          )}
        </div>

        {deleteNotice && <p role="status" className="mt-3 text-sm">{deleteNotice}</p>}
        {checkDelete && (
          <div className="mt-4 space-y-3 text-sm">
            <p role="alert" className="text-shu">{deleteError}</p>
            <button type="button" disabled={deletingAccount} className="btn-keycap px-4 py-2 font-bold"
              onClick={() => void checkAccount()}>
              {deletingAccount ? "確認中…" : "ログイン状態を確認"}
            </button>
          </div>
        )}
        {showDeleteAccount && !checkDelete && (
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
              disabled={deletingAccount}
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="現在のパスワード"
              className="mt-3 w-full border border-[#B8B4A4] bg-[#FCFBF7] px-3 py-2 text-sm text-[#202622] focus:border-[#B83B2A] focus:outline-none"
            />
            {deleteError && <p role="alert" className="mt-3 text-sm font-bold text-shu">{deleteError}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={deletingAccount || creating}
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
                className="btn-scissor-light text-xs"
              >
                <span className="px-3 py-2">キャンセル</span>
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
