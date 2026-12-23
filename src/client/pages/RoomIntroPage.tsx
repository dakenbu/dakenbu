import { useState } from "react";
import { FREE_MAX_CUSTOM_PACKS, FREE_MAX_ROOMS, ROOM_IP_RATE } from "../../shared/room-limits";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { AuthUser } from "../../shared/types";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { Link, restoreArticlePosition } from "../lib/router";
import { roomGuidePath, roomGuideTitle } from "./room-guide";

const examples = [
  {
    label: "輪講の準備", title: "初めての輪講に備える",
    text: "研究室の新メンバーと先輩が、論文でよく使う表現を一緒に練習します。",
    pack: "論文・レポート", word: "先行研究の調査", romaji: "senkoukenkyuunochousa",
    names: ["あおい", "田中先輩", "なつ"], scores: [2840, 2730, 2390],
  },
  {
    label: "記録に挑戦", title: "チームで記録を競う",
    text: "週の初めにみんなで同じ問題集に挑戦。週次まとめを設定すると、金曜にチャットで結果を振り返れます。",
    pack: "日常", word: "お疲れ様でした", romaji: "otsukaresamadeshita",
    names: ["さくら", "こなつ", "ヤマダ"], scores: [3210, 2970, 2640],
  },
  {
    label: "用語の復習", title: "授業の専門用語を復習する",
    text: "授業で扱った用語を専用の問題集に。短い解説を添えると、プレイ後に意味も復習できます。",
    pack: "機械学習の用語", word: "過学習", romaji: "kagakushuu",
    names: ["いとう", "はる", "ミナ"], scores: [2990, 2830, 2580],
  },
];

const steps = [
  ["管理者がルームを作る", "アカウントを登録し、研究室やチームの名前を入力します。入室できる人を限定したい場合は、合言葉を設定します。"],
  ["管理者が招待文をチャットに貼る", "ルームを作ると、招待URLを含む招待文が表示されます。コピーして、メンバーだけが見られるチャットに貼ります。合言葉は招待文に含まれないので、設定した場合は別に伝えてください。"],
  ["メンバーが問題集を選んで練習する", "メンバーは招待URLを開き、番付に表示するニックネームを入力します。合言葉がある場合は、あわせて入力します。まずは標準の問題集「日常」で、今週の記録を比べてみましょう。"],
];

const questions = [
  ["ルームや問題集は無料でいくつ作れますか？", `管理者1人につき${FREE_MAX_ROOMS}ルームまで、専用の問題集は1ルームにつき${FREE_MAX_CUSTOM_PACKS}件まで無料で作れます。それぞれの上限に達すると、それ以上は追加できません。自動で料金が発生することはありません。`],
  ["参加人数に上限はありますか？", <>
    ルームに定員はありません。同じIPアドレスからの入室・プレイ開始・スコア送信は、それぞれ{ROOM_IP_RATE.windowMs / 1000}秒間に{ROOM_IP_RATE.limit}回までです。{" "}
    <a className="font-bold text-pine underline underline-offset-4" href={roomGuidePath + "#large-groups"}>操作ごとの上限を見る</a>
  </>],
  ["番付は誰が見られますか？", "招待URLを知っている人は、合言葉を知らなくても番付のニックネームと得点を見られます。招待URLはメンバーだけに共有してください。"],
  ["プレイするたびにチャットに通知が届きますか？", "チャット連携は任意で、連携した後も「全プレイ結果を毎回通知」は初期状態ではオフです。Slack、Discord、Teams、Google Chat のいずれかで、毎週金曜の17時（日本時間）に届く「週次まとめ」だけを受け取ることもできます。"],
] as const;

const heading = "border-l-4 border-pine pl-3 text-xl font-bold";
const link = "inline-flex items-center gap-1 text-sm font-bold text-pine underline underline-offset-4";

