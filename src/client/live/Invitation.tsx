import { Hash, KeyRound, Link2 } from "lucide-react";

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
