import { useLayoutEffect, useRef, useState } from "react";
import { providerDisplayName, type RoomMemberInfo, type TrainingPass, type TrainingReceipt } from "../../shared/types";
import type { TrainingRank } from "../../shared/training-rank";
import { api, ApiError } from "../lib/api";
import type { KanaSlot } from "./kana/history";
import { Link } from "../lib/router";
import { lessons, type Run } from "./lessons";
import { stageLabel } from "./plan";
import { retryHistory, type Progress, type ProgressHistory } from "./progress";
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
type Failure = UnsavedPass & { lookup?: "missing" | "unavailable" };
type PassUpdate = { status: TrainingReceipt | "saving"; guided?: boolean; checking?: boolean } | Failure;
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

function receiptText(record: Exclude<PassUpdate, Failure>) {
  return record.checking ? "ルームの合格記録を確認しています…" : messages[record.status];
}

function problem(record: Failure, guided = false) {
  if (record.lookup === "missing") return "ルームにこの合格記録が見つかりませんでした。";
  if (record.lookup === "unavailable") return "ルームの合格記録を確認できませんでした。";
  return (guided ? "ルームへの保存を確認できませんでした。" : "ルームへの記録は確認できていません。") + (record.error ?? "");
}

export function passMessage(record: RecordState) {
  const message = record.status === "error" ? "" : receiptText(record);
  return record.notice && record.status !== record.notice ? message + firstNotice[record.notice] : message;
}

// Pack selection and training share an admission. A reply belongs to that
// admission and progress history, even when no training view is mounted.
type Records = Record<string, RecordState>;
type PassQueue = {
  attempts: Set<string>;
  writing: Map<string, Promise<boolean>>;
  pending: Map<string, TrainingPass>;
  known: Map<string, boolean>;
  records: Records;
  history?: ReturnType<typeof retryHistory>;
  creating?: ProgressHistory;
  show?: (records: Records) => void;
};
const queues = new WeakMap<AbortSignal, PassQueue>();
// A pending local write may outlive the admission. Only the write itself
// is shared on re-entry. The new view must verify the resulting mark.
const writingMarks = new Map<string, { owner: PassQueue; write: Promise<boolean> }>();
const markKey = (room: TrainingRoom, id: string) => JSON.stringify([room.slug, room.member.id, id]);
const sending = new Map<string, {
  owner: PassQueue;
  requests: PassQueue["pending"];
  request: ReturnType<typeof api.saveTrainingPass>;
}>();

// Resubmitting the same in-memory attempt does not start a new local write.
// Leave its score with the writer that will bind it to the first saved history.
const stagedScores = new WeakMap<TrainingPass, { raw: string; writer?: ProgressHistory }>();
function stageScore(memberId: string, pass: TrainingPass, history: ProgressHistory) {
  const previous = stagedScores.get(pass);
  if (previous) return previous;
  const raw = keepRetry(memberId, pass, history);
  if (!raw) return;
  const staged = { raw, writer: history.companion === false ? history : undefined };
  stagedScores.set(pass, staged);
  return staged;
}

// A provisional ID is retired on unmount. Until the first local commit,
// only the original writer can identify the history it is about to create.
function sameHistory(queue: PassQueue, memberId: string, history: ProgressHistory) {
  const current = retryHistory(memberId, history);
  if (!queue.history || !current || history.conflict || queue.history.generation !== current.generation) return false;
  if (queue.history.historyId === current.historyId) return true;
  const first = queue.creating;
  return !!first && !first.conflict && first.generation === history.generation &&
    first.companion === history.companion && first.historyId === history.historyId;
}

