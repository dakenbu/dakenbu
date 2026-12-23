import { type ReactNode, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser, WordPackDetail } from "../../shared/types";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { PhysicsFigure } from "../components/PhysicsFigure";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { api } from "../lib/api";
import { CHALLENGES, CHALLENGE_IDS, challengeNumber } from "../lib/challenges";
import { practiceResult, type PracticeResult } from "../lib/practice";
import { Link } from "../lib/router";
import { useVisit } from "../lib/useVisit";
import { TrainingPreview } from "../training/TrainingPreview";
import { trainingPage } from "../training/route";

interface HomePageProps {
  user: AuthUser | null;
}

const PACK_TAB_LABELS: Record<string, string> = {
  "preset-ja-academic": "論文・レポート",
  "preset-ja-it-ai": "情報科学・AI",
  "preset-ja-daily": "日常",
};

const STEP_LINK_CLASS =
  "btn-keycap-light w-full whitespace-nowrap px-4 py-2.5 text-sm font-bold text-[#202622] sm:w-auto sm:px-2 md:px-3.5 md:text-[15px]";

const PRACTICE_CARD =
  "group rounded-b-[7px] border border-rule border-t-[3px] border-t-pine bg-paper-white shadow-[0_3px_0_#E9E6DC] transition hover:border-pine focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine";
const PRACTICE_TITLE =
  "text-lg font-bold leading-snug text-ink transition-colors group-hover:text-pine";
const PRACTICE_LINK_ICON = "transition-transform motion-safe:group-hover:translate-x-0.5";

const SAMPLE_BOARD = [
  { rank: "01", name: "田中（M1）", kps: "5.82", score: "2,840" },
  { rank: "02", name: "佐藤（B4）", kps: "5.41", score: "2,610" },
  { rank: "03", name: "鈴木（教員）", kps: "4.98", score: "2,390" },
];

function PracticeHeading({ id, title, conditions }: { id: string; title: string; conditions: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="border-l-4 border-pine pl-3 text-base font-bold text-pine">
        {title}
      </h2>
      <span id={`${id}-conditions`} className="border border-pine/30 bg-pine-tint px-2.5 py-0.5 text-xs font-bold text-pine">
        {conditions}
      </span>
    </div>
  );
}

function PracticeEntry({ id, title, intro, preview, action, to }: {
  id: string;
  title: string;
  intro: ReactNode;
  preview: ReactNode;
  action: string;
  to: string;
}) {
  const props = {
    id: `${id}-guide`,
    "aria-labelledby": `${id}-action`,
    "aria-describedby": `${id}-intro training-conditions`,
    className: `${PRACTICE_CARD} mt-5 grid scroll-mt-44 items-center gap-y-4 px-4 pt-5 pb-6 text-center sm:scroll-mt-36 sm:grid-cols-2 sm:gap-y-5 sm:px-6 sm:pt-6 sm:pb-7 sm:text-left`,
  };
  const content = (
    <>
      <div>
        <h3 className={PRACTICE_TITLE}>{title}</h3>
        <p id={`${id}-intro`} className="mt-2 text-sm leading-6 text-ink-muted">{intro}</p>
      </div>
      <div className="sm:col-start-2 sm:row-span-2 sm:row-start-1">{preview}</div>
      <span id={`${id}-action`} className="btn-keycap px-6 py-3 font-bold sm:justify-self-start">
        {action}
        <PageLinkIcon className={PRACTICE_LINK_ICON} />
      </span>
    </>
  );
  // Load the temporary room with its own document-level referrer policy.
  return to === "/live" ? <a href={to} {...props}>{content}</a> :
    <Link to={to} {...props} {...(to === "/training" && trainingPage.intent)}>{content}</Link>;
}

function LivePreview() {
  return (
    <div aria-hidden="true" className="mx-auto max-w-64 text-sm">
      <div className="flex items-center gap-2 border-b border-rule pb-2 font-bold text-pine">
        <Users size={18} /> {SAMPLE_BOARD.length}人が参加
        <span className="ml-auto text-xs">スタートまで</span>
        <span className="font-mono text-2xl">3</span>秒
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {SAMPLE_BOARD.map(({ name }) => (
          <span key={name} className="bg-pine-tint px-1 py-1 text-xs font-bold text-pine">{name}</span>
        ))}
      </div>
    </div>
  );
}

