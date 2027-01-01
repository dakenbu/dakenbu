import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerDisplayName, type RoomMemberInfo, type TrainingPass, type TrainingReceipt } from "../../shared/types";
import type { TrainingRank } from "../../shared/training-rank";
import { api, ApiError } from "../lib/api";
import type { KanaSlot } from "./kana/history";
import { Link } from "../lib/router";
import { lessons, type Run } from "./lessons";
import { stageLabel } from "./plan";
import type { Progress, ProgressHistory } from "./progress";
import { coversPass, examIds, forgetRetry, keepRetry, missingPrerequisite, unsavedPasses, type UnsavedPass } from "./room-pass-retry";

export interface TrainingRoom {
  slug: string;
  name: string;
  member: RoomMemberInfo & { sessionOnly?: boolean };
  anonymousToken: string;
  kanaSlot?: KanaSlot;
  admissionSignal?: AbortSignal;
  returnTo: string;
  onRejoin?: () => void;
  onPassSaved?: (rank: TrainingRank, pass: Pick<TrainingPass, "examId" | "guided">) => void;
}

type NoticeProps = {
  room: TrainingRoom; target?: string; change: (target?: string) => void;
};

export function TrainingOptIn({ room, target, change, dan }: NoticeProps & { dan?: boolean }) {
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
    {dan ? "各段" : "各級"}の初合格を {label} に知らせる
  </label>;
}

export function RoomNotice({ room, target, change, danTarget, changeDan, storageRestored }: NoticeProps & {
  storageRestored?: boolean; danTarget?: string; changeDan: (target?: string) => void;
}) {
  const { member, name } = room;
  const notification = member.training.notification;
  return <section className="mb-4 border-t border-rule pt-3 text-sm">
    <p id="drill-room-info"><Link to={room.returnTo} className="font-bold text-pine hover:underline">← {name}</Link>
      <strong>　{member.nickname} さん</strong>　{member.training.unavailable && !storageRestored
        ? "ルームへの保存を一時休止しています。練習は続けられます。合格後は同じタブから保存し直せます。"
        : "合格した級・段位とガイドの有無をこのルームに記録します。段位の力だめしはガイドなしで受けます。"}
      <span className="sr-only">各級の初合格の通知は{notification && target === notification.target ? "オン" : "オフ"}です。
        各段の初合格の通知は{notification && danTarget === notification.target ? "オン" : "オフ"}です。
        Shift と Tab で{notification ? "通知の選択や" : ""}ルームへのリンクに戻れます。</span></p>
    {notification ? <div className="mt-2">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <TrainingOptIn room={room} target={target} change={change} />
        <TrainingOptIn room={room} target={danTarget} change={changeDan} dan />
      </div>
      <p className="ml-6 mt-1 text-xs text-ink-muted">
        ルーム名、ニックネーム、合格した級・段位と練習へのリンクを送ります。選択はこのブラウザに保存します。
      </p>
    </div> : <p className="mt-1 text-xs text-ink-muted">{member.training.unavailable
      ? "初合格は通知しません。保存の再開後にルームに入り直すと、通知設定を確認できます。"
      : "このルームでは昇級・昇段の通知はオフです。"}</p>}
  </section>;
}

const messages = {
  saving: "合格をルームに記録しています…",
  saved: "合格をルームに記録しました。",
  upgraded: "ルームの合格記録をガイドなしに更新しました。",
  known: "この合格はルームに記録済みです。",
  sent: "合格をルームに記録し、連携先に通知しました。",
  skipped: "合格を記録しました。通知設定が変わったため送信していません。再入室して設定をご確認ください。",
  failed: "合格を記録しました。連携先への通知は確認できませんでした。",
};
const firstNotice = {
  sent: "初合格は連携先に通知済みです。",
  skipped: "通知設定が変わったため、初合格は通知していません。再入室して設定をご確認ください。",
  failed: "初合格の通知が届いたか確認できませんでした。",
};
type PassUpdate = { status: TrainingReceipt | "saving" } | UnsavedPass;
type RecordState = PassUpdate & { notice?: keyof typeof firstNotice };

// The first pass owns the notification, while the best pass owns the record.
// Their responses may arrive in either order.
export function mergePassUpdate(previous: RecordState | undefined, next: PassUpdate, superseded = false): RecordState | undefined {
  const record = superseded ? previous : next;
  if (!record) return;
  const { status } = next;
  const notice = status === "sent" || status === "skipped" || status === "failed" ? status : previous?.notice;
  return { ...record, notice };
}

export function passMessage(record: RecordState) {
  const message = record.status === "error" ? "" : messages[record.status];
  return record.notice && record.status !== record.notice ? message + firstNotice[record.notice] : message;
}

