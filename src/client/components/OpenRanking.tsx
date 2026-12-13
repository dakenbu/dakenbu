import { useState } from "react";
import type { OpenRankingResponse } from "../../shared/types";

interface OpenRankingProps {
  title: string;
  ranking: OpenRankingResponse | null;
  loading: boolean;
  error: string | null;
  myPlayerId: string | null;
  scope: "weekly" | "all";
  onScopeChange: (scope: "weekly" | "all") => void;
  onRetryFetch: () => void;
}

const INITIAL_VISIBLE = 20;

export function OpenRanking({
  title,
  ranking,
  loading,
  error,
  myPlayerId,
  scope,
  onScopeChange,
  onRetryFetch,
}: OpenRankingProps) {
  const [expanded, setExpanded] = useState(false);

  const rows = scope === "weekly" ? (ranking?.weeklyRanking ?? []) : (ranking?.allTimeRanking ?? []);
  const visibleRows = expanded ? rows : rows.slice(0, INITIAL_VISIBLE);
  const totalPlayers =
    scope === "weekly" ? (ranking?.weeklyTotalPlayers ?? 0) : (ranking?.allTimeTotalPlayers ?? 0);

  return (
    <section className="open-ranking" aria-labelledby="open-ranking-heading">
      <div className="open-ranking-head">
        <div>
          <h2 id="open-ranking-heading" className="open-ranking-title">
            公開番付
            <span className="open-ranking-pack">{title}</span>
          </h2>
          {ranking && (
            <p className="open-ranking-meta">
              {scope === "weekly"
                ? `対象週 ${ranking.weekKey}（毎週月曜リセット）· ${ranking.weeklyTotalPlayers.toLocaleString("ja-JP")}人参加 · 累計 ${ranking.weeklyTotalKeys.toLocaleString("ja-JP")} 打鍵`
                : `歴代ベスト · ${ranking.allTimeTotalPlayers.toLocaleString("ja-JP")}人参加`}
            </p>
          )}
        </div>

        <div className="open-ranking-tabs" role="tablist" aria-label="集計期間の切り替え">
          <button
            type="button"
            role="tab"
            aria-selected={scope === "weekly"}
            onClick={() => {
              onScopeChange("weekly");
              setExpanded(false);
            }}
            className={scope === "weekly" ? "is-active" : undefined}
          >
            今週
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === "all"}
            onClick={() => {
              onScopeChange("all");
              setExpanded(false);
            }}
            className={scope === "all" ? "is-active" : undefined}
          >
            歴代ベスト
          </button>
        </div>
      </div>

      {loading && !ranking ? (
        <div className="open-ranking-empty">番付を集計中…</div>
      ) : error && !ranking ? (
        <div className="open-ranking-empty">
          <p>{error}</p>
          <button
            type="button"
            onClick={onRetryFetch}
            className="mt-3 text-xs font-bold text-[#176448] underline underline-offset-4 cursor-pointer"
          >
            再読み込み
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="open-ranking-empty">
          {scope === "weekly"
            ? "今週の記録はまだありません。完走後にニックネームを入れて最初の記録を残してみましょう。"
            : "まだ記録がありません。完走後にニックネームを入れて最初の記録を残してみましょう。"}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#202622] text-xs text-[#58605A]">
                <tr>
                  <th className="py-2.5 pr-3">位</th>
                  <th className="py-2.5 pr-3">名前</th>
                  <th className="py-2.5 pr-3 text-right">スコア</th>
                  <th className="py-2.5 pr-3 text-center">評価</th>
                  <th className="py-2.5 pr-3 text-right">打/秒</th>
                  <th className="hidden py-2.5 text-right sm:table-cell">正確率</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D6D3C7] border-b border-[#D6D3C7]">
                {visibleRows.map((entry) => {
                  const isMe = Boolean(myPlayerId && entry.memberId === myPlayerId);
                  return (
                    <tr
                      key={entry.memberId}
                      className={
                        isMe
                          ? "bg-[#E7F0EC]/80"
                          : entry.rank === 1
                            ? "bg-[#E7F0EC]/45"
                            : undefined
                      }
                    >
                      <td
                        className={`py-2.5 pr-3 font-mono font-bold ${
                          entry.rank === 1 || isMe ? "text-[#176448]" : "text-[#7E857F]"
                        }`}
                      >
                        {String(entry.rank).padStart(2, "0")}
                      </td>
                      <td className="py-2.5 pr-3 font-bold text-[#202622]">
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span className="break-all">{entry.nickname}</span>
                          {isMe && (
                            <span className="border border-[#176448]/35 bg-[#FCFBF7] px-1.5 py-0.5 text-[10px] font-bold text-[#176448]">
                              あなた
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono font-bold text-[#202622] whitespace-nowrap">
                        {entry.score.toLocaleString("ja-JP")}
                        <span className="ml-1 text-[11px] font-normal text-[#7E857F]">pt</span>
                      </td>
                      <td className="py-2.5 pr-3 text-center font-mono text-xs font-bold text-[#176448]">
                        {entry.rankGrade}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono text-xs text-[#58605A] whitespace-nowrap">
                        {entry.keysPerSec.toFixed(2)}
                      </td>
                      <td className="hidden py-2.5 text-right font-mono text-xs text-[#58605A] sm:table-cell">
                        {entry.accuracy}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {rows.length > INITIAL_VISIBLE && (
            <div className="mt-3 flex items-center justify-between text-xs text-[#58605A]">
              <span>
                上位 {visibleRows.length} 件を表示中（全 {totalPlayers.toLocaleString("ja-JP")} 人中）
              </span>
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="font-bold text-[#176448] underline-offset-4 hover:underline cursor-pointer"
              >
                {expanded ? "折りたたむ" : `上位${rows.length}件をすべて見る`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
