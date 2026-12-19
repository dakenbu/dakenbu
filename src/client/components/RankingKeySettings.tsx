import { useEffect, useState } from "react";
import type { RoomSummary } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";

export function RankingKeySettings({ room, onChange, onRefresh, busy, setBusy }: {
  room: Pick<RoomSummary, "id" | "slug" | "hasPasscode" | "rankingApiEnabled"> & { rankingKeyVersion: string | null };
  onChange: (version: string | null) => void;
  onRefresh: () => Promise<Pick<RoomSummary, "rankingApiEnabled"> & { rankingKeyVersion: string | null }>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [issued, setIssued] = useState<{ key: string; version: string } | null>(null);
  const [message, setMessage] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const enabled = room.rankingApiEnabled;
  const visibleKey = enabled && issued?.version === room.rankingKeyVersion ? issued.key : null;

  useEffect(() => {
    if (issued && !visibleKey) {
      setIssued(null);
      setCopyStatus("");
    }
  }, [issued, visibleKey]);

  async function change(action: "issue" | "rotate" | "revoke") {
    if (action !== "issue" && !window.confirm(action === "rotate"
      ? "再発行すると現在のキーはすぐに使えなくなります。再発行しますか？"
      : "現在のキーを失効させ、番付APIを無効にしますか？")) return;
    setBusy(true);
    setCopyStatus("");
    setMessage("");
    try {
      const { key, version } = await api.changeRankingKey(room.id, action === "issue"
        ? { action } : { action, version: room.rankingKeyVersion ?? "" });
      setIssued(key && version ? { key, version } : null);
      onChange(version);
      if (!key) setMessage("番付APIを無効にしました。");
    } catch (err) {
      // A lost response may follow a successful write. Never replay a key operation.
      try {
        const latest = await onRefresh();
        if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
          setMessage(err.message);
        } else if (latest.rankingApiEnabled && latest.rankingKeyVersion !== room.rankingKeyVersion) {
          setMessage("新しいキーが有効です。キーを保存できなかった場合は再発行してください。");
        } else {
          setMessage("設定を再取得しました。番付APIの状態を確認してください。");
        }
      } catch (refreshError) {
        setIssued(null);
        setMessage(refreshError instanceof ApiError && refreshError.status === 404
          ? "ルームが見つかりません。管理ルーム一覧に戻って確認してください。"
          : "最新の設定を取得できませんでした。画面を再読み込みしてください。");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 border-b border-rule pb-8 text-sm text-ink">
      <h2 className="text-base font-bold">番付API <span className="ml-2 text-xs text-pine">{enabled ? "有効" : "無効"}</span></h2>
      <p className="leading-relaxed">
        専用キーを渡した相手は、このルームの全問題集の週間・歴代番付（順位、ニックネーム、得点）を取得できます。
        番付画面はこれまでどおり、ルームのURLを知っていれば閲覧できます。
        <Link to="/docs/api" className="font-bold text-pine underline">使い方を見る</Link>
      </p>
      {room.hasPasscode ? (
        <p className="text-ink-muted">合言葉を設定している間は利用できません。</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" className="btn-keycap px-4 py-2 font-bold" disabled={busy}
              onClick={() => void change(enabled ? "rotate" : "issue")}>
              {enabled ? "キーを再発行" : "有効にしてキーを発行"}
            </button>
            {enabled && <button type="button" className="cursor-pointer text-shu underline" disabled={busy}
              onClick={() => void change("revoke")}>無効にする</button>}
          </div>
          {visibleKey && (
            <div className="space-y-3 border-l-2 border-pine bg-pine-tint p-4">
              <p className="font-bold">キーを表示するのは今回だけです。安全な場所に保存してください。</p>
              <input readOnly autoComplete="off" aria-label="番付APIキー" value={visibleKey} onFocus={e => e.currentTarget.select()}
                className="w-full border border-rule bg-paper-white p-2 font-mono text-xs" />
              <div className="flex gap-5 font-bold text-pine">
                <button type="button" className="cursor-pointer underline" onClick={async () =>
                  setCopyStatus(await copyToClipboard(visibleKey) ? "コピーしました。" : "キーを選択して手動でコピーしてください。")
                }>キーをコピー</button>
                <button type="button" className="cursor-pointer underline" onClick={() => { setIssued(null); setCopyStatus(""); }}>
                  表示を終了
                </button>
              </div>
              <p role="status">{copyStatus}</p>
            </div>
          )}
          {enabled && <p className="text-xs text-ink-muted">取得先URL（キーはヘッダーで送信）<br />
            <code className="break-all">{siteOrigin()}/api/v1/rooms/{room.slug}/ranking</code></p>}
        </>
      )}
      <p role="status" className="text-sm">{message}</p>
    </section>
  );
}
