import { useEffect, useState } from "react";
import type { RoomSummary } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";

const unknownResult = "番付APIの変更結果が分かりません。";

export function RankingKeySettings({ room, onChange, onRefresh, busy, setBusy, blocked }: {
  room: Pick<RoomSummary, "id" | "slug" | "hasPasscode" | "rankingApiEnabled"> & { rankingKeyVersion: string | null };
  onChange: (version: string | null) => void;
  onRefresh: (err: unknown, context: string) => Promise<Pick<RoomSummary, "rankingApiEnabled"> & { rankingKeyVersion: string | null }>;
  busy: boolean;
  blocked: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [issued, setIssued] = useState<{ key: string; version: string } | null>(null);
  const [message, setMessage] = useState("");
  const [check, setCheck] = useState<{ before: string | null; reason?: string }>();
  const [copyStatus, setCopyStatus] = useState("");
  const enabled = room.rankingApiEnabled;
  const waiting = !!check && (blocked || busy);
  const visibleKey = enabled && issued?.version === room.rankingKeyVersion ? issued.key : null;

  useEffect(() => {
    // The first refresh and the button at the top of the page both update room.
    if (!check || waiting) return;
    const changed = enabled && check.before !== room.rankingKeyVersion;
    setMessage(check.reason ?? (changed
      ? "新しいキーが有効です。キーを保存できなかった場合は再発行してください。"
      : enabled ? "設定を再取得しました。番付APIは有効です。" : "設定を再取得しました。番付APIは無効です。"));
    setCheck(undefined);
  }, [check, waiting, enabled, room.rankingKeyVersion]);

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
      // The write might already have succeeded. Never replay it.
      const reason = err instanceof ApiError && err.status === 409 ? err.message : undefined;
      setCheck({ before: room.rankingKeyVersion, reason });
      // The retry notice outside the inert settings also needs the outcome.
      try { await onRefresh(err, reason ?? unknownResult); }
      catch { setIssued(null); }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 border-b border-rule pb-8 text-sm text-ink">
      <h2 className="text-base font-bold">番付API <span className="ml-2 text-xs text-pine">{waiting ? "未確認" : enabled ? "有効" : "無効"}</span></h2>
      <p className="leading-relaxed">
        専用キーを渡した相手は、このルームの全問題集の週間・歴代番付（順位、ニックネーム、得点）を取得できます。
        合言葉を設定・変更・解除してもキーは引き続き使えます。番付画面は、ルームのURLを知っていれば閲覧できます。
        <Link to="/docs/api" className="font-bold text-pine underline">使い方を見る</Link>
      </p>
      {!waiting && <div className="flex flex-wrap items-center gap-4">
        <button type="button" className="btn-keycap px-4 py-2 font-bold" disabled={busy}
          onClick={() => void change(enabled ? "rotate" : "issue")}>
          {enabled ? "キーを再発行" : "有効にしてキーを発行"}
        </button>
        {enabled && <button type="button" className="cursor-pointer text-shu underline" disabled={busy}
          onClick={() => void change("revoke")}>無効にする</button>}
      </div>}
      {!waiting && visibleKey && (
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
      {enabled && !waiting && <p className="text-xs text-ink-muted">取得先URL（キーはヘッダーで送信）<br />
        <code className="break-all">{siteOrigin()}/api/v1/rooms/{room.slug}/ranking</code></p>}
      <p role="status" className="text-sm">{waiting
        ? busy ? "番付APIの設定を確認しています。"
          : <>{check?.reason ?? unknownResult}上の「もう一度試す」で最新の設定を確認してください。</>
        : message}</p>
    </section>
  );
}
