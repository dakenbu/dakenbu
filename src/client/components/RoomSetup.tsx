import { useState } from "react";
import { providerDisplayName, type RoomSummary } from "../../shared/types";
import { copyToClipboard } from "../lib/clipboard";
import { Link } from "../lib/router";

export function setupStep(search: string) {
  const step = new URLSearchParams(search).get("setup");
  return step === "invite" || step === "notify" || step === "ready" ? step : null;
}

const primary = "btn-keycap inline-block px-5 py-2.5 text-sm font-bold";
const secondary = "action-link";

export function RoomSetup({ room, step, inviteUrl }: {
  room: Pick<RoomSummary, "id" | "name" | "slug" | "hasPasscode" | "webhookProvider" | "webhookUrlHint">;
  step: NonNullable<ReturnType<typeof setupStep>>;
  inviteUrl: string;
}) {
  const [copy, setCopy] = useState<"idle" | "ok" | "error">("idle");
  const admin = `/dashboard/rooms/${room.id}`;
  const invitation = [
    `打鍵部の「${room.name}」で一緒にタイピングを練習しませんか？`,
    room.hasPasscode ? "ニックネームと合言葉で参加できます。合言葉は別途お知らせします。" : "ニックネームだけで参加できます。",
    inviteUrl,
  ].join("\n");
  const current = { invite: 1, notify: 2, ready: 3 }[step];

  return (
    <section className="mt-5 text-ink">
      <ol aria-label="ルームの準備" className="grid grid-cols-4 gap-1 text-center text-xs font-bold sm:text-sm">
        {["作成", "招待", "通知（任意）", "準備完了"].map((label, index) => (
          <li key={label} aria-current={index === current ? "step" : undefined}
            className={`border-b-2 pb-2 ${index === current ? "border-pine text-pine" : "border-rule text-ink-muted"}`}>
            {label}
          </li>
        ))}
      </ol>
      <p className="mt-8 break-words text-sm font-bold text-pine">{room.name}</p>
      <h1 className="mt-1 text-2xl font-bold" aria-live="polite">
        {{ invite: "ルームを作成しました", notify: "チャット通知を設定する", ready: "準備完了" }[step]}
      </h1>
      {step === "invite" && (
        <>
          <p className="mt-3 text-sm">招待文をコピーして、メンバーのいるチャットに貼り付けてください。</p>
          <textarea readOnly aria-label="招待文" value={invitation} rows={5} onFocus={e => e.target.select()}
            className="mt-4 w-full border border-rule-strong bg-paper-white p-4 text-sm leading-relaxed" />
          {room.hasPasscode && <p className="mt-1 text-sm font-bold">合言葉は招待文に含まれません。別途メンバーに伝えてください。</p>}
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <button type="button" className={copy === "ok" ? secondary : primary}
              onClick={async () => setCopy(await copyToClipboard(invitation) ? "ok" : "error")}>
              <span>{copy === "ok" ? "もう一度コピー" : "招待文をコピー"}</span>
            </button>
            <Link className={copy === "ok" ? primary : secondary} to={`${admin}?setup=notify`}><span>次へ進む</span></Link>
          </div>
          <p role="status" className="mt-3 text-sm">
            {copy === "ok" && "コピーしました。チャットに貼り付けて送信してください。"}
            {copy === "error" && "コピーできませんでした。上の招待文を選択して手動でコピーしてください。"}
          </p>
        </>
      )}
      {step === "notify" && (
        <>
          <p className="mt-3 text-sm">
            番付の更新などをチャットに知らせたい場合は、通知先を選んでください。
            <span className="inline-block">通知なしでもすぐに練習できます。</span>
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-5">
            <Link className={primary} to={`${admin}?setup=ready`}>
              {room.webhookUrlHint ? "準備を完了する" : "あとで設定"}
            </Link>
            <Link className={secondary} to={`${admin}?setup=invite`}><span>招待文に戻る</span></Link>
          </div>
        </>
      )}
      {step === "ready" && (
        <>
          {room.webhookUrlHint && room.webhookProvider && (
            <p className="mt-3 text-sm">{providerDisplayName(room.webhookProvider)} と連携しました。</p>
          )}
          <p className="mt-3 text-sm">ルームに入って、標準の問題集で最初の記録を残しましょう。</p>
          <div className="mt-6 flex flex-wrap items-center gap-5">
            <Link className={primary} to={`/r/${room.slug}`}>自分で打ってみる</Link>
            <Link className={secondary} to={admin}><span>ルーム設定を開く</span></Link>
          </div>
        </>
      )}
    </section>
  );
}
