import { type ComponentProps, useEffect, useState } from "react";
import { ERASE_WITHIN, tournamentDeadlines } from "../../shared/tournament";
import { TEMP_PACKS } from "../../shared/room-live";

export const listPath = "/dashboard/tournaments";
export const field = "mt-1 block w-full min-w-0 max-w-full rounded-sm border border-rule-strong bg-paper-white px-3 py-2 text-base font-normal text-ink focus:outline-2 focus:outline-pine";
export const link = "inline-flex min-h-11 items-center font-bold text-pine underline-offset-4 hover:underline";
export const panel = "space-y-4 border-y border-rule-strong bg-paper-white px-4 py-5 sm:px-6";
export const buttons = "flex flex-wrap items-center gap-3";
export const packTitle = (id: string) => TEMP_PACKS.find(pack => pack.id === id)?.title ?? "問題集";
export const formatJst = (time: number) => new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "medium", hourCycle: "h23",
}).format(time);

export function Key({ children, primary, ...props }: ComponentProps<"button"> & {primary?: boolean}) {
  return <button type="button" className={primary ? "btn-scissor" : "btn-scissor-light"} {...props}>
    <span className="px-3.5 py-2 text-sm">{children}</span>
  </button>;
}

export function Alert({ text }: { text?: string }) {
  return text ? <p className="border-l-2 border-shu bg-shu-tint px-3 py-2 text-sm font-medium text-shu" role="alert">{text}</p> : null;
}

export function LoginInNewTab({ onConfirm }: { onConfirm: () => void }) {
  return <div className="space-y-4">
    <p>このタブを閉じたり再読み込みしたりせず、別のタブでログインしてください。ログインが済んだらここに戻ってください。</p>
    <div className={buttons}>
      <a href="/login?next=tournament" target="_blank" rel="noopener noreferrer" className="btn-scissor-light">
        <span className="px-4 py-2">別のタブでログイン</span>
      </a>
      <Key primary onClick={onConfirm}>ログインを確認する</Key>
    </div>
  </div>;
}

// D1 sampled the time after this request started. Include transit,
// session verification and render delay even on the very first paint.
export function latestTime(sample: { now: number; requestedAt: number }) {
  return sample.now + Math.ceil(Math.max(0, performance.now() - sample.requestedAt));
}

export function useNow(sample?: { now: number; requestedAt: number; deadlines: number[] }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!sample) return;
    let timer: number;
    const schedule = () => {
      const now = latestTime(sample);
      let delay = 1000;
      for (const end of sample.deadlines) if (end > now) delay = Math.min(delay, end - now);
      timer = window.setTimeout(tick, delay);
    };
    const tick = () => {
      clearTimeout(timer);
      refresh(n => n + 1);
      schedule();
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sample]);
  return sample ? latestTime(sample) : 0;
}

export function Deadlines({ createdAt, openedAt, ended }: { createdAt: number; openedAt: number | null; ended?: boolean }) {
  const { lastOpenAt, endsAt, expiresAt } = tournamentDeadlines(createdAt, openedAt);
  return <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm text-ink-muted sm:grid-cols-2">
    {lastOpenAt !== null && !ended && <DateRow label="新規開室" time={lastOpenAt}/>}
    {endsAt !== null && !ended && <DateRow label="開催終了" time={endsAt}/>}
    <DateRow label={openedAt === null ? "下書き期限" : "閲覧終了"} time={expiresAt}/>
    <DateRow label="消去期限" time={expiresAt + ERASE_WITHIN}/>
  </dl>;
}

function DateRow({label, time}: {label: string; time: number}) {
  return <div className="flex flex-wrap gap-x-3"><dt className="min-w-20 font-bold">{label}</dt><dd className="tabular-nums">{formatJst(time)}</dd></div>;
}
