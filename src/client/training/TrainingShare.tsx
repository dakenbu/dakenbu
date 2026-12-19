import { CopyResult } from "../components/CopyResult";
import { siteOrigin } from "../lib/site";
import { lessons } from "./lessons";
import { stageLabel } from "./plan";

export function TrainingShare({ examId, guided }: { examId: string; guided: boolean }) {
  const activity = lessons[examId];
  if (!activity?.exam || (activity.exam.dan && guided)) return null;
  const { title } = activity.stage;
  // The public link must never inherit a room path, a pack ID or an invite.
  const origin = siteOrigin();
  const text = [
    `打鍵部の基礎練習で${stageLabel(activity.stage)}「${title}」に合格しました！`,
    `${guided ? "ガイドあり" : "ガイドなし"}　#打鍵部`,
    ...(origin ? [`${origin}/training`] : []),
  ].join("\n");
  return <div className="mb-5 border-t border-rule pt-4">
    <p className="mb-3 text-xs text-ink-muted">投稿文にルーム名やニックネームは入りません。</p>
    <div className="flex flex-wrap justify-center gap-3">
      <CopyResult text={text} online />
    </div>
  </div>;
}