function PassagePreview() {
  return (
    <div aria-hidden="true" className="mx-auto max-w-64 border-l-2 border-pine/35 pl-4 text-left text-base leading-8">
      <div className="border-b border-rule text-ink-muted">研究室の窓を開けると、</div>
      <div className="border-b border-rule">
        <span className="bg-pine-tint font-bold text-pine underline underline-offset-4">涼しい風が</span>入ってきた。
      </div>
      <div className="pt-2 font-mono text-lg tracking-wide text-ink-muted">
        <span className="text-pine">suzushi</span><span className="bg-pine text-white">i</span>kazega
      </div>
    </div>
  );
}

export function HomePage({ user }: HomePageProps) {
  const visit = useVisit("home");
  const [packs, setPacks] = useState<WordPackDetail[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("preset-ja-academic");
  const [isPlaying, setIsPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [lastResult, setLastResult] = useState<PracticeResult | null>(null);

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
    visit("finish");
    setLastResult(practiceResult(summary));
  };

  return (
    <div className="mx-auto max-w-3xl px-5 py-6 sm:px-6 sm:py-9">
      {!isPlaying && (
        <header className="mb-5 max-sm:-mt-3 sm:mb-10">
          <h1 className="text-2xl font-bold text-ink sm:text-3xl">
            チームでタイピングの<span className="inline-block">週間番付をつける</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-2 text-sm sm:mt-3 sm:gap-3 sm:text-base">
            <ul className="list-disc space-y-0.5 pl-5 text-ink-muted marker:text-pine sm:space-y-1">
              <li>登録はルームを作る人だけ。<span className="inline-block">参加者は招待リンクから参加</span></li>
              <li>同じ問題集で仲間と<span className="inline-block">今週のベストスコアを競う</span></li>
              <li>自己ベストの更新をチャットに自動通知</li>
              <li>ひとりでもタッチタイピングを<span className="inline-block">基礎から練習</span></li>
              <li>「あとは自明である」など、<span className="inline-block">物理あるあるで公開番付に挑戦</span></li>
            </ul>
            <a href="#room-guide" className="font-bold text-pine underline-offset-4 hover:underline">ルームの使い方 ↓</a>
          </div>
        </header>
      )}

      {/* Keep TypingGame mounted in the same tree position while playing. */}
      <section>
        {!isPlaying && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="border-l-4 border-pine pl-3 text-base font-bold text-pine">
                {GAME_DURATION_SEC}秒の腕試し
              </h2>
              <Link
                to={CHALLENGES.physics.path}
                className="-my-2.5 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine underline-offset-4 hover:underline sm:text-base"
              >
                {CHALLENGES.physics.label}に挑戦 <PageLinkIcon />
              </Link>
            </div>

            <div className="mt-3 flex items-center justify-center gap-6 border-b border-[#D6D3C7] pb-2.5 text-sm sm:mt-5">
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

        <div className={isPlaying ? "" : "sm:pt-2"}>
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
                startMode="firstKey"
                onFocusModeChange={setIsPlaying}
                onPlayingChange={playing => { if (playing) visit("start"); }}
                onComplete={handleComplete}
              />
            ))}
        </div>
      </section>

      {!isPlaying && (
        <>
          <section className="mt-10 pt-2" aria-labelledby="training">
            <div aria-hidden="true" className="wavy-divider mb-10" />
            <PracticeHeading id="training" title="打鍵部へ入部" conditions="ログイン不要" />
            <PracticeEntry
              id="training"
              title="はじめてのタイピング"
              intro={<>
                ホームポジションから始める<span className="inline-block">タッチタイピング。</span><br />
                Let's 打鍵！
                <span className="mt-1 block text-xs sm:hidden">パソコンか外付けキーボードが必要です。</span>
              </>}
              preview={<TrainingPreview />}
              action="基礎練習を始める"
              to="/training"
            />
            <PracticeEntry
              id="practice"
              title="自主練"
              intro={<>目的に合わせて練習メニューを選択。<br />練習後に自分の打鍵を振り返ろう！</>}
              preview={<PassagePreview />}
              action="自主練メニューを見る"
              to="/practice"
            />
            <PracticeEntry
              id="live"
              title="全体練習"
              intro={<>
                招待リンクで仲間を集めて、<span className="inline-block">一斉にスタート！</span><br />
                同じお題を{GAME_DURATION_SEC}秒間打って、<span className="inline-block">みんなで結果発表。</span>
              </>}
              preview={<LivePreview />}
              action="一時ルームを作る"
              to="/live"
            />
          </section>
          <section className="mt-12 pt-2" aria-labelledby="special-typing">
            <div aria-hidden="true" className="wavy-divider mb-10" />
            <PracticeHeading id="special-typing" title="物理の特別問題" conditions="ログイン不要 · 公開番付あり · スマホ対応" />

            <p className="mt-3 text-sm leading-relaxed text-[#58605A]">
              ルームを作らなくても今すぐ挑戦できる公開タイピングです。解説メモ付きで、完走後にそのまま公開番付へ記録を残せます。
            </p>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {CHALLENGE_IDS.map(id => {
                const { path, title, intro, sample, wordCount } = CHALLENGES[id];
                return (
                  <Link
                    key={id}
                    to={path}
                    className={`${PRACTICE_CARD} flex flex-col justify-between p-5 hover:-translate-y-0.5`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 font-mono text-xs font-bold text-[#176448]">
                            <span>{challengeNumber(id)}</span>
                            <span className="font-normal text-[#7E857F]">60秒 · 全{wordCount}問</span>
                          </div>
                          <h3 className={`mt-1.5 ${PRACTICE_TITLE}`}>
                            {title}
                          </h3>
                        </div>
                        <PhysicsFigure
                          topic={id}
                          className="h-12 w-24 shrink-0 text-[#176448] opacity-85 transition group-hover:opacity-100"
                        />
                      </div>

                      <p className="mt-2.5 text-xs leading-relaxed text-[#58605A]">{intro}</p>

                      <div className="mt-3 border-l-2 border-[#D6D3C7] pl-2.5 text-[11px] font-medium text-[#7E857F]">
                        出題例：{sample}
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-[#E6E3D8] pt-3 text-xs font-bold text-[#176448]">
                      <span>今すぐ挑戦する・公開番付を見る</span>
                      <PageLinkIcon className={PRACTICE_LINK_ICON} />
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
          <section className="mt-12 pt-2">
            <div aria-hidden="true" className="wavy-divider mb-10" />
            <h2 id="room-guide" className="scroll-mt-24 border-l-4 border-pine pl-3 text-base font-bold text-pine">
              ルームの使い方
            </h2>

            <ol
              aria-label="打鍵部の使い方"
              className="mt-6 flex flex-col items-center justify-center gap-2 sm:flex-row sm:gap-1.5 md:gap-2.5"
            >
              <li className="w-full shrink-0 sm:w-auto">
                <Link
                  to={user ? "/dashboard" : "/login?mode=register"}
                  className={STEP_LINK_CLASS}
                >
                  <span className="font-mono text-sm font-bold text-[#176448]">01</span>
                  <span>ルーム作成</span>
                  <PageLinkIcon className="text-pine" />
                </Link>
              </li>
              <li aria-hidden="true" className="workflow-arrow" />
              <li className="w-full shrink-0 sm:w-auto">
                <Link
                  to={user ? "/dashboard?next=webhook" : "/login?mode=register&next=webhook"}
                  className={STEP_LINK_CLASS}
                >
                  <span className="font-mono text-sm font-bold text-[#176448]">02</span>
                  <span>チャットツールで共有</span>
                  <PageLinkIcon className="text-pine" />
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
                  className={STEP_LINK_CLASS}
                >
                  <span className="font-mono text-sm font-bold text-[#176448]">03</span>
                  <span>週間番付を通知</span>
                  <span className="text-xs text-[#176448]">↓</span>
                </a>
              </li>
            </ol>

            <div className="mt-6 space-y-12">
              <div>
                <h3 className="text-lg font-bold text-[#202622] sm:text-xl">
                  記録の更新を Slack・Discord・Teams・Google Chat に自動通知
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
              <div>
                <h3 className="text-lg font-bold text-ink sm:text-xl">いつものルームで全体練習</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-ink-muted sm:text-base">
                  管理者が「全体練習」から参加者を募集できます。募集前に成績の保存を選ぶと、後からみんなの結果を見返せます。
                </p>
                <a href="/guide/room#live" className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-pine hover:underline">
                  全体練習の使い方 <PageLinkIcon />
                </a>
              </div>
            </div>
          </section>

          <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[#D6D3C7] pt-8">
            <div className="text-sm text-[#58605A]">
              参加するメンバーのアカウント登録は不要です。招待URLを貼るだけで始められます。
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-3 max-[360px]:gap-2 max-[360px]:[&>a]:px-2">
              <Link
                to={user ? "/dashboard" : "/login?mode=register"}
                className="btn-keycap px-3 py-3 text-sm font-bold sm:px-6"
              >
                {user ? "管理画面を開く" : "ルームを作る"}
                <PageLinkIcon />
              </Link>
              <Link to="/guide/start" className="btn-keycap-light px-3 py-3 text-sm font-bold sm:px-5">
                もっと詳しく
                <PageLinkIcon />
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
