import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowLeft, Check, Eye, EyeOff } from "lucide-react";
import { TEMP_START_WINDOW } from "../../shared/room-live";
import {
  INVALID_PHRASE, roomCode, roomPhrase, validPhrase, validRoomCode, type Admission, type EntryCheck,
} from "../../shared/temporary-entry";
import { api, ApiError } from "../lib/api";
import { navigate } from "../lib/router";
import { randomLiveId, TemporaryAccess } from "./temporary-access";

export function StepBar({ done, total, label, hint, reserve }: {
  done: number; total: number; label: string; hint?: string; reserve?: boolean;
}) {
  const complete = done === total;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // A background lobby update can restore the invitation while the
    // host is already working with another control.
    if (complete && !reserve && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [complete, label, reserve]);
  const remaining = total - done - 1;
  const text = hint ?? (complete ? "完了" : remaining ? `あと${remaining}手順` : "最後の入力");
  return <div className="live-steps">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-sm">
      {complete ? <h2 ref={heading} tabIndex={-1} className="inline-flex items-center gap-2 font-bold text-pine outline-none">
        <Check size={17} aria-hidden />{label}
      </h2> : <span className="inline-flex items-center gap-2 font-bold text-pine">
        <span className="font-mono">{done + 1} / {total}</span>{label}
      </span>}
      <span className="text-xs text-ink-muted">{text}</span>
    </div>
    <div className="flex gap-1" role="progressbar" aria-label="完了した手順" aria-valuemin={0} aria-valuemax={total}
      aria-valuenow={done} aria-valuetext={label + "、" + text}>
      {Array.from({ length: total }, (_, i) => <span key={i}
        className={`h-1.5 flex-1 rounded-sm ${i < done ? "bg-pine" : "bg-rule"}`} />)}
    </div>
  </div>;
}

export function StepTitle({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <h2 ref={heading} tabIndex={-1} className="scroll-mt-24 text-xl font-bold outline-none">{children}</h2>;
}

export function Back({ onClick, home = false }: { onClick: () => void; home?: boolean }) {
  return <button type="button" className="mt-4 inline-flex min-h-11 cursor-pointer items-center gap-1.5 text-sm font-bold text-pine hover:underline"
    onClick={onClick}><ArrowLeft size={16} aria-hidden />{home ? "全体練習に戻る" : "戻る"}</button>;
}

export const entryField = "mt-2 block min-h-11 w-full min-w-0 rounded border border-rule-strong bg-paper px-3 py-2.5 text-base font-medium text-ink";
export const entrySubmit = "btn-keycap mt-5 min-h-12 w-full px-4 py-3 text-base font-bold disabled:opacity-60";

// Safari can dispatch the conversion Enter with isComposing already false.
export function guardComposition(event: KeyboardEvent) {
  if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
}

const phraseExamples = ["さくら", "打鍵部", "ラボ７", "Lab-24", "ねこ🐾"];

export function PhraseField({ creating, disabled }: { creating?: boolean; disabled: boolean }) {
  const [show, setShow] = useState(false);
  // Password fields can disable the Japanese input method. Prefer a
  // masked text field, falling back to native masking where unsupported.
  const canMask = typeof CSS !== "undefined" && CSS.supports?.("-webkit-text-security", "disc");
  return <div className="mt-5">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <label htmlFor="live-passcode" className="text-sm font-bold">{creating ? "合言葉を決める" : "合言葉"}</label>
      {creating && <span id="phrase-length" className="text-xs text-ink-muted">3〜32文字</span>}
    </div>
    <div className="relative">
      <input id="live-passcode" name="passcode" className={entryField + " pr-22" + (canMask && !show ? " live-phrase-mask" : "")}
        type={show || canMask ? "text" : "password"} autoCapitalize="off" autoComplete="off" autoCorrect="off"
        readOnly={disabled} spellCheck={false} aria-describedby={creating ? "phrase-length phrase-help" : "phrase-help"} />
      <button type="button" className="absolute inset-y-0 right-0 inline-flex min-w-20 cursor-pointer items-center justify-center gap-1 text-sm font-bold text-pine"
        aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}{show ? "隠す" : "表示"}
      </button>
    </div>
    <div id="phrase-help" className="mt-2 text-xs leading-5 text-ink-muted">
      {!show && !canMask && <p>日本語を入力するには「表示」を押してください。</p>}
      {creating ? <>
        <p>ひらがな、カタカナ、漢字、記号、絵文字、<span className="inline-block">全角・半角の英数字が使えます。</span></p>
        <p className="flex items-baseline gap-2 text-ink">
          <span className="font-bold">例</span>
          <span className="text-balance">
            {phraseExamples.map((word, i) =>
              <span key={word} className="inline-block">{word}{i < phraseExamples.length - 1 && "、"}</span>)}
          </span>
        </p>
        {import.meta.env.OFFER_PHRASE_REVEAL === "1" ? <>
          <p className="mt-1 text-ink">作成後も、募集中は主催者だけが合言葉を見返せます。進行画面で「合言葉を表示」を押してください。</p>
          <p>再表示は作成から最長60分です。合言葉はサーバーのメモリに一時保管します。ほかのサービスのパスワードは使わないでください。</p>
        </> : <p className="mt-1">このルームでは合言葉を再表示できません。<span className="inline-block">作成前に控えてください。</span></p>}
      </> : <p>主催者から聞いた合言葉を入力してください。<span className="inline-block">全角と半角、</span>英字の大文字と小文字は区別します。</p>}
    </div>
  </div>;
}

