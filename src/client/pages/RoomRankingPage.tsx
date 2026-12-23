import { useEffect, useState } from "react";
import type { RoomPublicInfo, RoomRankingResponse } from "../../shared/types";
import { api } from "../lib/api";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { Link, useLocation } from "../lib/router";
import { trainingPage } from "../training/route";

interface RoomRankingPageProps {
  slug: string;
}

export function RoomRankingPage({ slug }: RoomRankingPageProps) {
  const { search } = useLocation();
  const [room, setRoom] = useState<RoomPublicInfo | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<string>("");
  const [scope, setScope] = useState<"weekly" | "all">("weekly");
  const [ranking, setRanking] = useState<RoomRankingResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void api.getRoomPublic(slug).then((res) => {
      if (cancelled) return;
      setRoom(res.room);
      setSelectedPackId(initialPackId(res.room.packs, search));
    });
    return () => { cancelled = true; };
  }, [slug, search]);

  useEffect(() => {
    if (!selectedPackId) return;
    let cancelled = false;
    setLoading(true);
    void api
      .getRanking(slug, selectedPackId)
      .then((res) => { if (!cancelled) setRanking(res); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedPackId, slug]);

  const rows = scope === "weekly" ? (ranking?.weeklyRanking ?? []) : (ranking?.allTimeRanking ?? []);

  return (
    <div className="mx-auto max-w-5xl px-5 py-8 sm:px-6">
      <Link to={packLinks(`/r/${slug}`, selectedPackId).play} className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
        ← プレイ画面に戻る
      </Link>

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-4 border-b-2 border-[#202622] pb-4">
        <div>
          <h1 className="text-2xl font-bold text-[#202622]">
            {room?.name ?? "打鍵部"}　番付表
          </h1>
          {ranking && (
            <p className="mt-1 font-mono text-xs text-[#58605A]">
              対象週 {ranking.weekKey}（毎週月曜リセット）· 今週累計{" "}
              {ranking.weeklyTotalKeys.toLocaleString()} 打鍵（{ranking.weeklyTotalPlays} プレイ）
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-3">
          <Link to={packLinks(`/r/${slug}/training`, selectedPackId).play} {...trainingPage.intent} className="btn-keycap-light px-4 py-2 text-xs font-bold">
            基礎練習へ
          </Link>
          <Link to={packLinks(`/r/${slug}`, selectedPackId).play} className="btn-keycap px-4 py-2 text-xs font-bold">
            記録に挑戦する
          </Link>
        </div>
      </div>

      {/* Pack tabs + Weekly/All toggle */}
      <div className="mt-6 flex flex-wrap items-baseline justify-between gap-4 border-b border-[#D6D3C7]">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {room?.packs.map((pack) => (
            <button
              key={pack.id}
              type="button"
              onClick={() => setSelectedPackId(pack.id)}
              className={`-mb-px border-b-2 pb-2.5 transition cursor-pointer ${
                pack.id === selectedPackId
                  ? "border-[#176448] font-bold text-[#202622]"
                  : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
              }`}
            >
              {pack.title}
            </button>
          ))}
        </div>

        <div className="flex gap-4 pb-2 text-xs">
          <button
            type="button"
            onClick={() => setScope("weekly")}
            className={`cursor-pointer ${
              scope === "weekly"
                ? "font-bold text-[#176448] underline underline-offset-4"
                : "text-[#7E857F] hover:text-[#202622]"
            }`}
          >
            今週
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={`cursor-pointer ${
              scope === "all"
                ? "font-bold text-[#176448] underline underline-offset-4"
                : "text-[#7E857F] hover:text-[#202622]"
            }`}
          >
            歴代ベスト
          </button>
        </div>
      </div>

      {/* Two-column layout: Main Leaderboard Table + Weekly Growth sidebar */}
      <div className="mt-6 grid gap-10 lg:grid-cols-12">
        <div className="lg:col-span-8">
          {loading ? (
            <div className="py-12 text-center text-sm text-[#7E857F]">集計中…</div>
          ) : rows.length === 0 ? (
            <div className="border-b border-[#D6D3C7] py-14 text-center text-sm text-[#58605A]">
              まだ記録がありません。最初の記録を残してみましょう。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#202622] text-xs text-[#58605A]">
                  <tr>
                    <th className="py-2.5 pr-3">位</th>
                    <th className="py-2.5 pr-3">名前</th>
                    <th className="py-2.5 pr-3 text-right">スコア</th>
                    <th className="py-2.5 pr-3 text-center">評価</th>
                    <th className="py-2.5 pr-3 text-right">打/秒</th>
                    <th className="py-2.5 text-right">正確率</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D6D3C7] border-b border-[#D6D3C7]">
                  {rows.map((entry) => (
                    <tr key={entry.memberId} className={entry.rank === 1 ? "bg-[#E7F0EC]/60" : ""}>
                      <td
                        className={`py-3 pr-3 font-mono font-bold ${
                          entry.rank === 1 ? "text-[#176448]" : "text-[#7E857F]"
                        }`}
                      >
                        {String(entry.rank).padStart(2, "0")}
                      </td>
                      <td className="py-3 pr-3 font-bold text-[#202622]">{entry.nickname}</td>
                      <td className="py-3 pr-3 text-right font-mono font-bold text-[#202622]">
                        {entry.score.toLocaleString()}
                        <span className="ml-1 text-[11px] font-normal text-[#7E857F]">pt</span>
                      </td>
                      <td className="py-3 pr-3 text-center font-mono text-xs font-bold text-[#176448]">
                        {entry.rankGrade}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono text-xs text-[#58605A]">
                        {entry.keysPerSec.toFixed(2)}
                      </td>
                      <td className="py-3 text-right font-mono text-xs text-[#58605A]">
                        {entry.accuracy}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Growth Award */}
        <aside className="lg:col-span-4 lg:border-l lg:border-[#D6D3C7] lg:pl-8">
          <div className="border-b border-[#202622] pb-2 text-sm font-bold text-[#202622]">
            今週の伸び幅賞
          </div>
          <p className="mt-2 text-xs text-[#58605A]">
            前週以前の自己ベストから最もスコアを伸ばしたメンバーを表彰します。
          </p>

          {ranking && ranking.weeklyGrowth.length > 0 ? (
            <ol className="mt-4 divide-y divide-[#D6D3C7] border-y border-[#D6D3C7]">
              {ranking.weeklyGrowth.map((g, idx) => (
                <li key={g.memberId} className="flex items-baseline justify-between py-2.5 text-xs">
                  <span className="font-bold text-[#202622]">
                    <span className="mr-2 font-mono text-[#7E857F]">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    {g.nickname}
                  </span>
                  <span className="font-mono font-bold text-[#176448]">
                    +{g.improvement} pt (+{g.improvementPct}%)
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <div className="mt-4 border-y border-[#D6D3C7] py-6 text-center text-xs text-[#7E857F]">
              前週以前の記録を更新するとここに表示されます。
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
