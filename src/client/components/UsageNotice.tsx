import { hasUsage } from "../lib/usage";

export function UsageNotice({ page }: { page: "practice" | "live" | "room" | "invitation" }) {
  if (!hasUsage()) return null;
  return <p className="mt-3 text-xs leading-5 text-ink-muted">
    {page === "practice"
      ? "画面の表示・開始・完走と、最初に始めた公開課題（耐久は時間も）を匿名で数えます。成績や打鍵内容は集計しません。"
      : "運営用に募集・参加・提出・接続などの件数を数えます。名前や招待URL、成績は集計しません。"}
    {page === "live" && "このページの閲覧・作成と登録案内のクリックも匿名で数えます。"}
    {page === "invitation" && "登録案内のクリックも匿名で数えます。"}
    {page !== "room" && "DNT・GPCでブラウザからの集計用送信を停止できます。"}
    {" "}<a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-pine underline">集計と保存期間</a>
  </p>;
}
