import { type FormEvent, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError } from "../lib/api";
import { Link } from "../lib/router";

// Only the revision participates in rendering. The fragment never becomes a
// prop, a history value, a form field or part of a router destination.
let token = "";
let revision = 0;
let latestLink = 0;
// A cancelled wait can follow a successful request. Remember only the need
// to check the inbox within this document, never the submitted address.
let checkInbox = false;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function capturePasswordReset() {
  function replace(fragment?: string) {
    token = fragment ?? "";
    revision++;
    // Any new fragment supersedes the previous link, even a truncated one.
    // A history visit to the cleaned URL has no fragment and keeps its result.
    if (fragment !== undefined) {
      latestLink = revision;
      checkInbox = false;
    }
    for (const notify of listeners) notify();
  }
  function read() {
    const reset = /^\/login\/?$/.test(location.pathname) && new URLSearchParams(location.search).get("mode") === "reset";
    if (!reset || !location.href.includes("#")) {
      if (reset || token || listeners.size) replace();
      return;
    }
    const match = /^#reset=([\w-]{43})$/.exec(location.hash);
    const clean = "/login?mode=reset";
    try {
      history.replaceState(null, "", clean);
    } catch {
      replace("");
      location.replace(clean);
      return;
    }
    replace(match?.[1] ?? "");
  }
  read();
  window.addEventListener("popstate", read, true);
  // A fragment navigation can fire both events. popstate already cleaned
  // the address in that case. Do not discard the just-captured link.
  window.addEventListener("hashchange", () => { if (location.hash) read(); }, true);
  window.addEventListener("pagehide", () => replace(), true);
}

const refusal = {
  disabled: "現在、パスワードの再設定は利用できません。サイト管理者にご相談ください。",
  retry: "処理は完了していません。少し待ってからもう一度お試しください。",
  limited: "回数の上限に達しました。10分ほど待ってお試しください。",
  invalid: "登録したメールアドレスを確認してください。リンクが使用済みの場合や、発行から30分を過ぎた場合は、再設定メールを申し込み直してください。",
};
type ResetOutcome = "done" | "unknown" | keyof typeof refusal;

function resetError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.status === 503 && err.code === "reset_disabled") return "disabled";
    if (err.status === 503 && err.code === "reset_retry") return "retry";
    if (err.status === 429 && err.code === "reset_limited") return "limited";
    if (err.status === 400 && err.code === "reset_invalid") return "invalid";
  }
  return "unknown";
}

// The original form handles its own errors and focus. Keep the outcome
// outside it too, so a history change before or after the reply is equivalent.
// Wait for all outstanding confirmations before showing a normal login.
export function useResetReturn(onLogin: boolean) {
  const link = useSyncExternalStore(subscribe, () => latestLink);
  const atLink = useSyncExternalStore(subscribe, () => latestLink !== 0 && revision === latestLink);
  const [count, setCount] = useState(0);
  const [result, setResult] = useState<{ entry: number; status: ResetOutcome; requesting?: boolean }>();
  const clearResult = useCallback(() => setResult(undefined), []);
  // Leaving login dismisses only the result already shown there. A reply
  // received elsewhere must survive intermediate pages on the way back.
  const shown = useRef<typeof result>(undefined);
  const markShown = useCallback(() => { shown.current = result; }, [result]);
  useLayoutEffect(() => {
    if (!onLogin && result && shown.current === result) clearResult();
  }, [onLogin, result, clearResult]);
  function startConfirmation(entry: number) {
    setCount(n => n + 1);
    return (status: ResetOutcome) => {
      setCount(n => n - 1);
      if (entry === latestLink) setResult({ entry, status });
    };
  }
  function requestAgain() {
    setResult(r => r && { ...r, requesting: true });
  }
  const returned = !atLink && result?.entry === link ? result : undefined;
  return { pending: count > 0, atLink, returned, startConfirmation, requestAgain, clearResult, markShown };
}

interface Props {
  enabled?: boolean;
  googleEnabled: boolean;
  session: "checking" | "unknown" | "signed-in" | "signed-out";
  refresh: () => void;
  restarting: boolean;
  onRequestStart: () => void;
  startConfirmation: (entry: number) => (status: ResetOutcome) => void;
}

export function PasswordResetForm(props: Props) {
  const entry = useSyncExternalStore(subscribe, () => revision);
  // If replaceState failed, wait for the clean navigation before accepting input.
  if (location.hash) return null;
  return <ResetEntry key={entry} entry={entry} {...props} />;
}

type Step = "request" | "incomplete" | "accepted" | "request-unknown" | "confirm" | "done" | "unknown" | "disabled";
const input = "mt-1 block w-full border border-rule-strong bg-paper px-3 py-2 text-base font-normal focus:outline-2 focus:outline-pine";
const action = "btn-keycap w-full min-h-11 px-3 py-2.5 text-sm font-bold";
const link = "inline-flex min-h-11 items-center font-bold text-pine underline underline-offset-4";

