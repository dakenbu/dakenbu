import { useEffect, useState } from "react";
import type { RoomPublicInfo, RoomRankingResponse } from "../../shared/types";
import { useJstWeek } from "../lib/useJstWeek";
import { isCurrentWeek } from "../lib/practice";
import { api } from "../lib/api";
import { packLinks } from "../../shared/pack-links";
import { Link, useLocation } from "../lib/router";
import { trainingPage } from "../training/route";

interface RoomRankingPageProps {
  slug: string;
}

export function RoomRankingPage({ slug }: RoomRankingPageProps) {
  const { search } = useLocation();
  return <RoomRanking key={JSON.stringify([slug, search])} slug={slug} search={search} />;
}

function RoomRanking({ slug, search }: { slug: string; search: string }) {
  const [directory, setDirectory] = useState<{ room: RoomPublicInfo; week: string } | null>(null);
  const [titles, setTitles] = useState(() => new Map<string, string>());
  const [request, setRequest] = useState(() => ({ id: new URLSearchParams(search).get("packId") || "" }));
  const week = useJstWeek();
  const room = directory?.week === week ? directory.room : null;
  const [scope, setScope] = useState<"weekly" | "all">("weekly");
  const [ranking, setRanking] = useState<RoomRankingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A pack can disappear between the room lookup and the ranking request.
  // Keep the tabs and every link tied to the actual response in that case.
  const target = room?.packs.find(pack => pack.id === request.id) ?? room?.packs[0];
  const selectedPackId = ranking?.packId ?? target?.id ?? "";

  function select(id: string) {
    setRanking(null);
    setError(null);
    setRequest({ id });
  }

  useEffect(() => {
    let cancelled = false;
    setRanking(null);
    setError(null);
    const load = async () => {
      if (!room) {
        const res = await api.getRoomPublic(slug);
        if (cancelled) return;
        if (!res.room.packs.length) {
          setError("公開中の問題集がありません。");
          return;
        }
        setTitles(new Map());
        setDirectory({ room: res.room, week });
        if (!request.id) setRequest({ id: res.room.packs[0].id });
        return;
      }
      if (!target) return;
      const res = await api.getRanking(slug, target.id);
      if (cancelled) return;
      if (!room.packs.some(pack => pack.id === res.packId)) {
        setError("問題集の一覧が変わりました。読み込み直してください。");
        return;
      }
      setTitles(previous => new Map(previous).set(res.packId, res.packTitle));
      setRanking(res);
    };
    void load().catch(() => {
      if (!cancelled) setError("番付を読み込めませんでした。");
    });
    return () => { cancelled = true; };
  }, [request, room, slug, target, week]);

  const weekly = ranking && isCurrentWeek(ranking.weekKey) ? ranking : null;
  const displayError = error ?? (scope === "weekly" && ranking && !weekly ? "今週の番付はまだ取得できません。歴代ベストは表示できます。" : null);
  const rows = scope === "weekly" ? (weekly?.weeklyRanking ?? []) : (ranking?.allTimeRanking ?? []);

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
          {weekly && (
            <p className="mt-1 font-mono text-xs text-[#58605A]">
              対象週 {weekly.weekKey}（毎週月曜リセット）· 今週累計{" "}
              {weekly.weeklyTotalKeys.toLocaleString()} 打鍵（{weekly.weeklyTotalPlays} プレイ）
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-3">
          <Link to={packLinks(`/r/${slug}/training`, selectedPackId).play} {...trainingPage.intent} className="btn-scissor-light text-xs">
            <span className="px-4 py-2">基礎練習へ</span>
          </Link>
          <Link to={packLinks(`/r/${slug}`, selectedPackId).play} className="btn-scissor text-xs">
            <span className="px-4 py-2">記録に挑戦する</span>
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
              aria-pressed={pack.id === selectedPackId}
              onClick={() => select(pack.id)}
              className={`-mb-px border-b-2 pb-2.5 transition cursor-pointer ${
                pack.id === selectedPackId
                  ? "border-[#176448] font-bold text-[#202622]"
                  : "border-transparent font-medium text-ink-muted hover:text-[#202622]"
              }`}
            >
              {titles.get(pack.id) ?? pack.title}
            </button>
          ))}
        </div>

        <div role="group" aria-label="集計期間の切り替え" className="flex gap-4 text-xs [&_button]:min-h-11 [&_button]:min-w-11">
          <button
            type="button"
            aria-pressed={scope === "weekly"}
            onClick={() => setScope("weekly")}
            className={`cursor-pointer ${
              scope === "weekly"
                ? "font-bold text-[#176448] underline underline-offset-4"
                : "text-ink-muted hover:text-[#202622]"
            }`}
          >
            今週
          </button>
          <button
            type="button"
            aria-pressed={scope === "all"}
            onClick={() => setScope("all")}
            className={`cursor-pointer ${
              scope === "all"
                ? "font-bold text-[#176448] underline underline-offset-4"
                : "text-ink-muted hover:text-[#202622]"
            }`}
          >
            歴代ベスト
          </button>
        </div>
      </div>

      {/* Two-column layout: Main Leaderboard Table + Weekly Growth sidebar */}
      <div className="mt-6 grid gap-10 lg:grid-cols-12">
        <div className="lg:col-span-8">
          {ranking && ranking.packId !== request.id && (
            <p className="mb-3 text-sm text-[#58605A]" role="status">
              選んだ問題集は現在利用できないため、{ranking.packTitle}の番付を表示しています。
            </p>
          )}
          {displayError ? (
            <div className="py-12 text-center text-sm text-[#58605A]" role="alert">
              {displayError}
              <button type="button" className="ml-2 font-bold text-[#176448] underline" onClick={() => {
                setDirectory(null);
                select(request.id);
              }}>番付を再読み込み</button>
            </div>
          ) : !ranking ? (
            <div className="py-12 text-center text-sm text-ink-muted">集計中…</div>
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
                          entry.rank === 1 ? "text-[#176448]" : "text-ink-muted"
                        }`}
                      >
                        {String(entry.rank).padStart(2, "0")}
                      </td>
                      <td className="py-3 pr-3 font-bold text-[#202622]">{entry.nickname}</td>
                      <td className="py-3 pr-3 text-right font-mono font-bold text-[#202622]">
                        {entry.score.toLocaleString()}
                        <span className="ml-1 text-[11px] font-normal text-ink-muted">pt</span>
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

          {weekly && weekly.weeklyGrowth.length > 0 ? (
            <ol className="mt-4 divide-y divide-[#D6D3C7] border-y border-[#D6D3C7]">
              {weekly.weeklyGrowth.map((g, idx) => (
                <li key={g.memberId} className="flex items-baseline justify-between py-2.5 text-xs">
                  <span className="font-bold text-[#202622]">
                    <span className="mr-2 font-mono text-ink-muted">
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
            <div className="mt-4 border-y border-[#D6D3C7] py-6 text-center text-xs text-ink-muted">
              前週以前の記録を更新するとここに表示されます。
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
