import { Link } from "../lib/router";

const style = "rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 font-bold text-ink hover:bg-paper-sub";

export function RoomLinks({ slug, rankingLabel }: { slug: string; rankingLabel: string }) {
  return <>
    <Link to={`/r/${slug}`} className={style}>ルームを開く</Link>
    <Link to={`/r/${slug}/ranking`} className={style}>{rankingLabel}</Link>
  </>;
}