export function useRoomPasses(room: TrainingRoom | undefined, progress: Progress,
  start: ((examId: string, guide?: boolean) => void) | undefined, history: ProgressHistory, ready = true) {
  const targetFor = (id: string) => lessons[id].exam?.dan ? progress.danNotifyTarget : progress.notifyTarget;
  const known = useRef(new Map(room?.member.training.passes.map(p => [p.examId, p.guided])));
  const [records, setRecords] = useState<Record<string, RecordState>>(() => room && ready ? unsavedPasses(room.member, progress, history) : {});
  const [retried, setRetried] = useState<string>();
  const pending = useRef(new Map<string, TrainingPass>());
  // Returning from the pack list creates a new retry queue, even if the
  // admission is unchanged. The old response may still update the rank.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A keepalive request may have reached the server just as the page reloaded.
  const initialized = useRef(false);
  const waiting = useRef(!ready);
  useEffect(() => {
    if (!room || !ready || initialized.current) return;
    initialized.current = true;
    // Never clean up retries using a progress list we couldn't read.
    const restored = waiting.current ? unsavedPasses(room.member, progress, history) : records;
    if (waiting.current) setRecords(restored);
    for (const id of examIds) {
      const record = restored[id];
      if (record?.status !== "error" || !record.retry) forgetRetry(room.member.id, id);
    }
  }, [ready]);

  function willNotify(pass: TrainingPass) {
    const target = targetFor(pass.examId);
    return !known.current.has(pass.examId) && !!target && target === pass.notifyTarget;
  }

  function blockingPrerequisite(examId: string) {
    const previous = missingPrerequisite(examId, known.current);
    if (!previous) return;
    // A pass learned from another tab may already be in D1. Let the server
    // check it, but keep this tab's own unsaved passes in course order.
    if (records[previous] || pending.current.has(previous) || !progress.exams[previous]?.length) return previous;
  }

  async function submit(pass: TrainingPass) {
    if (!room) return;
    const { examId } = pass;
    if (coversPass(pending.current.get(examId)?.guided, pass.guided)) return;
    const update = (record: PassUpdate, superseded = false) => setRecords(prev => {
      const merged = mergePassUpdate(prev[examId], record, superseded);
      return merged ? { ...prev, [examId]: merged } : prev;
    });
    if (coversPass(known.current.get(examId), pass.guided)) {
      update({ status: "known" });
      return;
    }
    keepRetry(room.member.id, pass, history);
    if (blockingPrerequisite(examId)) {
      update({ status: "error", retry: pass });
      return;
    }
    const requests = pending.current;
    requests.set(examId, pass);
    update({ status: "saving" });
    try {
      const { status } = await api.saveTrainingPass(room.slug, {
        ...pass, anonymousToken: room.anonymousToken,
        // A retry must never add a notification that was not originally requested.
        notifyTarget: willNotify(pass) ? pass.notifyTarget : undefined,
      });
      // After a new admission even the same ID can have a new retry.
      if (requests !== pending.current || room.admissionSignal?.aborted) return;
      const superseded = requests.get(examId) !== pass;
      if (!coversPass(known.current.get(examId), pass.guided)) {
        known.current.set(examId, pass.guided);
        room.onPassSaved?.(lessons[examId].stage, { examId, guided: pass.guided });
      }
      if (!superseded && mounted.current) forgetRetry(room.member.id, examId);
      update({ status }, superseded);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) room.onRejoin?.();
      if (pending.current.get(examId) !== pass) return;
      update({ status: "error", retry: pass,
        error: err instanceof ApiError ? err.message : "通信を確認してください。" });
    } finally {
      if (pending.current.get(examId) === pass) pending.current.delete(examId);
    }
  }

  function report(examId: string, run: Run) {
    if (!room) return;
    setRetried(undefined);
    const previous = records[examId];
    // A guided review cannot replace a pending unassisted result.
    if (run.guided && previous?.status === "error" && progress.exams[examId]?.includes("solo")) return;
    void submit({ examId, guided: run.guided, correctKeys: run.correct, missKeys: run.misses, notifyTarget: targetFor(examId) });
  }

  function status(id?: string) {
    if (!room) return null;
    const shown = retried ?? id;
    const record = shown && records[shown];
    return <div className="text-sm text-pine" role="status">
      {record && record.status !== "error" && <p className="my-3">
        {retried && retried !== id && `${stageLabel(lessons[retried].stage)}　`}{passMessage(record)}
      </p>}
      {examIds.map(examId => {
        const r = records[examId];
        if (r?.status !== "error") return null;
        const { retry } = r;
        const required = blockingPrerequisite(examId);
        const rank = stageLabel(lessons[examId].stage);
        const solo = progress.exams[examId]?.includes("solo");
        return <p key={examId} className="my-3 text-shu">
          {rank}{solo && "（ガイドなし）"}の合格をまだルームに保存できていません。{r.error}{passMessage(r)}
          {required ? `先に${stageLabel(lessons[required].stage)}の合格を保存してください。` : retry ? <>
            {willNotify(retry) && "保存時に初合格を連携先に知らせます。"}{" "}
            <button className="drill-link" onClick={() => {
              if (history.check?.()) return;
              setRetried(examId);
              void submit(retry);
            }}>もう一度保存する</button>
          </> : <>再送に必要な打数が残っていません。{" "}
            {start && <button className="drill-link" onClick={() => start(examId, solo && !lessons[examId].exam?.dan ? false : progress.guide)}>
              {rank}の力だめしを{solo && "ガイドなしで"}受け直す
            </button>}
          </>}
        </p>;
      })}
    </div>;
  }
  function savedPasses() {
    return [...known.current].map(([examId, guided]) => ({ examId, guided }));
  }
  function clearRetries(confirmed: boolean) {
    if (!room) return;
    // Ignore responses belonging to the cleared history, including late notifications.
    pending.current = new Map();
    // Hide the old buttons immediately. Only delete data when we can
    // distinguish an actual clear from conflicting records.
    if (confirmed) {
      for (const id of examIds) forgetRetry(room.member.id, id);
    } else {
      initialized.current = false;
      waiting.current = true;
    }
    setRetried(undefined);
    setRecords({});
  }
  return { report, status, savedPasses, clearRetries, storageRestored: known.current.size > 0,
    isSaved: (id: string) => known.current.has(id) };
}
