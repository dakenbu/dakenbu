import { useEffect, useRef, useState } from "react";
import { Clock3, DoorClosed, UsersRound } from "lucide-react";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { UsageNotice } from "../components/UsageNotice";
import { useRegistrationClicks, useUsage } from "../lib/usage";
import { TEMP_PACKS } from "../../shared/room-live";
import { api, ApiError } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { TemporaryAccess, type TempDeadline } from "./temporary-access";
import type { LiveSession } from "./session";
import "./live.css";

export const guestNotice = "主催者の合図で自動的に始まります。待機中は名前と準備状況を共有します。各回の番付を見られるのはその回の参加者と主催者だけです。一時ルームが終了すると成績はすべて消えます。";
export const temporaryFallback = "トップページから一人で練習できます。";

export function Registration({ signedIn, onRegister }: { signedIn: boolean | null; onRegister: () => void }) {
  return <aside className="mt-6 border-t border-rule pt-5 text-sm leading-6">
    <h2 className="font-bold text-pine">これからの成績を残したい方へ</h2>
    <p className="mt-1 text-ink-muted">
      {signedIn !== false ? "通常のルームを作り、" : "アカウントを登録して通常のルームを作り、"}
      募集時に「全体練習の成績を保存する」を選ぶと、後から各回の番付を見返せます。
      登録が必要なのはルームを作る人だけです。一時ルームの成績は引き継げません。
    </p>
    {signedIn !== null && <a className="mt-3 inline-flex items-center gap-1 font-bold text-pine underline underline-offset-4"
      onClick={() => { if (!signedIn) onRegister(); }}
      onAuxClick={e => { if (e.button === 1 && !signedIn) onRegister(); }}
      href={signedIn ? "/dashboard" : "/login?mode=register"} rel="noopener noreferrer" target="_blank">
      {signedIn ? "管理画面で通常のルームを作る" : "登録して通常のルームを作る"} <PageLinkIcon newTab />
    </a>}
  </aside>;
}

export function PresetSelect({ selected, disabled, choose }: {
  selected: string; disabled?: boolean; choose: (id: string) => void;
}) {
  return <label className="block text-sm font-bold">問題集
    <select className="mt-1.5 block w-full border border-rule-strong bg-paper px-3 py-2.5 font-medium"
      value={selected} disabled={disabled} onChange={e => choose(e.target.value)}>
      {TEMP_PACKS.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
    </select>
  </label>;
}

export function FinishRoom({ session }: { session: LiveSession }) {
  const { status, busy } = session.snapshot();
  const [confirm, setConfirm] = useState(false);
  const disabled = busy || status !== "online";
  const action = "min-h-11 cursor-pointer rounded-md px-4 py-2 text-sm font-bold disabled:opacity-50";
  return confirm ? <div role="group" aria-labelledby="finish-room" className="max-w-full shrink-0 border-l-2 border-shu bg-shu-tint p-3 text-sm sm:max-w-xs">
    <p id="finish-room" className="font-bold">一時ルームを終了しますか？</p>
    <p className="mt-1">全員の成績と履歴が消えます。この招待URLも使えなくなります。</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" autoFocus className={action + " border border-rule-strong bg-paper-white"}
        onClick={() => setConfirm(false)}>キャンセル</button>
      <button type="button" className={action + " bg-shu text-white"} disabled={disabled}
        onClick={() => void session.manage("close")}>一時ルームを終了</button>
    </div>
  </div> : <button type="button"
    className={action + " inline-flex shrink-0 items-center justify-center gap-2 border border-shu bg-paper-white text-shu hover:bg-shu-tint"}
    disabled={disabled} onClick={() => setConfirm(true)}>
    <DoorClosed size={17} aria-hidden />一時ルームを終了
  </button>;
}

export default function TemporaryStart({ signedIn }: { signedIn: boolean | null }) {
  const usage = useUsage("live");
  const clicked = useRegistrationClicks();
  const unsupported = typeof WebSocket !== "function";
  const [selected, setSelected] = useState<string>(TEMP_PACKS[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const creating = useRef<AbortController | null>(null);
  useEffect(() => () => creating.current?.abort(), []);
  async function create() {
    if (creating.current) return;
    const controller = creating.current = new AbortController();
    setBusy(true);
    setError("");
    const timer = window.setTimeout(() => controller.abort("timeout"), 12000);
    try {
      const requestedAt = Date.now();
      const created = await api.temporary<TempDeadline & { host: string; id: string }>("create", { packId: selected }, controller.signal);
      if (controller.signal.aborted) return;
      usage("created");
      new TemporaryAccess(created.id, created.host, created, requestedAt);
      navigate("/live/" + created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "一時ルームを作れませんでした。通信を確認してやり直してください。");
    } finally {
      window.clearTimeout(timer);
      creating.current = null;
      setBusy(false);
    }
  }
  return <div className="mx-auto max-w-2xl px-5 py-8 text-ink sm:py-12">
    <Link className="text-xs font-bold text-ink-muted hover:text-pine" to="/">← トップへ</Link>
    <header className="my-6">
      <p className="text-sm font-bold text-pine">作る人も参加する人も、登録不要</p>
      <h1 className="mt-1 text-3xl font-bold">一時ルームで全体練習</h1>
      <p className="mt-3 text-sm leading-6 text-ink-muted">招待URLで仲間を集めて、同じお題を一緒に打ちましょう。主催者は進行だけでも、一緒に打っても構いません。</p>
    </header>
    <section className="live-sheet p-5 sm:p-7">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-pine">
        <span className="inline-flex items-center gap-2"><UsersRound size={19} aria-hidden />2〜20人・1回60秒</span>
        <span className="inline-flex items-center gap-2"><Clock3 size={17} aria-hidden />開始は作成から60分まで</span>
      </div>
      <PresetSelect selected={selected} disabled={busy || unsupported} choose={setSelected} />
      <p className="my-4 text-sm leading-6 text-ink-muted" id="temporary-policy">{guestNotice}</p>
      {unsupported && <p className="mb-3 text-sm text-shu" role="status">リアルタイム通信（WebSocket）を利用できません。{temporaryFallback}</p>}
      {error && <p className="mb-3 text-sm text-shu" role="alert">{error}</p>}
      <button type="button" aria-describedby="temporary-policy" className="btn-keycap w-full px-5 py-3 text-sm font-bold"
        onClick={() => void create()} disabled={busy || unsupported}>{busy ? "作成中…" : "一時ルームを作る"}</button>
      <p className="mt-4 text-xs leading-5 text-ink-muted">初回も再戦も、作成から60分後までスタートできます。残り2分を切って始めたときだけ、開始から2分後まで延長します。募集中に主催者が2分間不在になると一時ルームが終了します。</p>
    </section>
    <Registration signedIn={signedIn} onRegister={() => clicked("before")} />
    <UsageNotice page="live" />
  </div>;
}
