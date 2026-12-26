import { useEffect, useState } from "react";
import { Check, Copy, Hash, KeyRound, Link2 } from "lucide-react";
import { copyToClipboard } from "../lib/clipboard";

// The first two choices create the same protected room. Only the host's
// preferred way of sharing it differs.
const choices = ["number", "link-phrase", "link"] as const;
type InviteChoice = typeof choices[number];
const labels = {
  number: "部屋番号＋合言葉",
  "link-phrase": "招待リンク＋合言葉",
  link: "招待リンクだけ",
};
const anyone = "リンクがあれば誰でも参加できます。";
const hints = {
  number: "3文字の部屋番号を発行します。",
  "link-phrase": "リンク先で合言葉を入力します。",
  link: anyone + "部屋番号は発行しません。",
};

export function initialInvite(): InviteChoice {
  return choices.find(choice => choice === history.state?.liveInvite) ?? "number";
}

function InviteLabel({ choice }: { choice: InviteChoice }) {
  const Icon = choice === "number" ? Hash : Link2;
  const icon = "hidden shrink-0 @min-[18rem]:block";
  return <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-bold">
    <span className={`inline-flex items-center gap-1.5 ${choice === "link" ? "" : "w-[6em] @min-[18rem]:w-[7.5em]"}`}>
      <Icon size={17} className={icon} aria-hidden />
      {choice === "number" ? "部屋番号" : "招待リンク"}{choice === "link" && "だけ"}
    </span>
    {choice === "link" ? <span className="text-xs font-medium text-ink-muted">合言葉なし</span> :
      <span className="inline-flex items-center gap-1.5">
        <span className="mr-1 font-medium text-ink-muted">＋</span>
        <KeyRound size={16} className={icon} aria-hidden />合言葉
      </span>}
  </span>;
}

export function InviteChoices({ selected, disabled, choose }: {
  selected: InviteChoice; disabled: boolean; choose: (choice: InviteChoice) => void;
}) {
  return <>
    <fieldset className="@container mt-4 min-w-0 space-y-2" disabled={disabled}>
      <legend className="sr-only">招待方法</legend>
      {choices.map(choice =>
        <label key={choice} className={`flex min-h-13 cursor-pointer items-center gap-3 rounded border px-3 py-2.5
          ${selected === choice ? "border-pine bg-pine-tint text-pine" : "border-rule hover:border-rule-strong"}`}>
          <input type="radio" name="method" value={choice} checked={selected === choice} aria-label={labels[choice]}
            aria-describedby={choice === selected ? "invite-hint" : undefined}
            className="size-4 shrink-0 accent-pine" onChange={() => choose(choice)} />
          <InviteLabel choice={choice} />
        </label>)}
    </fieldset>
    <p className="mt-3 text-sm leading-6 text-pretty text-ink-muted" id="invite-hint" aria-live="polite">{hints[selected]}</p>
  </>;
}

export function Invite({ path, choice }: { path: string; choice?: InviteChoice }) {
  const [copied, setCopied] = useState<boolean>();
  const url = location.origin + path;
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const style = choice
    ? `${choice === "number" ? "btn-keycap-light" : "btn-keycap"} text-sm font-bold`
    : "btn-scissor-light text-xs sm:text-sm";
  const label = choice ? "招待リンク" : "招待URL";
  return <div className="min-w-0">
    <button type="button" className={style}
      onClick={async () => setCopied(await copyToClipboard(url))}>
      <span className="inline-flex items-center gap-2 px-3 py-2">
        {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        {copied ? "コピーしました" : label + "をコピー"}
      </span>
    </button>
    {copied === false && <label className="mt-3 block text-xs">こちらをコピーしてください
      <input aria-label={"全体練習の" + label} readOnly value={url}
        className="mt-1 block w-full min-w-0 border border-rule bg-paper-white px-2 py-1"
        onFocus={e => e.currentTarget.select()} /></label>}
  </div>;
}

export function HostInvitation({ slug, code, linkFirst, reserve }: {
  slug: string; code?: string; linkFirst: boolean; reserve: boolean;
}) {
  // A server-issued number determines whether a phrase is required. A local
  // display preference must never turn a protected link into an open one.
  const choice = !code ? "link" : linkFirst ? "link-phrase" : "number";
  const link = <Invite path={`/live/${slug}`} choice={choice} />;
  return <section aria-label="参加者に伝えるもの" className={`@container mt-4 border-l-[3px] border-pine pl-3 sm:pl-4 ${reserve ? "invisible" : ""}`}>
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="min-w-0">
        <div className="text-pine"><InviteLabel choice={choice} /></div>
        {choice === "number" ?
          <strong className="block font-mono text-5xl leading-tight tracking-widest text-pine sm:text-6xl" data-room-code>{code}</strong> :
          <div className="mt-2 mb-1">{link}</div>}
      </div>
      <div className="min-w-0 grow text-sm leading-6 text-pretty text-ink-muted">
        {choice === "number" ? <>
          {link}
          <p className="mt-2">リンクでも同じ合言葉が必要です。</p>
        </> : choice === "link-phrase" ? <>
          <p>リンクとは別に合言葉を伝えてください。</p>
          <p>部屋番号 <strong className="font-mono text-lg tracking-wider text-ink" data-room-code>{code}</strong> と合言葉でも参加できます。</p>
        </> : <p>{anyone}</p>}
      </div>
    </div>
  </section>;
}
