import { useLayoutEffect, useRef, useState } from "react";
import { providerDisplayName, type RoomMemberInfo, type TrainingPass, type TrainingReceipt } from "../../shared/types";
import type { TrainingRank } from "../../shared/training-rank";
import { api, ApiError } from "../lib/api";
import type { KanaSlot } from "./kana/history";
import { Link } from "../lib/router";
import { lessons, type Run } from "./lessons";
import { stageLabel } from "./plan";
import type { Progress, ProgressHistory } from "./progress";
import { coversPass, examIds, forgetRetry, keepRetry, missingPrerequisite, readRetry, unsavedPasses, type UnsavedPass } from "./room-pass-retry";

export interface TrainingRoom {
  slug: string;
  name: string;
  member: RoomMemberInfo & { sessionOnly?: boolean };
  anonymousToken: string;
  kanaSlot?: KanaSlot;
  admissionSignal?: AbortSignal;
  checkRetryMember?: () => boolean | undefined;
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

export function RoomNotice({ room, target, change, danTarget, changeDan, storageRestored, gradePending, danPending }: NoticeProps & {
  gradePending?: boolean; danPending?: boolean;
  storageRestored?: boolean; danTarget?: string; changeDan: (target?: string) => void;
}) {
  const { member, name } = room;
  const notification = member.training.notification;
  return <section className="mb-4 border-t border-rule pt-3 text-sm">
    <p id="drill-room-info"><Link to={room.returnTo} className="font-bold text-pine hover:underline">← {name}</Link>
      <strong>　{member.nickname} さん</strong>　{member.training.unavailable && !storageRestored
        ? "ルームへの保存を一時休止しています。練習は続けられます。今回の合格は同じタブから保存し直せます。以前の合格は、再開後に同じタブでルームに入り直すと確認できます。"
        : "合格した級・段位とガイドの有無をこのルームに記録します。段位の力だめしはガイドなしで受けます。"}
      <span className="sr-only">各級の初合格の通知は{!gradePending && notification && target === notification.target ? "オン" : "オフ"}です。
        各段の初合格の通知は{!danPending && notification && danTarget === notification.target ? "オン" : "オフ"}です。
        Shift と Tab で{notification ? "通知の選択や" : ""}ルームへのリンクに戻れます。</span></p>
    {notification ? <div className="mt-2">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <TrainingOptIn room={room} target={target} change={change} />
        <TrainingOptIn room={room} target={danTarget} change={changeDan} dan />
      </div>
      <p className="ml-6 mt-1 text-xs text-ink-muted">
        ルーム名、ニックネーム、合格した級・段位と練習へのリンクを送ります。通知の設定はブラウザごとに保存します。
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
type RecordState = PassUpdate & {
  notice?: keyof typeof firstNotice;
  // A guided attempt may finish while an older solo pass still needs checking.
  guidedAttempt?: PassUpdate;
};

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

// Returning from the pack list can remount this view while a request is in flight.
const sending = new Map<string, ReturnType<typeof api.saveTrainingPass>>();

export function useRoomPasses(room: TrainingRoom | undefined, progress: Progress,
  start: ((examId: string, guide?: boolean) => void) | undefined, history: ProgressHistory,
  ready: boolean, verify: (restored: boolean) => Progress | null | undefined) {
  const targetFor = (id: string) => lessons[id].exam?.dan ? progress.danNotifyTarget : progress.notifyTarget;
  const known = useRef(new Map(room?.member.training.passes.map(p => [p.examId, p.guided])));
  const [records, setRecords] = useState<Record<string, RecordState>>(() => room && ready && !room.member.training.unavailable ? unsavedPasses(room.member, progress, history) : {});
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
  useLayoutEffect(() => {
    if (!room || !ready || room.member.training.unavailable || initialized.current) return;
    initialized.current = true;
    // Never clean up retries using a progress list we couldn't read.
    const restored = waiting.current ? unsavedPasses(room.member, progress, history) : records;
    if (waiting.current) setRecords(restored);
    for (const id of examIds) {
      const record = restored[id];
      if (record?.status !== "error" || (!record.retry && !record.unreadable)) forgetRetry(room.member.id, id);
    }
  }, [ready]);

  // A reply to the previous view can reach the parent after this view opened.
  useLayoutEffect(() => {
    if (!room) return;
    for (const { examId, guided } of room.member.training.passes) {
      if (coversPass(known.current.get(examId), guided)) continue;
      known.current.set(examId, guided);
      const record = records[examId];
      if (record?.status !== "error" || !coversPass(guided, record.retry?.guided ?? !progress.exams[examId]?.includes("solo"))) continue;
      setRecords(all => ({ ...all, [examId]: { status: "known" } }));
    }
  }, [room?.member.training.passes]);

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

  async function submit(pass: TrainingPass, stored?: string, allowNotice = true) {
    if (!room) return;
    const { examId } = pass;
    if (coversPass(pending.current.get(examId)?.guided, pass.guided)) return;
    const update = (record: PassUpdate, superseded = false) => setRecords(prev => {
      const previous = prev[examId];
      // A late reply for a guided attempt cannot displace a recovered solo score.
      const weaker = pass.guided && previous?.status === "error" &&
        (previous.retry?.guided === false || previous.solo || previous.guidedAttempt !== undefined);
      const merged = mergePassUpdate(previous, record, superseded || weaker);
      if (!superseded && weaker && merged) merged.guidedAttempt = record;
      return merged ? { ...prev, [examId]: merged } : prev;
    });
    if (coversPass(known.current.get(examId), pass.guided)) {
      update({ status: "known" });
      return;
    }
    const queued = stored ?? keepRetry(room.member.id, pass, history);
    if (blockingPrerequisite(examId)) {
      update({ status: "error", retry: pass, stored });
      return;
    }
    const requests = pending.current;
    requests.set(examId, pass);
    update({ status: "saving" });
    const key = JSON.stringify([room.slug, room.member.id, examId, pass.guided, pass.correctKeys, pass.missKeys]);
    let request = sending.get(key);
    try {
      if (!request) {
        request = api.saveTrainingPass(room.slug, {
          ...pass, anonymousToken: room.anonymousToken,
          // A retry must never add a notification that was not originally requested.
          notifyTarget: allowNotice && willNotify(pass) ? pass.notifyTarget : undefined,
        });
        sending.set(key, request);
      }
      const { status } = await request;
      // After a new admission even the same ID can have a new retry.
      if (requests !== pending.current || room.admissionSignal?.aborted) return;
      const superseded = requests.get(examId) !== pass;
      if (!coversPass(known.current.get(examId), pass.guided)) {
        known.current.set(examId, pass.guided);
        room.onPassSaved?.(lessons[examId].stage, { examId, guided: pass.guided });
      }
      if (!superseded && mounted.current && queued) forgetRetry(room.member.id, examId, queued);
      update({ status }, superseded);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) room.onRejoin?.();
      if (pending.current.get(examId) !== pass) return;
      update({ status: "error", retry: pass, stored,
        error: err instanceof ApiError ? err.message : "通信を確認してください。" });
    } finally {
      if (sending.get(key) === request) sending.delete(key);
      if (pending.current.get(examId) === pass) pending.current.delete(examId);
    }
  }

  function report(examId: string, run: Run) {
    if (!room) return;
    setRetried(undefined);
    const previous = records[examId];
    // A guided review cannot replace a pending unassisted result.
    if (run.guided && previous?.status === "error" && previous.retry?.guided === false) return;
    void submit({ examId, guided: run.guided, correctKeys: run.correct, missKeys: run.misses, notifyTarget: targetFor(examId) });
  }

  function retryPass(examId: string, previous: UnsavedPass) {
    if (!room || pending.current.has(examId)) return;
    const current = verify(!previous.retry || !!previous.stored);
    if (current === null) return; // The member or the history changed.
    if (previous.retry && !previous.stored) {
      // This attempt belongs to the open page, even without browser storage.
      setRetried(examId);
      void submit(previous.retry);
      return;
    }
    const marks = current?.exams[examId];
    const next: UnsavedPass = !current ? { status: "error", unreadable: true, solo: previous.solo ?? previous.retry?.guided === false }
      : marks?.length ? readRetry(room.member.id, examId, marks, history, known.current.get(examId))
      : { status: "error" };
    if (!next.retry || next.stored !== previous.stored) {
      // Checking never sends, including when the saved score changed.
      if (previous.stored && next.retry) {
        next.error = `再送用の記録が変わったため、送信していません。今の記録は正解${next.retry.correctKeys}回、ミス${next.retry.missKeys}回です。`;
      }
      setRecords(all => ({ ...all, [examId]: { ...next, notice: all[examId]?.notice, guidedAttempt: all[examId]?.guidedAttempt } }));
      return;
    }
    setRetried(examId);
    const target = lessons[examId].exam?.dan ? current?.danNotifyTarget : current?.notifyTarget;
    void submit(next.retry, next.stored, target === next.retry.notifyTarget);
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
        const solo = retry ? !retry.guided : progress.exams[examId]?.includes("solo");
        const attempt = r.guidedAttempt;
        const guided = attempt && <span className="block">
          {rank}（ガイドあり）　{attempt.status === "error" ? <>
            ルームへの保存を確認できませんでした。{" "}
            {required ? `先に${stageLabel(lessons[required].stage)}の合格を保存してください。` : <>
              {attempt.retry && willNotify(attempt.retry) && "保存時に初合格を連携先に知らせます。"}
              <button className="drill-link" onClick={() => retryPass(examId, attempt)}>ガイドありの合格を保存し直す</button>
            </>}
          </> : messages[attempt.status]}
        </span>;
        return <p key={examId} className="my-3 text-shu">
          {guided}{rank}{solo ? "（ガイドなし）" : retry?.guided && "（ガイドあり）"}
          {r.unreadable ? <>の進捗と打数を確認できませんでした。打数を確認するだけでは送信しません。{" "}
            <button className="drill-link" onClick={() => retryPass(examId, r)}>打数を確認する</button>
          </> : <>の合格をまだルームに保存できていません。{r.error}{!guided && passMessage(r)}
          {required ? `先に${stageLabel(lessons[required].stage)}の合格を保存してください。` : retry ? <>
            {willNotify(retry) && "保存時に初合格を連携先に知らせます。"}{" "}
            <button className="drill-link" onClick={() => retryPass(examId, r)}>もう一度保存する</button>
          </> : <>この合格に使える打数が見つかりません。{" "}
            {start && <button className="drill-link" onClick={() => start(examId, solo && !lessons[examId].exam?.dan ? false : progress.guide)}>
              {rank}の力だめしを{solo && "ガイドなしで"}受け直す
            </button>}
          </>}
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
    unreadable: Object.values(records).some(record => record.status === "error" && record.unreadable),
    isSaved: (id: string) => known.current.has(id) };
}
