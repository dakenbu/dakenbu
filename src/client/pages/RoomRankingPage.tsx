import { ArrowLeft, Award, Crown, Flame, Keyboard, TrendingUp, Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import type { RoomPublicInfo, RoomRankingResponse } from "../../shared/types";
import { api } from "../lib/api";
import { Link } from "../lib/router";

interface RoomRankingPageProps {
  slug: string;
}

export function RoomRankingPage({ slug }: RoomRankingPageProps) {
  const [room, setRoom] = useState<RoomPublicInfo | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<string>("");
  const [scope, setScope] = useState<"weekly" | "all">("weekly");
  const [ranking, setRanking] = useState<RoomRankingResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void api.getRoomPublic(slug).then((res) => {
      setRoom(res.room);
      if (res.room.packs[0]) setSelectedPackId(res.room.packs[0].id);
    });
  }, [slug]);

  useEffect(() => {
    if (!selectedPackId) return;
    setLoading(true);
    void api
      .getRanking(slug, selectedPackId)
      .then((res) => setRanking(res))
      .finally(() => setLoading(false));
  }, [selectedPackId, slug]);

  const rows = scope === "weekly" ? (ranking?.weeklyRanking ?? []) : (ranking?.allTimeRanking ?? []);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            to={`/r/${slug}`}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>プレイ画面に戻る</span>
          </Link>
          <h1 className="mt-2 flex items-center gap-2 text-2xl font-extrabold text-white">
            <Trophy className="h-6 w-6 text-amber-400" />
            <span>{room?.name ?? "ルーム"} ランキング</span>
          </h1>
        </div>

        <Link
          to={`/r/${slug}`}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 shadow-md transition hover:brightness-110"
        >
          <Keyboard className="h-4 w-4" />
          <span>記録に挑戦する</span>
        </Link>
      </div>

      {/* Room Highlights */}
      {ranking && (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-400">
              <Keyboard className="h-4 w-4" />
              <span>今週のルーム合計打鍵数 ({ranking.weekKey})</span>
            </div>
            <div className="mt-2 font-mono text-3xl font-black text-white">
              {ranking.weeklyTotalKeys.toLocaleString()}
              <span className="ml-1 text-sm font-medium text-slate-400">打</span>
            </div>
            <div className="mt-1 text-xs text-slate-500">
              計 {ranking.weeklyTotalPlays} プレイ
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 sm:col-span-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
              <TrendingUp className="h-4 w-4" />
              <span>今週の成長賞（過去ベストからの伸び幅 TOP）</span>
            </div>
            {ranking.weeklyGrowth.length === 0 ? (
              <p className="mt-2 text-xs text-slate-400">
                前週以前の記録を更新するとここに成長賞として表彰されます！
              </p>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {ranking.weeklyGrowth.map((g, idx) => (
                  <div
                    key={g.memberId}
                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs"
                  >
                    <Flame className="h-3.5 w-3.5 text-emerald-400" />
                    <strong className="text-white">
                      {idx + 1}. {g.nickname}
                    </strong>
                    <span className="font-mono font-bold text-emerald-300">
                      +{g.improvement} pt (+{g.improvementPct}%)
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pack Tabs & Scope Toggle */}
      <div className="mt-7 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {room?.packs.map((pack) => (
            <button
              key={pack.id}
              type="button"
              onClick={() => setSelectedPackId(pack.id)}
              className={`rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                pack.id === selectedPackId
                  ? "bg-indigo-600 text-white"
                  : "border border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200"
              }`}
            >
              {pack.title}
            </button>
          ))}
        </div>

        <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
          <button
            type="button"
            onClick={() => setScope("weekly")}
            className={`rounded-lg px-3 py-1.5 font-bold transition cursor-pointer ${
              scope === "weekly" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
            }`}
          >
            今週 ({ranking?.weekKey ?? ""})
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={`rounded-lg px-3 py-1.5 font-bold transition cursor-pointer ${
              scope === "all" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-white"
            }`}
          >
            歴代ベスト
          </button>
        </div>
      </div>

      {/* Leaderboard Table */}
      <div className="mt-4 overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/75 shadow-xl">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">集計中...</div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <Award className="mx-auto h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm font-bold text-slate-300">まだ記録がありません</p>
            <p className="mt-1 text-xs text-slate-500">初代1位の座を狙ってみましょう！</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-950/70 text-xs text-slate-400">
                <tr>
                  <th className="px-5 py-3">順位</th>
                  <th className="px-5 py-3">メンバー</th>
                  <th className="px-5 py-3 text-right">スコア</th>
                  <th className="px-5 py-3 text-center">ランク</th>
                  <th className="px-5 py-3 text-right">速度</th>
                  <th className="px-5 py-3 text-right">正確率</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rows.map((entry) => (
                  <tr
                    key={entry.memberId}
                    className={
                      entry.rank === 1
                        ? "bg-amber-500/5"
                        : "transition hover:bg-slate-800/35"
                    }
                  >
                    <td className="px-5 py-3.5 font-mono font-bold">
                      {entry.rank === 1 ? (
                        <span className="inline-flex items-center gap-1 text-amber-400">
                          <Crown className="h-4 w-4" /> 1
                        </span>
                      ) : entry.rank === 2 ? (
                        <span className="text-slate-300">🥈 2</span>
                      ) : entry.rank === 3 ? (
                        <span className="text-amber-600">🥉 3</span>
                      ) : (
                        <span className="text-slate-500">#{entry.rank}</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 font-bold text-white">{entry.nickname}</td>
                    <td className="px-5 py-3.5 text-right font-mono text-base font-extrabold text-indigo-300">
                      {entry.score.toLocaleString()}
                      <span className="ml-1 text-xs font-normal text-slate-500">pt</span>
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span className="inline-block rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs font-extrabold text-white">
                        {entry.rankGrade}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right font-mono text-xs text-cyan-300">
                      {entry.keysPerSec} 打/秒
                    </td>
                    <td className="px-5 py-3.5 text-right font-mono text-xs text-emerald-300">
                      {entry.accuracy}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
