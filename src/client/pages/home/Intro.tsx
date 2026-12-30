import { ArrowRight } from "lucide-react";
import { useSyncExternalStore } from "react";
import { homeQuestion } from "../../../shared/search-copy";
import { GAME_DURATION_SEC } from "../../../shared/scoring";
import type { AuthUser } from "../../../shared/types";
import { PageLinkIcon } from "../../components/PageLinkIcon";
import { PhysicsFigure } from "../../components/PhysicsFigure";
import { CHALLENGES, CHALLENGE_IDS } from "../../lib/challenges";
import { Link } from "../../lib/router";
import typingDarkImage from "./typing-dark.webp";
import typingImage from "./typing.webp";
import "./home.css";

// WebKit fetches both the fallback and dark source of a dynamically mounted picture.
const dark = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
function watchAppearance(onChange: () => void) {
  dark?.addEventListener("change", onChange);
  return () => dark?.removeEventListener("change", onChange);
}

export function Introduction() {
  const image = useSyncExternalStore(
    watchAppearance, () => dark?.matches ? typingDarkImage : typingImage, () => typingImage,
  );
  return (
    <>
      <p className="home-definition leading-relaxed sm:text-base md:text-[17px]">
        <span className="inline-block">打鍵部は、ひとりでもチームでも楽しめる</span>
        <span className="inline-block"><strong className="text-pine">タイピング練習サイト</strong>です。</span>
      </p>
      <h1 className="home-question font-black leading-snug">
        {homeQuestion.map(part => <span key={part} className="inline-block">{part}</span>)}
      </h1>
      <img
        src={image}
        width={1038}
        height={630}
        fetchPriority="high"
        className="home-art home-picture"
        alt="机に向かい、楽しそうにキーボードを打つ部員"
      />
    </>
  );
}

// Lead with the familiar phrases on the home page without renumbering the courses.
const courses = ["physics", ...CHALLENGE_IDS.filter(id => id !== "physics")] as const;

export function PublicCourses() {
  return (
    <section className="home-courses border-t border-rule py-4 sm:py-5" aria-labelledby="special-typing">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="special-typing" className="home-heading">今すぐ挑戦できる公開タイピング</h2>
        <span className="text-xs font-bold text-pine sm:text-sm">登録不要・スマホ対応</span>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-ink-muted sm:text-sm">
        画面に出る言葉を{GAME_DURATION_SEC}秒間、ローマ字またはJISかなで打ちます。
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 sm:gap-4">
        {courses.map(id => {
          const course = CHALLENGES[id];
          return (
            <Link key={id} to={course.path} className="home-course group @container">
              <PhysicsFigure topic={id} compact className="w-9 shrink-0 text-pine @min-[17rem]:w-12 @min-[19rem]:w-16" />
              <span className="text-[13px] @min-[18rem]:text-sm">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="text-base font-black group-hover:text-pine @min-[18rem]:text-lg">{course.label}</strong>
                  <span className="text-xs text-ink-muted">全{course.wordCount}問</span>
                </span>
                <span className="mt-0.5 block text-balance">{course.homeDescription}</span>
                <span className="-ml-1.5 block text-ink-muted">「{course.sample}」</span>
              </span>
              <PageLinkIcon className="ml-auto text-pine" />
            </Link>
          );
        })}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-muted sm:text-sm">
        挑戦後、希望者は<span className="inline-block">ニックネームで公開ランキングに参加できます。</span>
      </p>
    </section>
  );
}

const steps = [
  ["ルームに名前をつける", "たとえば「藤本研」"],
  ["招待リンクを送る", "仲間はニックネームで参加"],
  ["今週の番付を見る", "好きな時間に打って順位を確認"],
];

export function RoomIntro({ user }: { user: AuthUser | null }) {
  return (
    <section id="room-guide" tabIndex={-1} aria-labelledby="room-heading" className="scroll-mt-20 border-y border-rule pt-5">
      <h2 id="room-heading" className="home-heading">仲間と使う「ルーム」って？</h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-muted sm:text-[15px]">
        研究室や職場の仲間で使う練習ページです。<span className="inline-block">同じ問題集で毎週の最高得点を競えます。</span>
      </p>
      <ol className="home-steps">
        {steps.map(([name, detail], index) => (
          <li key={name}>
            <div className="home-art home-scene" aria-hidden="true" />
            <div>
              <div className="text-[15px] font-bold md:text-base">
                <span className="mr-2 font-mono text-[13px] text-pine" aria-hidden="true">0{index + 1}</span>
                {name}
              </div>
              <span className="mt-0.5 block text-[13px] text-ink-muted">{detail}</span>
            </div>
            {index < steps.length - 1 && <ArrowRight className="home-step-arrow" aria-hidden="true" />}
          </li>
        ))}
      </ol>
      <div className="flex flex-col-reverse items-center justify-center gap-3 pb-5 sm:flex-row sm:gap-5">
        <Link to={user ? "/dashboard" : "/login?mode=register"} aria-describedby="room-accounts"
          className="btn-keycap-light w-full px-5 py-2.5 text-[15px] font-bold sm:w-auto">
          {user ? "管理画面を開く" : "ルームを作る"} <PageLinkIcon />
        </Link>
        <p id="room-accounts" className="text-center text-[13px] text-ink-muted sm:text-sm">
          <strong className="text-pine">登録は作る人だけ。</strong>参加者は登録不要です。
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-4 border-t border-dashed border-rule py-3 text-center text-sm">
        <span className="text-ink-muted">みんなで一斉に打てる一時ルーム。</span>
        {/* Load /live with its own document-level referrer policy. */}
        <a href="/live" className="inline-flex min-h-11 items-center gap-1 font-bold text-pine hover:underline">
          全体練習へ（全員登録不要） <PageLinkIcon />
        </a>
      </div>
    </section>
  );
}
