import { useLayoutEffect, type ReactNode } from "react";
import { karutaPath } from "../../shared/page-routes";
import { LIVE_CAPACITY } from "../../shared/room-live";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { Link } from "../lib/router";
import { TrainingPreview } from "../training/TrainingPreview";
import { trainingPage } from "../training/route";
import { HomeDemo, type DemoProps } from "./home/HomeDemo";
import { HomeGuide } from "./home/HomeGuide";
import { RoomIntro } from "./home/Intro";
import groupPracticeImage from "./home/group-practice.webp";
import karutaImage from "./home/karuta.webp";
import windowImage from "./home/window.webp";

const HOME_SUBHEADING = "text-base font-bold text-ink md:text-lg lg:text-xl";
const PRACTICE_CARD =
  "group rounded-b-[7px] border border-rule border-t-[3px] border-t-pine bg-paper-white shadow-[0_3px_0_#E9E6DC] transition hover:border-pine focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine";
const PRACTICE_TITLE =
  "block text-base font-bold leading-snug text-ink transition-colors group-hover:text-pine lg:text-lg";

const SAMPLE_BOARD = [
  { rank: "01", name: "田中（M1）", kps: "5.82", score: "2,840" },
  { rank: "02", name: "佐藤（B4）", kps: "5.41", score: "2,610" },
  { rank: "03", name: "鈴木（教員）", kps: "4.98", score: "2,390" },
];

function PracticeHeading({ id, title, conditions }: { id: string; title: string; conditions: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={id} className={HOME_SUBHEADING}>{title}</h3>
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
    "aria-describedby": `${id}-intro ${to === "/live" || to === karutaPath ? "live" : "training"}-conditions`,
    className: `${PRACTICE_CARD} mt-5 grid scroll-mt-44 items-center gap-y-4 px-4 pt-5 pb-6 text-center sm:scroll-mt-36 sm:grid-cols-2 sm:gap-y-5 sm:px-6 sm:pt-6 sm:pb-7 sm:text-left`,
  };
  const content = (
    <>
      <div>
        <strong className={PRACTICE_TITLE}>{title}</strong>
        <p id={`${id}-intro`} className="mt-2 text-sm leading-6 text-ink-muted">{intro}</p>
      </div>
      <div className="sm:col-start-2 sm:row-span-2 sm:row-start-1">{preview}</div>
      <span id={`${id}-action`} className="btn-keycap max-w-full px-6 py-3 font-bold max-[24rem]:px-2 sm:justify-self-start">
        {action}
        <PageLinkIcon />
      </span>
    </>
  );
  // Load /live with its own document-level referrer policy.
  if (to === "/live") return <a href={to} {...props}>{content}</a>;
  return <Link to={to} {...props} {...(to === "/training" && trainingPage.intent)}>{content}</Link>;
}

function PassagePreview() {
  return (
    <div aria-hidden="true" className="@container flex items-center justify-center gap-[min(3.5%,0.875rem)]">
      <img
        src={windowImage}
        alt=""
        width={420}
        height={420}
        loading="lazy"
        className="home-art h-auto w-35 min-w-0 max-w-[42%]"
      />
      <div className="w-[12em] max-w-full shrink-0 text-left text-base leading-8 @max-[20rem]:text-sm @max-[20rem]:leading-6.5">
        <div className="border-b border-rule text-ink-muted">研究室の窓を開けると、</div>
        <div className="border-b border-rule">
          <span className="bg-pine-tint font-bold text-pine underline underline-offset-4">涼しい風が</span>入ってきた。
        </div>
        <div className="wrap-anywhere pt-2 font-mono text-lg tracking-wide text-ink-muted @max-[20rem]:text-base">
          <span className="text-pine">suzushi</span><span className="bg-pine text-white">i</span>kazega
        </div>
      </div>
    </div>
  );
}

function LivePreview() {
  return (
    <div aria-hidden="true" className="mx-auto max-w-[21.75rem]">
      <img
        src={groupPracticeImage}
        alt=""
        width={1044}
        height={348}
        loading="lazy"
        className="home-art h-auto w-full"
      />
      <div className="mt-1.5 grid grid-cols-3 text-center text-sm wrap-anywhere tracking-normal text-ink-muted">
        {SAMPLE_BOARD.map(({ name }) => <span key={name}>{name}</span>)}
      </div>
    </div>
  );
}