export default function RoomIntroPage({ user }: { user: AuthUser | null }) {
  const [current, setCurrent] = useState(0);
  const example = examples[current];
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-4xl px-5 py-9 text-ink sm:px-6 sm:py-12">
      <Link to="/" className="text-sm text-ink-muted hover:underline">← 打鍵部トップへ</Link>
      <h1 className="mt-5 text-2xl font-bold leading-snug sm:text-3xl">
        研究室・チームで<span className="inline-block">打鍵部を始める</span>
      </h1>
      <div className="mt-4">
        <p className="max-w-2xl leading-7">
          打鍵部のルームでは、仲間と同じ問題集でタイピングを練習し、毎週の最高得点を競えます。1回{GAME_DURATION_SEC}秒で、何度でも挑戦できます。
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-sm leading-6 marker:text-pine sm:text-base">
          <li>管理者1人につき<strong>{FREE_MAX_ROOMS}ルームまで無料</strong>。自動課金はありません。</li>
          <li><strong>メンバーは登録不要</strong>。ニックネームで参加でき、人数に上限はありません。</li>
          <li>チャットで招待URLを共有します。入室用の合言葉は任意です。</li>
          <li>研究室やチーム専用の問題集も作れます。</li>
        </ul>
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-4">
          <Link to="/demo" className="btn-keycap-light px-5 py-3 text-sm font-bold">
            登録せずに{GAME_DURATION_SEC}秒試す <PageLinkIcon />
          </Link>
          <p className="text-sm text-ink-muted">ルームと体験版のどちらも物理キーボードが必要です。パソコンのブラウザをおすすめします。</p>
        </div>
      </div>

      <section className="mt-9 border-y border-rule py-8">
        <h2 className={heading}>ルームの活用例</h2>
        <div className="mt-5 grid items-start gap-6 md:grid-cols-2 md:gap-9">
          <div role="group" aria-label="活用例を選ぶ" className="grid grid-cols-3 divide-rule md:block md:divide-y">
            {examples.map(({ label, title, text }, i) => (
              <button key={title} type="button" aria-pressed={current === i}
                onClick={() => setCurrent(i)}
                className="group block w-full cursor-pointer border-rule py-3 hover:bg-paper-sub max-md:border-b-2 max-md:aria-pressed:border-pine aria-pressed:bg-pine-tint md:aria-pressed:shadow-[inset_3px_0_0_var(--color-pine)] md:px-4 md:py-4 md:text-left">
                <span className="text-sm font-bold group-aria-pressed:text-pine md:hidden">{label}</span>
                <span className="hidden items-center justify-between gap-2 font-bold group-aria-pressed:text-pine md:flex">
                  {title}
                </span>
                <span className="mt-1.5 hidden text-sm leading-6 text-ink-muted md:block">{text}</span>
              </button>
            ))}
            <p className="col-span-3 mt-4 text-sm leading-6 text-ink-muted md:hidden">
              <strong className="block text-ink">{example.title}</strong>{example.text}
            </p>
          </div>
          <figure aria-live="polite" aria-atomic="true" className="min-w-0 rounded-b-[7px] border border-rule border-t-[3px] border-t-pine bg-paper-white px-5 py-4 shadow-[0_3px_0_#E9E6DC]">
            <figcaption className="flex items-center justify-between gap-2 text-xs text-ink-muted">
              <span>プレイ例</span><strong className="text-ink">{example.pack}</strong>
            </figcaption>
            <div className="py-6 text-center">
              <p className="text-2xl font-bold">{example.word}</p>
              <p className="mt-2 font-mono text-base text-ink-muted sm:text-lg">
                <span className="text-pine">{example.romaji.slice(0, 4)}</span><span className="bg-pine text-paper">{example.romaji[4]}</span>{example.romaji.slice(5)}
              </p>
            </div>
            <p className="border-b border-ink pb-2 text-xs font-bold">今週の番付（例）</p>
            <ol className="divide-y divide-rule">
              {example.names.map((name, i) => (
                <li key={name} className="flex items-center gap-4 py-2.5 text-sm">
                  <span className="font-mono font-bold text-pine">0{i + 1}</span>{name}
                  <span className="ml-auto font-mono font-bold">{example.scores[i].toLocaleString("ja-JP")} pt</span>
                </li>
              ))}
            </ol>
          </figure>
        </div>
        <p className="mt-6 text-sm leading-7 text-ink-muted">
          番付には問題集ごとに、各メンバーの今週の最高得点が並びます。週間番付は毎週月曜の午前0時（日本時間）に切り替わります。
        </p>
      </section>

      <section className="mt-9">
        <h2 className={heading}>最初のプレイまで</h2>
        <ol className="mt-6 space-y-5">
          {steps.map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span aria-hidden="true" className="font-mono text-lg font-bold text-pine">0{i + 1}</span>
              <div>
                <h3 className="font-bold">{title}</h3>
                <p className="mt-1 text-sm leading-7 text-ink-muted">{text}</p>
                {i === 0 && (
                  <p className="mt-2 border-l-2 border-pine bg-paper-white px-3 py-2 text-sm leading-6">
                    <strong>合言葉で制限できるのは入室だけです。</strong>
                    招待URLを知っている人は、入室前でも番付のニックネームと得点を見られます。
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </section>
      <section className="mt-10">
        <h2 className={heading}>よくある質問</h2>
        <div className="mt-5 divide-y divide-rule border-y border-rule">
          {questions.map(([question, answer]) => (
            <details key={question} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-4 font-bold hover:text-pine">
                {question}
                {/* Sharing this small icon with the live room would add a JS request to both pages. */}
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
                  className="shrink-0 text-pine group-open:rotate-180" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <p className="pb-5 text-sm leading-7 text-ink-muted">{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <div className="mt-8 flex flex-wrap items-center justify-between gap-5">
        <div>
          <p className="mb-1 text-sm text-ink-muted">通知の設定や専用の問題集の作り方は、こちらで確認できます。</p>
          <Link to={roomGuidePath} className={link}>{roomGuideTitle} <PageLinkIcon /></Link>
        </div>
        <Link to={user ? "/dashboard" : "/login?mode=register"} className="btn-keycap px-6 py-3 text-sm font-bold">
          {user ? "管理画面を開く" : "ルームを作る"} <PageLinkIcon />
        </Link>
      </div>
    </article>
  );
}