function sessionCheck(session: Props["session"], refresh: Props["refresh"]) {
  return session === "checking" ? <p role="status">ログイン状態を確認しています…</p>
    : session === "unknown" ? <div>
      <p role="alert">このブラウザのログイン状態を確認できませんでした。</p>
      <button type="button" className={link} onClick={() => refresh()}>ログイン状態だけを再確認する</button>
    </div> : null;
}

function resultTitle(outcome: ResetOutcome) {
  return outcome === "done" ? "パスワードを変更しました" : outcome === "unknown" ? "変更結果を確認できませんでした"
    : "パスワードの変更は受け付けられませんでした";
}

export function ResetNotice({ outcome, session, refresh, login, onRequest }: Pick<Props, "session" | "refresh"> & {
  outcome: ResetOutcome;
  login?: string;
  onRequest?: () => void;
}) {
  // On the reset page the title is already the heading. After returning
  // to login, the form itself appears only once sign-out is confirmed.
  const check = sessionCheck(session, refresh);
  const detail = outcome === "done" ? !check && "新しいパスワードでログインし直してください。"
    : outcome !== "unknown" ? refusal[outcome]
    : check ? "変更が済んでいる場合があります。"
    : "変更が済んでいる場合があります。まず新しいパスワードでログインし、入れないときは再設定メールを申し込み直してください。";
  return <>
    {(!login || detail) && <p role={outcome === "done" ? "status" : "alert"}>
      {!login && <strong className="block">{resultTitle(outcome)}</strong>}
      {detail}
    </p>}
    {outcome === "invalid" && onRequest && <Link className={link} to="/login?mode=reset" onNavigate={onRequest}>再設定メールを申し込み直す</Link>}
    {(outcome === "retry" || outcome === "limited") && <p>届いたメールのリンクをもう一度開いてください。</p>}
    {check || (session === "signed-in" ? <>
      <p>このブラウザではログインが続いています。別のブラウザでログイン画面を開いてください。</p>
      {!login && <button type="button" className={link} onClick={() => refresh()}>ログイン状態だけを再確認する</button>}
    </> : login && <Link to={login} className={action}>ログイン画面へ</Link>)}
  </>;
}