export function HomePage(props: DemoProps) {
  const { user, focused } = props;
  // On a direct visit the browser can look for the fragment before React mounts.
  // Run only on page entry, not when the guide reappears after a demo.
  useLayoutEffect(() => {
    const hash = window.location.hash;
    if ((hash !== "#how-to" && hash !== "#room-guide") || window.scrollY || document.activeElement !== document.body) return;
    const guide = document.getElementById(hash.slice(1));
    guide?.scrollIntoView?.({ behavior: "instant" });
    guide?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="home-page mx-auto max-w-[57rem] px-4 pt-5 sm:px-6 sm:pt-8">
      <HomeDemo {...props} />
      {!focused && (
        <>
          <RoomIntro user={user} />
          <section className="pt-8" aria-labelledby="join-heading">
            <h2 id="join-heading" className="home-heading">打鍵部へ入部</h2>
            <section className="mt-5" aria-labelledby="training">
              <PracticeHeading id="training" title="一人で練習する" conditions="登録不要" />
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
            </section>
            <section className="mt-8" aria-labelledby="live">
              <PracticeHeading id="live" title="みんなで練習する" conditions="全員登録不要" />
              <PracticeEntry
                id="live"
                title="一時ルームで全体練習"
                intro={<>
                  2〜{LIVE_CAPACITY}人で同じお題を<span className="inline-block">{GAME_DURATION_SEC}秒間打ちます。</span><br />
                  部屋番号と合言葉か、<span className="inline-block">招待リンクで参加。</span>
                  <span className="mt-1 block text-xs sm:hidden">パソコンとキーボードが必要です。</span>
                </>}
                preview={<LivePreview />}
                action="全体練習を開く"
                to="/live"
              />
              <PracticeEntry
                id="karuta"
                title="打鍵かるた"
                intro={<>
                  2人で挑む、百人一首の3枚勝負。<br />
                  <span className="inline-block max-w-full">上の句を読み、</span><span className="inline-block max-w-full">下の句を先に打とう。</span>
                </>}
                preview={<img src={karutaImage} alt="" width={160} height={160} loading="lazy"
                  className="home-art mx-auto aspect-square h-auto w-[160px] max-w-full object-contain brightness-110" />}
                action="打鍵かるたを開く"
                to={karutaPath}
              />
            </section>
          </section>
          <HomeGuide />
          <section className="mt-6 border-t border-rule pt-8" aria-labelledby="room-features">
            <h2 id="room-features" className="home-heading">ルームでできること</h2>
            <div className="mt-5 space-y-10">
              <div>
                <h3 className={HOME_SUBHEADING}>
                  記録の更新を Slack・Discord・Teams・Google Chat に自動通知
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#58605A] sm:text-base">
                  ルームにチャットを連携すると、1位の入れ替わりや自己ベストの更新、毎週金曜のまとめを受け取れます。
                </p>
                <Link to={user ? "/dashboard?next=webhook" : "/login?mode=register&next=webhook"}
                  className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                  チャット連携を設定する <PageLinkIcon />
                </Link>

                <div className="mt-3 border border-[#D6D3C7] bg-[#FCFBF7] p-5 text-sm leading-relaxed">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[#202622]">打鍵部</span>
                    <span className="border border-[#D6D3C7] px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
                      APP
                    </span>
                    <span className="font-mono text-xs text-ink-muted">16:42</span>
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

              <div id="ranking-example" className="scroll-mt-24">
                <h3 className={HOME_SUBHEADING}>
                  毎週リセットの番付表と、専門用語のカスタム出題
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#58605A] sm:text-base">
                  番付は毎週月曜日にリセットされ、前週からスコアを伸ばした人を表彰する「伸び幅賞」も集計されます。
                  研究室の専門用語リストを CSV や AI の出力から貼り付けて、オリジナルの問題集として出題することもできます。
                </p>

                <div className="mt-5 border border-[#D6D3C7] bg-[#FCFBF7] px-3 py-3 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#D6D3C7] pb-2 text-xs text-ink-muted">
                    <span>藤本研の今週の番付（例）</span>
                    <span className="font-mono">論文・レポート</span>
                  </div>
                  <ol className="divide-y divide-[#D6D3C7]">
                    {SAMPLE_BOARD.map((row) => (
                      <li
                        key={row.rank}
                        className="flex flex-wrap items-baseline justify-between gap-1 py-3 text-sm"
                      >
                        <div className="flex items-baseline gap-1.5 sm:gap-3">
                          <span
                            className={`font-mono font-bold ${
                              row.rank === "01" ? "text-[#176448]" : "text-ink-muted"
                            }`}
                          >
                            {row.rank}
                          </span>
                          <span className="font-bold text-[#202622]">{row.name}</span>
                        </div>
                        <div className="ml-auto flex items-baseline gap-2 font-mono sm:gap-4">
                          <span className="text-xs text-[#58605A]">{row.score} pt</span>
                          <span className="font-bold text-[#202622]">
                            {row.kps}{" "}
                            <span className="text-xs font-normal text-ink-muted">打/秒</span>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
              <div>
                <h3 className={HOME_SUBHEADING}>いつものルームで全体練習</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-ink-muted sm:text-base">
                  管理者が「全体練習」から参加者を募集できます。募集前に成績の保存を選ぶと、後からみんなの結果を見返せます。
                </p>
                <a href="/guide/room#live" className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                  全体練習の使い方 <PageLinkIcon />
                </a>
              </div>
            </div>
          </section>
          <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[#D6D3C7] pt-8">
            <p id="room-invite" className="text-sm leading-relaxed text-ink-muted">
              アカウント登録はルームを作る人だけ。<span className="inline-block">仲間は招待リンクから登録なしで参加できます。</span>
            </p>
            <div className="ml-auto flex flex-wrap items-center gap-3 max-[360px]:gap-2">
              <Link
                to={user ? "/dashboard" : "/login?mode=register"}
                aria-describedby="room-invite"
                className="btn-keycap px-3 py-3 text-sm font-bold max-[360px]:px-2 sm:px-6"
              >
                {user ? "管理画面を開く" : "ルームを作る"}
                <PageLinkIcon />
              </Link>
              <Link to="/guide/start" className="action-link">
                <span>もっと詳しく<PageLinkIcon /></span>
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
