import { PageLinkIcon } from "../components/PageLinkIcon";

export const roomGuidePath = "/guide/room";
export const roomGuideTitle = "ルーム設定ガイド";
export const roomIntroTitle = "研究室・チームで打鍵部を始める";

const link = "font-bold text-pine underline underline-offset-4";

export function RoomGuideLink() {
  return (
    <a href={roomGuidePath} target="_blank" rel="noopener" className={`inline-flex items-center gap-1 text-sm ${link}`}>
      {roomGuideTitle} <PageLinkIcon newTab />
    </a>
  );
}
