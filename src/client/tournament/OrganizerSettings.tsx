import { useCallback, useEffect, useRef, useState } from "react";
import { PURPOSE_LIMIT, type OrganizerAccess, type OrganizerRequest } from "../../shared/tournament/organizer";
import { api, ApiError } from "../lib/api";
import { Link } from "../lib/router";

const explanation = {
  none: "大会を開くには、打鍵部の承認が必要です。選手として参加するだけなら申請は不要です。",
  pending: "申請を受け付けました。打鍵部が内容を確認すると、この欄に結果が表示されます。",
  approved: "承認済みです。チーム総得点戦を開き、終了後も試合ごとの結果を確認できます。",
  rejected: "今回の申請は承認されませんでした。利用目的を見直して再申請できます。",
  withdrawn: "申請を取り下げました。必要なときに改めて申請できます。",
  revoked: "大会運営の承認が取り消されました。運営を再開するには再申請が必要です。",
};
const button = "btn-scissor-light text-sm";
const padding = "px-4 py-2";

export function OrganizerSettings({ userId, expanded }: { userId: string; expanded: boolean }) {
  const [access, setAccess] = useState<OrganizerAccess>();
  const [editing, setEditing] = useState(expanded);
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  const refresh = useCallback(async (command?: OrganizerRequest) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const next = await api.organizerAccess(controller.signal, command);
      if (controller.signal.aborted) return;
      if (next.userId !== userId) {
        setPurpose("");
        setAccess(undefined);
        setError("ログイン中のアカウントが変わりました。管理画面を開き直してください。");
        return;
      }
      if (command || next.status === "pending" || next.status === "approved") {
        setPurpose("");
        setEditing(false);
      }
      setAccess(next);
    } catch (err) {
      if (controller.signal.aborted) return;
      const invalid = err instanceof ApiError && (err.status === 400 || err.status === 429);
      if (!invalid) setAccess(undefined);
      if (err instanceof ApiError && (err.status === 401 || err.code === "account-changed")) setPurpose("");
      setError(err instanceof ApiError && err.status < 500 ? err.message :
        "申請状況を確認できませんでした。時間をおいてもう一度確認してください。");
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [userId]);

  useEffect(() => {
    const recheck = () => { if (!document.hidden) void refresh(); };
    void refresh();
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      active.current?.abort();
      active.current = null;
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [refresh]);

  const canApply = access && access.status !== "approved" && access.status !== "pending";
  return <section className="mt-5 border-b border-rule pb-5" aria-labelledby="organizer-heading">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-80">
        <h2 id="organizer-heading" className="text-base font-bold">大会の運営</h2>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted" role="status">
          {access?.status === "pending" && <strong className="mr-2 text-pine">審査中</strong>}
          {access ? explanation[access.status] : busy ? "申請状況を確認しています。" : ""}
        </p>
      </div>
      {access?.status === "approved" && <Link to="/dashboard/tournaments" className="btn-scissor text-sm">
        <span className={padding}>大会一覧へ</span>
      </Link>}
      {canApply && !editing && <button type="button" className={button} onClick={() => setEditing(true)}>
        <span className={padding}>{access.status === "rejected" || access.status === "revoked" ? "再申請する" : "大会運営を申請"}</span>
      </button>}
      {access?.status === "pending" && access.applicationId && <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void refresh()}>
          <span className={padding}>申請状況を確認</span>
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => {
          if (access.applicationId && window.confirm("大会運営の申請を取り下げますか？")) {
            void refresh({ op: "withdraw", expectedUserId: userId, applicationId: access.applicationId });
          }
        }}><span className={padding}>取り下げる</span></button>
      </div>}
      {!access && !busy && <button type="button" className={button} onClick={() => void refresh()}>
        <span className={padding}>もう一度確認</span>
      </button>}
    </div>
    {canApply && editing && <form className="mt-4 max-w-2xl space-y-3" onSubmit={event => {
      event.preventDefault();
      if (purpose.trim()) void refresh({ op: "apply", expectedUserId: userId, purpose: purpose.trim().replace(/[\n\r]+/g, " "), previous: access.applicationId });
    }}>
      <label className="block text-sm font-bold" htmlFor="organizer-purpose">利用目的（{PURPOSE_LIMIT}字以内）</label>
      <textarea id="organizer-purpose" rows={3} autoComplete="off" required maxLength={PURPOSE_LIMIT}
        disabled={busy} aria-describedby="organizer-note" value={purpose} onChange={event => setPurpose(event.target.value)}
        placeholder="例：研究室対抗の交流戦で、試合結果を記録したい"
        className="block w-full resize-y border border-rule bg-paper px-3 py-2 text-base focus:border-pine"/>
      <p className="text-xs leading-relaxed text-ink-muted" id="organizer-note">
        打鍵部の運営者が、登録名、メールアドレス、利用目的を確認します。選手の名前や連絡先は書かないでください。利用目的は審査が済むか、申請を取り下げると削除します。
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={button} type="button" disabled={busy} onClick={() => { setEditing(false); setPurpose(""); }}>
          <span className={padding}>キャンセル</span>
        </button>
        <button className="btn-scissor text-sm" type="submit" disabled={busy || !purpose.trim()}>
          <span className={padding}>申請を送る</span>
        </button>
      </div>
    </form>}
    {error && <p role="alert" className="mt-2 text-sm text-shu">{error}</p>}
  </section>;
}
