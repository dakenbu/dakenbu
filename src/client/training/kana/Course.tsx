import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import course, { kanaVersion } from "virtual:kana-training";
import type { Exam } from "../../../shared/kana-training";
import { hasOpenDialog, observeDialogs } from "../../lib/kana-input";
import { Link } from "../../lib/router";
import { soundEngine } from "../../lib/sound";
import { useButtonActivation } from "../button-activation";
import { courseVersion } from "../version";
import { KanaHistory, type KanaSlot } from "./history";
import { entryChanged, frontier, optional, selectable, storageKey, updates, type Change, type Entry, type Progress } from "./progress";
import { KanaRun, preparePlan, type Plan } from "./run";
import { List, Rank } from "./List";
import { Practice } from "./Practice";
import { Summary } from "./Summary";
import { type RequestStart, type SaveSettings } from "./Controls";
import "./kana.css";

const useVersion = courseVersion("kanaVersion", kanaVersion);
export type KanaHeader = { inSession: boolean; rank: ReactNode; cancel: () => void };
interface Props {
  slot: KanaSlot;
  reloadAction: (context: "kana" | "load") => ReactNode;
  member?: { id: string; nickname: string; sessionOnly?: boolean };
  returnTo?: string | null;
  heading: RefObject<HTMLHeadingElement | null>;
  setHeader: (header: KanaHeader | undefined) => void;
}

export default function Course({ slot, member, ...props }: Props) {
  const [history, setHistory] = useState(slot.current);
  useLayoutEffect(() => {
    // Creating a visit reads storage and updates the page's attempt counts.
    // Do this once per slot, outside render, including in Strict Mode.
    if (slot.checkMember && !slot.checkMember()) return;
    slot.current ??= new KanaHistory(course, storageKey(member?.id), undefined, slot.checkMember);
    slot.current.connect();
    setHistory(slot.current);
  }, [member?.id, slot]);
  return history && <Connected {...props} slot={slot} member={member} history={history} />;
}

type VisitProps = Props & { history: KanaHistory; view: KanaHistory["snapshot"] };
function Connected(props: Omit<VisitProps, "view">) {
  const view = useSyncExternalStore(props.history.subscribe, props.history.getSnapshot);
  const generation = view.unknown ? "temporary" : view.progress.generation;
  const previous = useRef(generation);
  useLayoutEffect(() => {
    // A reset used to mount a fresh list at the top. Keep that behavior
    // without scrolling a second time when the module first arrives.
    if (previous.current !== generation) window.scrollTo({ top: 0, behavior: "instant" });
    previous.current = generation;
  }, [generation]);
  return <Visit key={generation} {...props} view={view} />;
}

type Session = { run: KanaRun; finished?: boolean; cheer?: string; previous?: number; serial: number };

const changed = "練習の記録が変わりました。一覧から選び直してください。";

function useStartRequest(history: KanaHistory, onError: (error: string) => void, reload: boolean) {
  const pending = useRef<{ button: HTMLButtonElement; entry: Entry; before: Progress; request?: string } | null>(null);
  const cancel = useCallback(() => { pending.current = null; }, []);
  useLayoutEffect(() => history.observeChanges(progress => {
    const ticket = pending.current;
    // For marked writes refresh() compares the latest epochs. An older
    // event must not undo an operation already incorporated at the click.
    if (!ticket || entryChanged(course, ticket.entry, ticket.before, progress)) return;
    // Completion and promotion never go backwards within a generation.
    // A notification missing one of them predates the selected entry.
    if (frontier(course, progress) < frontier(course, ticket.before) ||
        Object.keys(ticket.before.completed).some(id => !progress.completed[id])) return;
    // A closed notice cannot reopen without a change of completion.
    if (Object.entries(ticket.before.dismissed).some(([id, revision]) =>
      revision > (progress.dismissed[id] ?? 0) &&
      ticket.before.completed[id]?.revision === progress.completed[id]?.revision)) return;
    if (!selectable(course, progress, ticket.entry)) {
      cancel();
      onError(changed);
    }
  }), [history, cancel, onError]);
  // React can reuse a button while another tab changes its destination.
  useLayoutEffect(() => {
    const ticket = pending.current;
    if (ticket && (!ticket.button.isConnected || ticket.button.dataset.request !== ticket.request ||
        entryChanged(course, ticket.entry, ticket.before, history.snapshot.progress))) {
      cancel();
      onError(changed);
    } else if (ticket?.button.disabled) {
      cancel();
      if (!reload) onError(changed);
    }
  });
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    function move(event: Event) {
      const target = event.target;
      if (!pending.current || !(target instanceof Element) || pending.current.button.contains(target)) return;
      if (event.type === "focusin" || target.closest('a[href],button,input,textarea,select,label,summary,[tabindex],[contenteditable],[role="button"],[role="switch"]')) cancel();
    }
    for (const event of ["pointerdown", "click", "focusin"]) document.addEventListener(event, move, { signal, capture: true });
    for (const event of ["blur", "pagehide", "popstate"]) window.addEventListener(event, cancel, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });
    const stopDialogs = observeDialogs(document, () => {
      if (pending.current && hasOpenDialog(document)) cancel();
    });
    return () => { cancel(); events.abort(); stopDialogs(); };
  }, [cancel]);
  return { pending, cancel };
}

