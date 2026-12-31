import { useContext, type ReactNode } from "react";
import { PracticeChoice } from "../components/PracticeMethod";
import { UsageNotice } from "../components/UsageNotice";
import { Link } from "../lib/router";
import { useButtonActivation } from "../training/button-activation";
import type { Passage } from "./manuscript";
import { longTextPath, previewOnly, type PracticeRoute } from "./routes";

export const row = "block border-b border-rule bg-paper-white p-5 hover:bg-pine-tint focus-visible:outline-pine";

export function PracticeLayout({ route, passage, children }: {
  route: PracticeRoute;
  passage?: Passage;
  children: ReactNode;
}) {
  const choice = useContext(PracticeChoice);
  // A held key can cross between method, pack, time, retry and start.
  const activation = useButtonActivation();
  const endurance = route.page === "endurance";
  const overtime = route.page === "overtime";
  const karuta = route.page === "karuta";
  const limit = karuta ? "1枚60秒" : route.page === "ogura" ? "一人練習は時間制限なし"
    : route.page === "list" || passage ? "時間制限なし" : "";
  const practiceClass = overtime ? " overtime-page" : endurance ? " endurance-page" : "";
  return (
    <div {...activation} className={`mx-auto px-5 py-8 sm:py-12 ${passage ? "max-w-[908px] passage-page" : "max-w-3xl"}${practiceClass}`}>
      {!karuta && <nav aria-label="現在の位置" className="mb-4 flex gap-2 text-sm font-bold text-pine">
        <Link to="/">打鍵部</Link>
        {route.page !== "menu" && <> / <Link to="/practice">自主練</Link></>}
        {route.page === "passage" && <> / <Link to={longTextPath}>長文打ち</Link></>}
      </nav>}
      <h1 className="text-2xl font-bold">{passage?.title ?? route.title}</h1>
      <p className="mb-6 mt-2 text-sm text-ink-muted">
        {passage && <span className="mr-4 inline-block">{passage.subject} · {passage.level}</span>}
        <span className="inline-block">ログイン不要 · {limit && limit + " · "}番付なし</span>
      </p>
      {children}
      {choice?.method !== "kana" && (endurance || (!previewOnly && (passage || route.page === "list"))) && <UsageNotice page="practice" />}
    </div>
  );
}
