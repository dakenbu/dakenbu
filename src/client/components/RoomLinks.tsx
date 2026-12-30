import { Link } from "../lib/router";

export function RoomLinks({ slug, rankingLabel, inBody = false }: {
  slug: string;
  rankingLabel: string;
  inBody?: boolean;
}) {
  const linkClass = inBody ? "action-link" : "btn-scissor-light";
  const labelClass = inBody ? undefined : "px-3 py-1.5";
  return <>
    <Link to={`/r/${slug}`} className={linkClass}><span className={labelClass}>ルームを開く</span></Link>
    <Link to={`/r/${slug}/ranking`} className={linkClass}><span className={labelClass}>{rankingLabel}</span></Link>
  </>;
}