// A request belongs to this mounted step. A stale completion can neither
// reopen an abandoned form nor navigate to an invitation after going back.
export function useStepRequest(back: () => void) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = () => { active.current?.abort(); active.current = null; };
  useLayoutEffect(() => {
    const restore = () => { if (!active.current) setBusy(false); };
    window.addEventListener("pagehide", cancel);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("pageshow", restore);
      cancel();
    };
  }, []);
  async function run<T>(op: string, body: object, success: (value: T, at: number) => void, fail: (err: unknown) => void) {
    if (active.current) return;
    const controller = active.current = new AbortController();
    const started = Date.now();
    setBusy(true);
    const timer = window.setTimeout(() => {
      if (active.current !== controller) return;
      controller.abort();
      active.current = null;
      setBusy(false);
      fail(new Error("timeout"));
    }, 12000);
    try {
      const data = await api.temporary<T>(op, body, controller.signal);
      if (active.current === controller) success(data, started);
    } catch (error) {
      if (active.current === controller) fail(error);
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  // History traversal is asynchronous. A response may arrive between a
  // click on Back and the popstate that actually unmounts this form.
  function goBack() {
    cancel();
    setBusy(false);
    back();
  }
  return { busy, run, goBack };
}

export function isAdmission(data: Admission) {
  return /^[\w-]{22}$/.test(data.id) && /^[a-f0-9]{32}$/.test(data.guest) &&
    Number.isSafeInteger(data.expiresAt) && Number.isSafeInteger(data.now) && data.expiresAt > data.now;
}

// Back can load a different document, even before the first socket state.
// Keep only the verified public code and its cutoff on this one step.
export function roomCheckState(code: string | undefined, remaining: number) {
  const liveUntil = Date.now() + Math.min(remaining, TEMP_START_WINDOW);
  return { liveStep: "check", liveCode: code, liveUntil };
}

function previousCode() {
  const { liveStep, liveCode, liveUntil } = history.state ?? {};
  return liveStep === "check" && typeof liveCode === "string" && validRoomCode(liveCode) &&
    Number.isFinite(liveUntil) && Date.now() < liveUntil ? liveCode : "";
}

export function CheckRoom({ invitation, back }: {
  invitation?: { id: string; guest: string; enter: (data: Admission, at: number) => void };
  back: () => void;
}) {
  const { busy, run, goBack } = useStepRequest(back);
  const [guest] = useState(randomLiveId);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState<"ended" | "closed">();
  const [initial] = useState(() => invitation ? "" : previousCode());
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const code = roomCode(String(fields.get("code") ?? ""));
    const passcode = roomPhrase(String(fields.get("passcode") ?? ""));
    const focus = (name: string, message: string) => {
      setError(message);
      (form.elements.namedItem(name) as HTMLInputElement)?.focus();
    };
    if (!invitation && !validRoomCode(code)) return focus("code", "部屋番号は英小文字と数字の3文字です。0・o・1・i・l は使いません。");
    if (!validPhrase(passcode)) return focus("passcode", INVALID_PHRASE);
    setError("");
    const request = invitation ? { id: invitation.id, guest: invitation.guest } : { code, guest };
    void run<EntryCheck>("enter", { ...request, passcode }, (data, at) => {
      if (data.availability === "closed") {
        if (invitation || !/^[\w-]{22}$/.test(data.id) || !TemporaryAccess.hasAdmission(data.id)) {
          return setClosed("closed");
        }
        return navigate("/live/" + data.id, { state: { fromNumber: true } });
      }
      // Availability is checked at admission. Use the fresher first socket
      // snapshot before showing any name field or waiting count.
      if (!isAdmission(data) || (invitation && data.id !== invitation.id)) throw new Error("invalid admission");
      if (invitation) return invitation.enter(data, at);
      if (history.state?.liveStep === "check") {
        const remaining = data.expiresAt - data.now - (Date.now() - at);
        history.replaceState({ ...history.state, ...roomCheckState(code, remaining) }, "");
      }
      const access = new TemporaryAccess(data.id);
      access.grant(data, "number", at);
      navigate("/live/" + data.id, { state: { fromNumber: true } });
    }, err => {
      if (err instanceof ApiError && err.status === 410) return setClosed("ended");
      if (err instanceof ApiError && err.status < 500) return focus("passcode", err.message);
      setError("接続できませんでした。もう一度お試しください。");
    });
  }
  return <>
    <StepBar done={invitation ? 0 : 1} total={invitation ? 2 : 3}
      label={invitation ? "合言葉" : "部屋を確認"} hint={closed === "ended" ? "ルーム終了" : closed ? "受付終了" : undefined} />
    {closed ? <section className="live-sheet mt-5 p-5 sm:p-7">
      <StepTitle>{closed === "ended" ? "この招待リンクは使えません。" : "このルームの参加受付は終了しました。"}</StepTitle>
      <Back home onClick={back} />
    </section> : <form onSubmit={submit} className="live-sheet mt-5 p-5 sm:p-7" onKeyDown={guardComposition} autoComplete="off">
      <StepTitle>{invitation ? "合言葉を入力" : "部屋を確認"}</StepTitle>
      {!invitation && <label className="mt-5 block text-sm font-bold">部屋番号
        <input name="code" className={entryField + " font-mono text-xl tracking-widest"} autoComplete="off" autoCapitalize="off"
          spellCheck={false} readOnly={busy} placeholder="例　k7m" defaultValue={initial} aria-describedby="code-help" />
      </label>}
      {!invitation && <p id="code-help" className="mt-2 text-xs text-ink-muted">英小文字と数字の3文字</p>}
      <PhraseField disabled={busy} />
      {error && <p role="alert" className="mt-3 text-sm text-shu">{error}</p>}
      <button className={entrySubmit} disabled={busy}>{busy ? "照合中…" : "部屋を確認する"}</button>
      <Back home={!!invitation} onClick={goBack} />
    </form>}
  </>;
}