function Visit({ slot, member, returnTo, heading, setHeader, history, view, reloadAction }: VisitProps) {
  const { progress, stopped, unknown, identity } = view;
  const [session, setSession] = useState<Session>();
  const [preview, setPreview] = useState<Plan>();
  const [error, report] = useState<{ text: string }>();
  // Repeated failures (including a repeated preview) must reveal the same message again.
  const setError = useCallback((text: string) => report(text ? { text } : undefined), []);
  const returning = useRef(false);
  const failure = useRef<HTMLParagraphElement>(null);
  const update = useRef<HTMLParagraphElement>(null);
  const eraseFailure = useRef<HTMLParagraphElement>(null);
  const clearing = view.erasure === "pending";
  const { reload, check, outdated } = useVersion(!session && !preview);
  const { pending, cancel } = useStartRequest(history, setError, reload);
  const activation = useButtonActivation(button => {
    if (pending.current && pending.current.button !== button) cancel();
  });
  const valid = () => history.isCurrent(identity);
  const store = (op: Change) => { if (valid()) void history.change(op); };
  const save: SaveSettings = patch => store({ type: "settings", patch });
  const serial = useRef(0);

  // Publish only what the shared heading needs, before the list or practice paints.
  const inSession = !!session;
  const rankProgress = !session && !preview ? progress : undefined;
  useLayoutEffect(() => {
    setHeader({ inSession, rank: rankProgress && <Rank progress={rankProgress} />, cancel });
    return () => setHeader(undefined);
  }, [setHeader, inSession, rankProgress, cancel]);

  useLayoutEffect(() => {
    if (session || returning.current) window.scrollTo({ top: 0, behavior: "instant" });
    if (!session) {
      soundEngine.preload();
      if (returning.current) heading.current?.focus({ preventScroll: true });
      returning.current = false;
    }
  }, [session, heading]);
  useLayoutEffect(() => {
    // Leave keyboard focus where it is. The list can be many screens long.
    const notice = failure.current ?? eraseFailure.current ?? update.current;
    if (!notice) return;
    // Measure after the parent has positioned the list and shown the rank.
    // Scrolling a button out from under a held pointer would lose the click.
    let current = true;
    queueMicrotask(() => {
      if (!current || !notice.isConnected || document.activeElement?.matches(".kana-board")) return;
      const box = notice.getBoundingClientRect();
      if (box.top >= 72 && box.bottom <= window.innerHeight) return;
      const methods = document.getElementById("training-methods");
      if (methods?.querySelector("button:active")) return;
      const keepButtons = box.top >= 72 && methods?.contains(document.activeElement);
      notice.scrollIntoView({ block: keepButtons ? "nearest" : "center", behavior: "instant" });
    });
    return () => { current = false; };
  }, [error, reload, view.erasure, session]);

  function exit() {
    cancel();
    returning.current = true;
    setSession(undefined);
    setError("");
    setPreview(undefined);
  }

  function showPreview(exam?: Exam) {
    cancel();
    history.refresh();
    if (!valid()) return;
    setError("");
    if (!exam) { setPreview(undefined); return; }
    const result = preparePlan({ task: exam, from: "exam" }, history.attempts.get(exam.id));
    setPreview(result.plan);
    if (result.error) setError(result.error);
  }

  const start: RequestStart = async (button, entry, shown) => {
    const request = button.dataset.request;
    if (clearing || (pending.current?.button === button && pending.current.request === request) || outdated() || hasOpenDialog(document) ||
        document.hidden || !document.hasFocus() || !valid()) return;
    const before = history.refresh().progress;
    if (!valid()) return;
    // An update row can be older than storage. Freeze the series at
    // selection, never when rendering the row or restarting this round.
    if (!session && entry.from === "updates") entry = { ...entry, targets: updates(course, before) };
    if (!selectable(course, before, entry)) { setError(changed); return; }
    const ticket = { button, entry, request, before };
    pending.current = ticket;
    void soundEngine.prepare();
    setError("");
    const current = await check();
    if (pending.current !== ticket) return;
    cancel();
    if (!current || outdated() || !valid() || document.hidden || !document.hasFocus() || hasOpenDialog(document)) return;
    const latest = history.refresh();
    if (latest.identity !== identity || !valid()) return;
    if (!button.isConnected || button.disabled || button.dataset.request !== request ||
        entryChanged(course, entry, before, latest.progress) || !selectable(course, latest.progress, entry)) {
      setError(changed);
      return;
    }
    const { task } = entry;
    const prepared = shown ? { plan: shown } : preparePlan(entry, history.attempts.get(task.id));
    if (!prepared.plan) { setError(prepared.error); return; }
    const previous = latest.progress.completed[task.id];
    const run = new KanaRun(prepared.plan, latest.progress);
    // No pending render or queued event may select a different word between
    // the last eligibility check and the input connection's layout effect.
    flushSync(() => {
      setPreview(undefined);
      setSession({ run, serial: ++serial.current,
        previous: task.kind === "lesson" && previous?.revision === task.revision ? previous.misses : undefined });
    });
  };

  function begin(run: KanaRun) {
    if (!valid()) return;
    history.dismissEraseFailure();
    const { entry, attempt } = run.plan;
    if (attempt) history.attempts.set(run.task.id, attempt);
    if (!optional(entry) && run.task.stage === frontier(course, history.snapshot.progress))
      void history.change({ type: "start", entry });
  }

  function finish(current: Session, cheer?: string) {
    cancel();
    // Recheck the participant and generation even when saving is disabled
    // or the logs fail verification. No previous result may be displayed.
    history.refresh();
    if (!valid()) return false;
    const { run } = current;
    const result = run.result();
    if (result) void history.change({ type: "finish", entry: run.plan.entry, misses: run.misses, stamp: result.stamp });
    if (!valid()) return false;
    setError("");
    setSession({ ...current, finished: true, cheer });
    return !!result;
  }

  function clear() {
    cancel();
    history.refresh();
    if (unknown || clearing || !valid() || !window.confirm((member ? (slot.currentNickname?.() ?? member.nickname) + " さんの" : "個人の") +
      "かな入力の履歴と設定をこのブラウザーから消しますか？ 入力方式の選択は残ります。")) return;
    setError("");
    void history.clear(identity);
  }

  return <div {...activation}>
    {reload && <p ref={update} role="alert" className="mb-3 text-sm">
      かな入力のお題が更新されました。{session && !session.finished ? "今の課題は最後まで打てます。" : reloadAction("kana")}
    </p>}
    <p id="kana-storage" className={session ? "sr-only" : "mb-4 text-sm leading-6 text-ink-muted"}>
      <strong className="text-pine">{member ? member.nickname + " さん" : "個人練習"}　</strong>
      {!stopped && "かな入力の記録はこのブラウザーにだけ残ります。"}
      {member && "ルームへの保存や通知はありません。"}
      {member?.sessionOnly && (!reload || (session && !session.finished)) && <strong role="status" className="mt-1 block text-shu">
        入室情報を保存できません。ページを開き直すと、同じ参加者の練習記録を引き継げない場合があります。
      </strong>}
    </p>
    {stopped && (!reload || !view.unsaved || unknown || (session && !session.finished)) && <p role="alert" className="mb-3 text-sm text-shu">
      この画面では新しい記録を保存できません。
      {unknown && "前の記録を開けません。"}
      {!reload && "練習は続けられますが、ページを離れると未保存の結果は消えます。"}
    </p>}
    {error && <p ref={failure} role="alert" className="mb-3 text-sm text-shu">{error.text}</p>}
    {!session && clearing && !reload && <p role="status" className="mb-3 text-sm">履歴を消しています。</p>}
    {!session && view.erasure === "failed" && <p ref={eraseFailure} role="alert" className="mb-3 text-sm text-shu">
      履歴を消せませんでした。今の記録はそのままです。
    </p>}
    {!session ? <List progress={progress} save={save} store={store} stopped={stopped}
      start={start} preview={preview} showPreview={showPreview} reload={reload} clearing={clearing}
      canClear={!unknown && !clearing} clear={clear} />
      : session.finished ? <Summary run={session.run} progress={progress} start={start} exit={exit} reload={reload} cheer={session.cheer} />
      : <Practice key={session.serial} run={session.run} start={start} cancel={cancel} valid={valid}
          begin={() => begin(session.run)} previous={session.previous} finish={message => finish(session, message)}
          save={save} stopped={stopped} reload={reload} exit={exit} />}
    {!session && returnTo && <Link className="drill-link mt-5 inline-block text-sm" to={returnTo}>
      {member ? "ルームの問題集に戻る" : "ルームに入室する"}
    </Link>}
  </div>;
}
