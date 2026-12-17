import { useRef, useState } from "react";
import { providerDisplayName, type RoomMemberInfo, type TrainingPass, type TrainingReceipt } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { Link } from "../lib/router";
import { lessons, type Run } from "./lessons";

export interface TrainingRoom {
  slug: string;
  name: string;
  member: RoomMemberInfo;
  anonymousToken: string;
  returnTo: string;
}

type NoticeProps = {
  room: TrainingRoom; target?: string; change: (target?: string) => void;
};

export function TrainingOptIn({ room, target, change }: NoticeProps) {
  const notification = room.member.training.notification;
  if (!notification) return null;
  const { provider } = notification;
  const label = provider === "slack" ? "Slack" : provider === "discord" ? "Discord" : providerDisplayName(provider);
  return <label className="inline-flex cursor-pointer items-center gap-2 font-bold text-pine"
    onMouseDown={e => e.preventDefault()}
    onClick={e => {
      // Native label activation moves focus away from the typing field.
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      e.currentTarget.control?.click();
    }}>
    <input type="checkbox" className="size-4 shrink-0 accent-pine"
      checked={target === notification.target}
      onChange={e => change(e.target.checked ? notification.target : undefined)} />
    各級の初合格を {label} に知らせる
  </label>;
}

export function RoomNotice({ room, target, change }: NoticeProps) {
  const { member, name } = room;
  const notification = member.training.notification;
  return <section className="mb-4 border-t border-rule pt-3 text-sm">
    <p><Link to={room.returnTo} className="font-bold text-pine hover:underline">← {name}</Link>
      <strong>　{member.nickname} さん</strong>　各級の初合格とガイドの有無をこのルームに記録します。</p>
    {notification ? <div className="mt-2">
      <TrainingOptIn room={room} target={target} change={change} />
      <p className="ml-6 mt-1 text-xs text-ink-muted">
        ルーム名、ニックネーム、合格した級と練習へのリンクを送ります。選択はこのブラウザに保存します。
      </p>
    </div> : <p className="mt-1 text-xs text-ink-muted">このルームでは昇級の通知はオフです。</p>}
  </section>;
}

const messages = {
  saving: "合格をルームに記録しています…",
  saved: "合格をルームに記録しました。",
  known: "ルームに記録済みの級です。通知はありません。",
  sent: "合格をルームに記録し、連携先に通知しました。",
  skipped: "合格を記録しました。通知設定が変わったため送信していません。再入室して設定をご確認ください。",
  failed: "合格を記録しました。連携先への通知は確認できませんでした。",
};
type RecordState = { status: TrainingReceipt | "saving" } | { status: "error"; error: string; retry: TrainingPass };

export function useRoomPasses(room: TrainingRoom | undefined, target?: string) {
  const known = useRef(new Map(room?.member.training.passes.map(p => [p.examId, p.guided])));
  const [records, setRecords] = useState<Record<string, RecordState>>({});
  const pending = useRef(new Set<string>());

  async function submit(pass: TrainingPass) {
    if (!room || pending.current.has(pass.examId)) return;
    const { examId } = pass;
    const update = (record: RecordState) => setRecords(prev => ({ ...prev, [examId]: record }));
    if (known.current.has(examId)) {
      update({ status: "known" });
      return;
    }
    pending.current.add(examId);
    update({ status: "saving" });
    try {
      const { status } = await api.saveTrainingPass(room.slug, {
        ...pass, anonymousToken: room.anonymousToken,
        // A retry must never add a notification that was not originally requested.
        notifyTarget: target === pass.notifyTarget ? target : undefined,
      });
      known.current.set(examId, pass.guided);
      update({ status });
    } catch (err) {
      update({ status: "error", retry: pass,
        error: err instanceof ApiError ? err.message : "通信を確認してください。" });
    } finally {
      pending.current.delete(examId);
    }
  }

  function report(examId: string, run: Run) {
    if (!room) return;
    void submit({ examId, guided: run.guided, correctKeys: run.correct, missKeys: run.misses, notifyTarget: target });
  }

  function status(id?: string) {
    if (!room) return null;
    const record = id && records[id];
    return <div className="text-sm text-pine" role="status">
      {record && record.status !== "error" && <p className="mt-3">{messages[record.status]}</p>}
      {Object.entries(records).map(([examId, r]) => r.status === "error" && (
        <p key={examId} className="my-3 text-shu">
          {lessons[examId].stage.grade}級の合格をルームに保存できませんでした。{r.error}{" "}
          <button className="drill-link" onClick={() => void submit(r.retry)}>もう一度保存する</button>
        </p>
      ))}
    </div>;
  }
  function savedPasses() {
    return [...known.current].map(([examId, guided]) => ({ examId, guided }));
  }
  return { report, status, savedPasses };
}