function ResetEntry({
  entry, enabled, googleEnabled, session, refresh, startConfirmation, restarting, onRequestStart,
}: Props & { entry: number }) {
  const [step, setStep] = useState<Step>(() => token ? "confirm"
    : latestLink && entry === latestLink ? "incomplete"
    : checkInbox ? "request-unknown" : "request");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<{ abortOnLeave?: AbortController } | null>(null);
  const composing = useRef(false);
  const tournament = new URLSearchParams(location.search).get("next") === "tournament";
  const login = tournament ? "/login?next=tournament" : "/login";
  const confirm = step === "confirm";
  const result = step === "done" || step === "unknown";
  const receipt = step === "accepted" || step === "request-unknown";
  const disabled = step === "disabled" || enabled === false;

  useLayoutEffect(() => {
    const clear = () => {
      pending.current?.abortOnLeave?.abort();
      pending.current = null;
      form.current?.reset();
    };
    const unsubscribe = subscribe(clear);
    return () => { unsubscribe(); clear(); };
  }, []);
  useLayoutEffect(() => { heading.current?.focus(); }, [step, enabled]);

  function change(next: Step) {
    if (next === "request") checkInbox = false;
    form.current?.reset();
    token = "";
    setError("");
    setStep(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || composing.current || revision !== entry || (confirm && !token)) return;
    const fields = event.currentTarget.elements;
    const field = (name: string) => fields.namedItem(name) as HTMLInputElement;
    const email = field("email").value.trim();
    const password = confirm ? field("password").value : "";
    function invalid(name: string, message: string) {
      setError(message);
      field(name).focus();
    }
    if (!email || !field("email").validity.valid) return invalid("email", "登録したメールアドレスを入力してください。");
    if (confirm && (password.length < 8 || password.length > 100)) {
      return invalid("password", "パスワードは8〜100文字で入力してください。");
    }
    if (confirm && password !== field("repeat").value) {
      return invalid("repeat", "2つのパスワードが一致しません。もう一度入力してください。");
    }
    const request = new AbortController();
    // The server may already be committing. Discard the form immediately,
    // but keep the original confirmation deadline and wait before checking /me.
    const active = () => pending.current !== null && revision === entry;
    let outcome: ResetOutcome = "unknown";
    const finish = confirm ? startConfirmation(entry) : undefined;
    pending.current = confirm ? {} : { abortOnLeave: request };
    setBusy(true);
    setError("");
    try {
      if (confirm) await api.confirmPasswordReset({ email, password, token }, request.signal);
      else {
        onRequestStart();
        checkInbox = true;
        await api.requestPasswordReset(email, request.signal);
      }
      outcome = "done";
      if (!active()) return;
      change(confirm ? "done" : "accepted");
    } catch (err) {
      outcome = resetError(err);
      if (!active()) return;
      if (outcome === "disabled") return change("disabled");
      if (outcome === "invalid") return invalid("email", confirm ? refusal.invalid : "メールアドレスの形式を確認してください。");
      if (!confirm && outcome === "retry") return setError("再設定メールを申し込めませんでした。少し待ってから、もう一度お申し込みください。");
      if (outcome !== "unknown") return setError(refusal[outcome]);
      change(confirm ? "unknown" : "request-unknown");
    } finally {
      const here = active();
      if (here) {
        if (!confirm) checkInbox = outcome === "unknown";
        pending.current = null;
        setBusy(false);
      }
      if (finish) {
        finish(outcome);
        // A different Site may now own the login check. When none is
        // mounted, the next one checks the session on entry.
        if (!here) window.dispatchEvent(new Event("dakenbu-session-changed"));
        else if (outcome === "done" || outcome === "unknown") refresh();
      }
    }
  }

  return <div className="mx-auto max-w-md px-[min(1.25rem,5vw)] py-14">
    <section className="space-y-4 border-y-2 border-ink bg-[#FCFBF7] px-[min(1.5rem,6vw)] py-8 text-sm leading-relaxed text-ink sm:px-8">
      <h1 ref={heading} tabIndex={-1} className="text-xl font-bold">
        {result ? resultTitle(step)
          : receipt ? "メールをご確認ください" : "パスワードの再設定"}
      </h1>
      {result ? <ResetNotice outcome={step} session={session} refresh={refresh} login={login} />
        : disabled ? <p role="alert">{refusal.disabled}</p>
        : !enabled ? sessionCheck(session, refresh)
        : receipt ? <>
          <p role="status">{step === "accepted" ? "このメールアドレスでパスワードを再設定できる場合は、メールが届きます。"
            : "申込結果を確認できませんでした。もう一度申し込む前に、受信箱をご確認ください。"}</p>
          <p>迷惑メールフォルダもご確認ください。リンクは発行から30分間有効です。再送は60秒後から、同じ宛先に30分間で3回までです。</p>
          <button type="button" className={link} onClick={() => change("request")}>宛先を訂正する・再送を申し込む</button>
          <p>{googleEnabled && "Googleで登録した方は、ログイン画面からGoogleでお入りください。"}
            未登録の方は<Link className={link} to={tournament ? "/login?mode=register&next=tournament" : "/login?mode=register"}>新規登録</Link>へ。
            メールが届かない場合や、登録先を確認できない場合はサイト管理者にご相談ください。</p>
        </> : <>
          <p>{confirm ? "再設定メールを受け取ったアドレスと、新しいパスワードを入力してください。"
            : step === "incomplete" ? "再設定用のリンクを読み取れませんでした。メールのリンクを開き直すか、再設定メールを申し込み直してください。"
            : restarting ? "登録したメールアドレスに新しい再設定用のリンクを送ります。"
            : "登録したメールアドレスに再設定用のリンクを送ります。変更前なら、届いたメールのリンクをもう一度開いてください。変更結果が分からないときは、まず新しいパスワードでログインしてください（別のアカウントでログイン中なら別のブラウザで）。入れないときは再設定メールを申し込み直してください。"}</p>
          <form ref={form} method="post" noValidate className="space-y-4" onSubmit={submit}
            onInput={() => setError("")}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={e => {
              if (e.key === "Enter" && (composing.current || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            }}>
            <label className="block font-bold">登録したメールアドレス
              <input type="email" name="email" autoComplete="username" required readOnly={busy} className={input} />
            </label>
            {confirm && <>
              <label className="block font-bold">新しいパスワード（8〜100文字）
                <input type="password" name="password" autoComplete="new-password" minLength={8} required readOnly={busy} className={input} />
              </label>
              <label className="block font-bold">新しいパスワード（確認）
                <input type="password" name="repeat" autoComplete="new-password" minLength={8} required readOnly={busy} className={input} />
              </label>
            </>}
            {error && <p role="alert" className="text-shu">{error}</p>}
            {confirm && <p className="border-l-2 border-pine pl-3">
              変更すると、すべての端末でログインし直す必要があります。未使用のTeams連携コードは無効になります。全体練習や大会で元の席に戻れない場合があります。
            </p>}
            <button type="submit" disabled={busy} className={action}>
              {busy ? "処理中…" : confirm ? "パスワードを変更する" : "再設定メールを申し込む"}
            </button>
          </form>
          {confirm && <button type="button" disabled={busy} className={link} onClick={() => change("request")}>
            メールを申し込み直す
          </button>}
        </>}
      {!result && <div><Link className={link} to={login}>ログイン画面に戻る</Link></div>}
    </section>
  </div>;
}
