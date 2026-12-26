import { Link } from "../lib/router";

export function RoomLinks({ slug, rankingLabel }: { slug: string; rankingLabel: string }) {
  return <>
    <Link to={`/r/${slug}`} className="btn-scissor-light"><span className="px-3 py-1.5">ルームを開く</span></Link>
    <Link to={`/r/${slug}/ranking`} className="btn-scissor-light"><span className="px-3 py-1.5">{rankingLabel}</span></Link>
  </>;
}