export function useRoomPasses(room: TrainingRoom | undefined, progress: Progress,
  start: ((examId: string, guide?: boolean) => void) | undefined, history: ProgressHistory,
  ready: boolean, verify: (restored: boolean) => Progress | null | undefined, refreshMarks: () => void) {
  const targetFor = (id: string, source: Progress | undefined) =>
    lessons[id].exam?.dan ? source?.danNotifyTarget : source?.notifyTarget;
  const [records, show] = useState<Records>(() => room && ready && !room.member.training.unavailable
    ? unsavedPasses(room.member, progress, history) : {});
  const queue = useRef<PassQueue>({
    attempts: new Set(), writing: new Map(), pending: new Map(), records,
    known: new Map(room?.member.training.passes.map(p => [p.examId, p.guided])),
  });
  function setRecords(change: (previous: Records) => Records) {
    const active = queue.current;
    active.records = change(active.records);
    active.show?.(active.records);
  }

  const initialized = useRef(false);
  const waiting = useRef(!ready);
  useLayoutEffect(() => {
    if (room && ready && !initialized.current) {
      initialized.current = true;
      const previous = room.admissionSignal && !room.admissionSignal.aborted ? queues.get(room.admissionSignal) : undefined;
      const same = previous && sameHistory(previous, room.member.id, history);
      if (same) queue.current = previous;
      const restored: Records = !room.member.training.unavailable && waiting.current
        ? unsavedPasses(room.member, progress, history) : records;
      const next: Records = {};
      for (const id of examIds) {
        // A request can finish before progress is written. Only reconstruct
        // attempts from storage when this admission has no result of its own.
        if (same && previous.attempts.has(id)) {
          next[id] = previous.records[id];
          continue;
        }
        const pending = writingMarks.get(markKey(room, id));
        if (pending && sameHistory(pending.owner, room.member.id, history)) {
          queue.current.writing.set(id, pending.write);
          continue;
        }
        if (room.member.training.unavailable) continue;
        const retry = restored[id];
        if (retry) next[id] = retry;
        if (retry?.status !== "error" || (!retry.retry && !retry.unreadable)) forgetRetry(room.member.id, id);
      }
      queue.current.records = next;
    }
    const active = queue.current;
    active.show = show;
    show(active.records);
    // Same-tab writes don't fire a storage event. The original view's
    // watchSave can't refresh a list reopened while the mark was pending.
    for (const [id, write] of active.writing) {
      void write.then(() => {
        if (active.show !== show || !room) return;
        if (active.attempts.has(id)) return refreshMarks();
        if (active.writing.get(id) !== write) return;
        active.writing.delete(id);
        refreshMarks();
        // Re-entry during the write: do not use the old admission's
        // in-memory score. Only offer a retry after reading the saved mark.
        if (room.member.training.unavailable) return;
        const marks = verify(false)?.exams[id];
        const known = active.known.get(id);
        if (!marks?.length || coversPass(known, !marks.includes("solo"))) return;
        const retry = readRetry(room.member.id, id, marks, history, known);
        setRecords(all => ({ ...all, [id]: retry }));
      });
    }
    return () => { active.show = undefined; };
  }, [ready]);

  // The parent can also learn of a recorded pass on re-entry.
  useLayoutEffect(() => {
    if (!room || !ready) return;
    const active = queue.current;
    for (const { examId, guided } of room.member.training.passes) {
      if (!coversPass(active.known.get(examId), guided)) active.known.set(examId, guided);
      // The preceding layout effect may have restored a different queue
      // from the one rendered before the name change was confirmed.
      const record = active.records[examId];
      if (!record) continue;
      const confirmed = active.known.get(examId);
      const retryGuided = record.status === "error" && (record.retry?.guided ?? !progress.exams[examId]?.includes("solo"));
      if (record.status === "error" && coversPass(confirmed, retryGuided)) {
        setRecords(all => ({ ...all, [examId]: { status: "known", guided: confirmed, notice: record.notice } }));
      } else if (record.guidedAttempt?.status === "error") {
        setRecords(all => ({ ...all, [examId]: { ...record, guidedAttempt: { status: "known", guided: true } } }));
      }
    }
  }, [ready, room?.member.training.passes]);

  function willNotify(pass: TrainingPass) {
    const target = targetFor(pass.examId, progress);
    return !queue.current.known.has(pass.examId) && !!target && target === pass.notifyTarget;
  }

  function blockingPrerequisite(examId: string) {
    // A local mark alone cannot satisfy the room's prerequisite.
    return missingPrerequisite(examId, queue.current.known);
  }

  function confirmedProgress(source: Progress): Progress {
    if (!room) return source;
    const exams = { ...source.exams };
    for (const id of examIds) {
      const guided = queue.current.known.get(id);
      exams[id] = guided === undefined ? null : [guided ? "guided" : "solo"];
    }
    return { ...source, exams };
  }

  function update(pass: TrainingPass, record: PassUpdate, superseded = false) {
    const { examId } = pass;
    setRecords(prev => {
      const previous = prev[examId];
      // A late reply for a guided attempt cannot displace a recovered solo score.
      const weaker = pass.guided && previous?.status === "error" &&
        (previous.retry?.guided === false || previous.solo || previous.guidedAttempt !== undefined);
      const next = record.status === "error" ? record : { ...record, guided: pass.guided };
      const merged = mergePassUpdate(previous, next, superseded || weaker);
      if (!merged) return prev;
      if (merged.status === "error" || merged.status === "saving") {
        // Keep both replies until the stronger pass is confirmed.
        if (superseded || weaker) merged.guidedAttempt = next;
        else if (!pass.guided && previous) {
          // The guided response may have arrived during the solo exam.
          const guided = previous.status === "error" ? previous.retry?.guided : previous.guided;
          merged.guidedAttempt = previous.guidedAttempt ?? (guided ? previous : undefined);
        }
      }
      return { ...prev, [examId]: merged };
    });
  }

  async function submit(pass: TrainingPass, stored?: string, allowNotice = true, checkOnly = false) {
    if (!room) return;
    const { examId } = pass;
    const earlier = queue.current.pending.get(examId);
    if (coversPass(earlier?.guided, pass.guided)) return;
    if (coversPass(queue.current.known.get(examId), pass.guided)) {
      update(pass, { status: "known" });
      return;
    }
    const queued = stored ? { raw: stored, writer: undefined } : stageScore(room.member.id, pass, history);
    const active = queue.current;
    active.attempts.add(examId);
    active.history = retryHistory(room.member.id, history);
    // A manual retry has no local progress write of its own. Keep the
    // original writer until its provisional history has been committed.
    if (history.companion === false) active.creating ??= history;
    else active.creating = undefined;
    if (room.admissionSignal) queues.set(room.admissionSignal, active);
    if (blockingPrerequisite(examId)) {
      update(pass, { status: "error", retry: pass, stored });
      return;
    }
    const requests = active.pending;
    requests.set(examId, pass);
    update(pass, { status: "saving", checking: checkOnly });
    // The first write can bind a provisional score to a new history ID
    // after leaving the room. Compare the writer's current identity on
    // re-entry. A clear replaces its pending map, even for identical scores.
    const key = JSON.stringify([room.slug, room.member.id, examId, pass.guided, pass.correctKeys, pass.missKeys]);
    const previous = sending.get(key);
    let request = previous && previous.owner.pending === previous.requests &&
      sameHistory(previous.owner, room.member.id, history) ? previous.request : undefined;
    let lookup: Failure["lookup"];
    try {
      if (!request && !checkOnly) {
        request = api.saveTrainingPass(room.slug, {
          ...pass, anonymousToken: room.anonymousToken,
          // A retry must never add a notification that was not originally requested.
          notifyTarget: allowNotice && willNotify(pass) ? pass.notifyTarget : undefined,
        });
        sending.set(key, { owner: active, requests, request });
      }
      const expired = () => requests !== queue.current.pending || room.admissionSignal?.aborted;
      let status: TrainingReceipt | undefined;
      let guided = pass.guided;
      if (request && !checkOnly) {
        try {
          ({ status } = await request);
        } catch (error) {
          if (expired()) return;
          // An explicit refusal already tells us what happened. An interrupted
          // write needs a read, never another automatic write or admission.
          if (error instanceof ApiError && (error.status < 500 || error.status === 503)) throw error;
          if (coversPass(active.known.get(examId), pass.guided)) status = "known";
          else update(pass, { status: "saving", checking: true }, requests.get(examId) !== pass);
        }
      }
      if (!status) {
        lookup = "unavailable";
        const found = await api.checkTrainingPass(room.slug, {
          memberId: room.member.id, anonymousToken: room.anonymousToken, examId,
        }, room.admissionSignal);
        if (expired()) return;
        lookup = "missing";
        if (found === null) throw new Error("missing");
        guided = found;
        status = "known";
      }
      if (expired()) return;
      const superseded = requests.get(examId) !== pass;
      if (!coversPass(active.known.get(examId), guided)) {
        active.known.set(examId, guided);
        room.onPassSaved?.(lessons[examId].stage, { examId, guided });
      }
      // A guided pass unlocks the next grade, but cannot settle a solo upgrade.
      if (!coversPass(active.known.get(examId), pass.guided)) throw new Error("missing");
      if (!superseded && queued && (active.show || (room.admissionSignal && queues.get(room.admissionSignal) === active))) {
        // bindPendingRetries may already have replaced the provisional ID.
        // Compare the entire score so a later pass cannot be removed.
        const { raw, writer } = queued;
        const expected = writer?.companion && !writer.conflict
          ? JSON.stringify({ ...JSON.parse(raw), historyId: writer.historyId }) : raw;
        forgetRetry(room.member.id, examId, expected);
      }
      update(pass, { status }, superseded);
    } catch (err) {
      if (requests !== queue.current.pending || room.admissionSignal?.aborted) return;
      const superseded = requests.get(examId) !== pass;
      const confirmed = coversPass(queue.current.known.get(examId), pass.guided);
      // A join can confirm either attempt before its own reply is lost.
      // Settle that attempt without replacing a stronger one still pending.
      if (err instanceof ApiError && err.status === 401 && !(superseded && confirmed)) room.onRejoin?.();
      if (confirmed) {
        update(pass, { status: "known" }, superseded);
        return;
      }
      update(pass, { status: "error", retry: pass, stored, lookup,
        error: err instanceof ApiError ? err.message : undefined }, superseded);
    } finally {
      if (sending.get(key)?.request === request) sending.delete(key);
      if (queue.current.pending.get(examId) === pass) queue.current.pending.delete(examId);
    }
  }

  function trackMark(id: string, write: Promise<boolean>) {
    if (!room) return;
    const active = queue.current;
    const key = markKey(room, id);
    writingMarks.set(key, { owner: active, write });
    active.writing.set(id, write);
    // On reload we cannot trust the tab's score without a matching local mark.
    const warn = (event: BeforeUnloadEvent) => {
      const signal = room.admissionSignal;
      if (active.writing.get(id) !== write || (signal?.aborted && signal.reason !== "left-room")) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    void write.then(() => {
      window.removeEventListener("beforeunload", warn);
      if (writingMarks.get(key)?.write === write) writingMarks.delete(key);
      if (active.writing.get(id) === write) active.writing.delete(id);
    });
  }
  function markStatus(id: string) {
    const active = queue.current;
    if (active.writing.has(id)) {
      // On re-entry, the old score cannot be compared until the first
      // writer has bound it to a mark. Wait only on this exam.
      const wait = !active.attempts.has(id);
      return { wait, text: "合格（このブラウザに保存中）" + (wait ? "。保存が終わると受け直せます。" : "") };
    }
    if (active.attempts.has(id) && !progress.exams[id]?.length)
      return { wait: false, text: "今回の力だめしは合格です。このブラウザへの保存は確認できていません。" };
  }

  function report(examId: string, run: Run) {
    if (!room) return;
    const previous = records[examId];
    // A guided review cannot replace a pending unassisted result.
    if (run.guided && previous?.status === "error" && previous.retry?.guided === false) {
      // This review still writes a mark. Keep the restored solo score in
      // the same admission while the learner visits the pack list.
      queue.current.attempts.add(examId);
      return;
    }
    const selected = targetFor(examId, progress);
    const current = selected ? verify(false) : undefined;
    if (current === null) return;
    // A change in another tab may not have reached the checkbox yet.
    const notifyTarget = selected === targetFor(examId, current) ? selected : undefined;
    void submit({ examId, guided: run.guided, correctKeys: run.correct, missKeys: run.misses, notifyTarget });
  }

  function retryPass(examId: string, previous: Failure) {
    if (!room || queue.current.pending.has(examId)) return;
    const current = verify(!previous.retry || !!previous.stored);
    if (current === null) return; // The member or the history changed.
    const target = targetFor(examId, current);
    if (previous.retry && !previous.stored) {
      // This attempt belongs to the open page, even without browser storage.
      void submit(previous.retry, undefined, target === previous.retry.notifyTarget, previous.lookup === "unavailable");
      return;
    }
    const marks = current?.exams[examId];
    const next: UnsavedPass = !current ? { status: "error", unreadable: true, solo: previous.solo ?? previous.retry?.guided === false }
      : marks?.length ? readRetry(room.member.id, examId, marks, history, queue.current.known.get(examId))
      : { status: "error" };
    if (!next.retry || next.stored !== previous.stored) {
      // Checking never sends, including when the saved score changed.
      if (previous.stored && next.retry) {
        next.error = `再送用の記録が変わったため、送信していません。今の記録は正解${next.retry.correctKeys}回、ミス${next.retry.missKeys}回です。`;
      }
      // Keep two attempts only when the restored score could be a separate solo pass.
      setRecords(all => ({ ...all, [examId]: {
        ...next, notice: all[examId]?.notice,
        guidedAttempt: next.retry?.guided ? undefined : all[examId]?.guidedAttempt,
      } }));
      return;
    }
    void submit(next.retry, next.stored, target === next.retry.notifyTarget, previous.lookup === "unavailable");
  }

  function status(id?: string) {
    if (!room) return null;
    // Replies can arrive out of order, including after the next exam.
    return <div className="text-sm text-pine" role="status">
      {examIds.map(examId => {
        const result = records[examId];
        if (!result) return null;
        // A guided receipt covers only that attempt. The solo mark remains
        // actionable even when no score could be recovered from this tab.
        const needsSolo = result.status !== "error" && result.status !== "saving" && result.guided &&
          !room.member.training.unavailable && progress.exams[examId]?.includes("solo") &&
          !coversPass(queue.current.known.get(examId), false);
        const r: RecordState = needsSolo ? { status: "error", solo: true, guidedAttempt: result } : result;
        const required = r.status === "error" && blockingPrerequisite(examId);
        const rank = stageLabel(lessons[examId].stage);
        const attempt = r.guidedAttempt;
        const guided = attempt && <span className="block">
          {rank}（ガイドあり）　{attempt.status === "error" ? <>
            {problem(attempt, true)}{" "}
            {r.status === "error" && (required ? `先に${stageLabel(lessons[required].stage)}の合格を保存してください。` : <>
              {attempt.lookup !== "unavailable" && attempt.retry && willNotify(attempt.retry) && "初合格を記録するときに連携先への通知を依頼します。"}
              <button className="drill-link" onClick={() => retryPass(examId, attempt)}>
                {attempt.lookup === "unavailable" ? "ガイドありの合格記録を確認する" : "ガイドありの合格を保存し直す"}
              </button>
            </>)}
          </> : receiptText(attempt)}
          {result.notice && result.notice !== attempt.status && result.notice !== r.status && firstNotice[result.notice]}
        </span>;
        if (r.status !== "error") return <p key={examId} className="my-3">
          {guided}{guided ? rank + "（ガイドなし）　" : examId !== id && rank + "　"}
          {guided ? receiptText(r) : passMessage(r)}
        </p>;
        const { retry } = r;
        const solo = retry ? !retry.guided : progress.exams[examId]?.includes("solo");
        return <p key={examId} className="my-3 text-shu">
          {guided}{rank}{solo ? "（ガイドなし）" : retry?.guided && "（ガイドあり）"}
          {r.unreadable ? <>の進捗と打数を確認できませんでした。打数を確認するだけでは送信しません。{" "}
            <button className="drill-link" onClick={() => retryPass(examId, r)}>打数を確認する</button>
          </> : <>に合格しました。{problem(r)}{!guided && passMessage(r)}
          {required ? `先に${stageLabel(lessons[required].stage)}の合格を保存してください。` : retry ? <>
            {r.lookup !== "unavailable" && willNotify(retry) && "初合格を記録するときに連携先への通知を依頼します。"}{" "}
            <button className="drill-link" onClick={() => retryPass(examId, r)}>
              {r.lookup === "unavailable" ? "合格記録を確認する" : "もう一度保存する"}
            </button>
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
    return [...queue.current.known].map(([examId, guided]) => ({ examId, guided }));
  }
  function clearRetries(confirmed: boolean) {
    if (!room) return;
    // Ignore responses belonging to the cleared history, including late notifications.
    queue.current.pending = new Map();
    queue.current.attempts.clear();
    queue.current.writing.clear();
    queue.current.creating = undefined;
    queue.current.history = undefined;
    // Hide the old buttons immediately. Only delete data when we can
    // distinguish an actual clear from conflicting records.
    if (confirmed) {
      for (const id of examIds) forgetRetry(room.member.id, id);
    } else {
      initialized.current = false;
      waiting.current = true;
    }
    if (room.admissionSignal) queues.delete(room.admissionSignal);
    setRecords(() => ({}));
  }
  return { report, status, trackMark, markStatus, savedPasses, confirmedProgress, clearRetries, storageRestored: queue.current.known.size > 0,
    unreadable: Object.values(records).some(record => record.status === "error" && record.unreadable),
    isSaved: (id: string) => queue.current.known.has(id) };
}
