import { useEffect, useState } from "react";
import { computeScoreMetrics } from "../../shared/scoring";
import type { AuthUser, ScoreResultData, WordPackDetail } from "../../shared/types";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { api } from "../lib/api";
import { Link } from "../lib/router";

interface HomePageProps {
  user: AuthUser | null;
}

const PACK_TAB_LABELS: Record<string, string> = {
  "preset-ja-academic": "論文・レポート",
  "preset-ja-it-ai": "情報科学・AI",
  "preset-ja-daily": "日常",
};

const SAMPLE_BOARD = [
  { rank: "01", name: "田中（M1）", kps: "5.82", score: "2,840" },
  { rank: "02", name: "佐藤（B4）", kps: "5.41", score: "2,610" },
  { rank: "03", name: "鈴木（教員）", kps: "4.98", score: "2,390" },
];

export function HomePage({ user }: HomePageProps) {
  const [packs, setPacks] = useState<WordPackDetail[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("preset-ja-academic");
  const [isPlaying, setIsPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [lastResult, setLastResult] = useState<{
    result: ScoreResultData;
    maxCombo: number;
    missKeyCounts: Record<string, number>;
    completedHints: Array<{ display: string; hint: string }>;
  } | null>(null);

  useEffect(() => {
    void api.getDemoPacks().then((res) => {
      const order = ["preset-ja-academic", "preset-ja-it-ai", "preset-ja-daily"];
      const sorted = [...res.packs].sort((a, b) => {
        const ai = order.indexOf(a.id);
        const bi = order.indexOf(b.id);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
      setPacks(sorted);
      if (sorted[0]) setSelectedPackId(sorted[0].id);
    });
  }, []);

  const selectedPack = packs.find((p) => p.id === selectedPackId) ?? packs[0] ?? null;

  const handleComplete = (summary: TypingRunSummary) => {
    const metrics = computeScoreMetrics(
      summary.correctKeys,
      summary.missKeys,
      summary.durationMs,
    );
    setLastResult({
      result: {
        id: "practice",
        ...metrics,
        correctKeys: summary.correctKeys,
        missKeys: summary.missKeys,
        completedWords: summary.completedWords,
        weeklyRank: 1,
        allTimeRank: 1,
        isPersonalBest: false,
        personalBestDiff: null,
        isNewWeeklyLeader: false,
        notifiedReason: null,
      },
      maxCombo: summary.maxCombo,
      missKeyCounts: summary.missKeyCounts,
      completedHints: summary.completedHints,
    });
  };

  return (
    <div className="mx-auto max-w-3xl px-5 py-10 sm:px-6 sm:py-12">
      {/* Section 1: これは何？ */}
      {!isPlaying && (
        <section className="pb-12">
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold text-[#176448]">
            これは何？
          </h2>

          <h1 className="mt-4 text-2xl font-bold text-[#202622] sm:text-3xl">
            チームでタイピングの週間番付をつける
          </h1>

          {/* Simple pure-CSS 3-step workflow diagram */}
          <ol
            aria-label="打鍵部の使い方"
            className="mt-6 flex flex-col items-center justify-center gap-2 sm:flex-row sm:flex-nowrap sm:justify-center sm:gap-2.5"
          >
            <li className="w-full shrink-0 sm:w-auto">
              <Link
                to={user ? "/dashboard" : "/login?mode=register"}
                className="btn-keycap-light w-full whitespace-nowrap px-4 py-2.5 text-sm font-bold text-[#202622] sm:w-auto sm:px-3.5 sm:text-[15px]"
              >
                <span className="font-mono text-sm font-bold text-[#176448]">01</span>
                <span>ルーム作成</span>
                <span className="text-xs text-[#176448]">→</span>
              </Link>
            </li>
            <li aria-hidden="true" className="workflow-arrow" />
            <li className="w-full shrink-0 sm:w-auto">
              <Link
                to={user ? "/dashboard?next=webhook" : "/login?mode=register&next=webhook"}
                className="btn-keycap-light w-full whitespace-nowrap px-4 py-2.5 text-sm font-bold text-[#202622] sm:w-auto sm:px-3.5 sm:text-[15px]"
              >
                <span className="font-mono text-sm font-bold text-[#176448]">02</span>
                <span>Slack・Discord・Teamsで共有</span>
                <span className="text-xs text-[#176448]">→</span>
              </Link>
            </li>
            <li aria-hidden="true" className="workflow-arrow" />
            <li className="w-full shrink-0 sm:w-auto">
              <a
                href="#ranking-example"
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById("ranking-example")?.scrollIntoView({ behavior: "smooth" });
                }}
                className="btn-keycap-light w-full whitespace-nowrap px-4 py-2.5 text-sm font-bold text-[#202622] sm:w-auto sm:px-3.5 sm:text-[15px]"
              >
                <span className="font-mono text-sm font-bold text-[#176448]">03</span>
                <span>週間番付を通知</span>
                <span className="text-xs text-[#176448]">↓</span>
              </a>
            </li>
          </ol>

          <ul className="mt-6 space-y-1.5 text-sm leading-relaxed text-[#58605A] sm:text-base">
            <li>・ルームの招待URLを貼るだけで、メンバーは登録なしですぐに参加できます。</li>
            <li>・標準の論文・IT問題に加え、チーム独自の専門用語リストを出題できます。</li>
            <li>・王座交代や自己ベスト更新、毎週金曜の集計が Slack・Discord・Teams に届きます。</li>
          </ul>
        </section>
      )}

      {/* Section 2: 試してみる — TypingGame stays mounted in the exact same tree position */}
      <section className={isPlaying ? "" : "pt-2"}>
        {!isPlaying && (
          <>
            <div aria-hidden="true" className="wavy-divider mb-10" />
            <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold text-[#176448]">
              試してみる
            </h2>

            <div className="mt-5 flex items-center justify-center gap-6 border-b border-[#D6D3C7] pb-2.5 text-sm">
              {packs.map((pack) => {
                const active = pack.id === selectedPack?.id;
                const shortLabel = PACK_TAB_LABELS[pack.id] ?? pack.title;
                return (
                  <button
                    key={pack.id}
                    type="button"
                    onClick={() => {
                      setSelectedPackId(pack.id);
                      setLastResult(null);
                      setRunKey((k) => k + 1);
                    }}
                    className={`-mb-[11px] border-b-2 pb-2.5 transition cursor-pointer ${
                      active
                        ? "border-[#176448] font-bold text-[#202622]"
                        : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
                    }`}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
          </>
        )}

        <div className={isPlaying ? "" : "pt-2"}>
          {selectedPack &&
            (lastResult ? (
              <div className="py-6">
                <ScoreResult
                  packTitle={selectedPack.title}
                  result={lastResult.result}
                  maxCombo={lastResult.maxCombo}
                  missKeyCounts={lastResult.missKeyCounts}
                  completedHints={lastResult.completedHints}
                  isDemo
                  onRetry={() => {
                    setLastResult(null);
                    setRunKey((k) => k + 1);
                  }}
                />
              </div>
            ) : (
              <TypingGame
                key={`${selectedPack.id}-${runKey}`}
                packTitle={selectedPack.title}
                words={selectedPack.words}
                onPlayingChange={setIsPlaying}
                onComplete={handleComplete}
              />
            ))}
        </div>
      </section>

      {/* Section 3: 説明 */}
      {!isPlaying && (
        <>
          <section className="mt-10 pt-2">
            <div aria-hidden="true" className="wavy-divider mb-10" />
            <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold text-[#176448]">
              説明
            </h2>

            <div className="mt-6 space-y-12">
              <div>
                <h3 className="text-lg font-bold text-[#202622] sm:text-xl">
                  記録の更新を Slack・Discord・Teams に自動通知
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#58605A] sm:text-base">
                  ルームを作って招待URLを貼るだけで、学生やチームメンバーはアカウント登録なしですぐに参加できます。
                  1位の入れ替わり、自己ベスト更新、毎週金曜のまとめだけがチャンネルに届きます。
                </p>

                <div className="mt-5 border border-[#D6D3C7] bg-[#FCFBF7] p-5 text-sm leading-relaxed">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[#202622]">打鍵部</span>
                    <span className="border border-[#D6D3C7] px-1.5 py-0.5 font-mono text-[11px] text-[#7E857F]">
                      APP
                    </span>
                    <span className="font-mono text-xs text-[#7E857F]">16:42</span>
                  </div>
                  <div className="mt-2.5 border-l-[3px] border-[#176448] pl-3.5">
                    <div className="font-bold text-[#202622]">王座交代【論文・レポート】</div>
                    <p className="mt-1 text-[#58605A]">
                      <strong className="text-[#202622]">田中（M1）</strong>{" "}
                      さんが佐藤さんを抜いて今週の1位になりました。
                    </p>
                    <div className="mt-1.5 font-mono text-xs text-[#58605A]">
                      2,840 pt · 5.82 打/秒 · 正確率 97.6%
                    </div>
                  </div>
                </div>
              </div>

              <div id="ranking-example" className="scroll-mt-24 border-t border-[#D6D3C7] pt-10">
                <h3 className="text-lg font-bold text-[#202622] sm:text-xl">
                  毎週リセットの番付表と、専門用語のカスタム出題
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#58605A] sm:text-base">
                  番付は毎週月曜日にリセットされ、前週からスコアを伸ばした人を表彰する「伸び幅賞」も集計されます。
                  研究室の専門用語リストを CSV や AI の出力から貼り付けて、オリジナルの問題集として出題することもできます。
                </p>

                <div className="mt-5 border border-[#D6D3C7] bg-[#FCFBF7] px-5 py-3">
                  <div className="flex items-baseline justify-between border-b border-[#D6D3C7] pb-2 text-xs text-[#7E857F]">
                    <span>今週の番付（イメージ）</span>
                    <span className="font-mono">論文・レポート</span>
                  </div>
                  <ol className="divide-y divide-[#D6D3C7]">
                    {SAMPLE_BOARD.map((row) => (
                      <li
                        key={row.rank}
                        className="flex items-baseline justify-between py-3 text-sm"
                      >
                        <div className="flex items-baseline gap-3">
                          <span
                            className={`font-mono font-bold ${
                              row.rank === "01" ? "text-[#176448]" : "text-[#7E857F]"
                            }`}
                          >
                            {row.rank}
                          </span>
                          <span className="font-bold text-[#202622]">{row.name}</span>
                        </div>
                        <div className="flex items-baseline gap-4 font-mono">
                          <span className="text-xs text-[#58605A]">{row.score} pt</span>
                          <span className="font-bold text-[#202622]">
                            {row.kps}{" "}
                            <span className="text-xs font-normal text-[#7E857F]">打/秒</span>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </div>
          </section>

          <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[#D6D3C7] pt-8">
            <div className="text-sm text-[#58605A]">
              参加するメンバーのアカウント登録は不要です。招待URLを貼るだけで始められます。
            </div>
            <Link
              to={user ? "/dashboard" : "/login?mode=register"}
              className="btn-keycap ml-auto shrink-0 px-6 py-3 text-sm font-bold"
            >
              {user ? "管理画面を開く →" : "ルームを作る →"}
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
