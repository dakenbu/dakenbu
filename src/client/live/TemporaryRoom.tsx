import { useEffect, useLayoutEffect, useState, type FormEvent } from "react";
import { ArrowRight, DoorClosed, Plus, Swords, Trophy, UsersRound } from "lucide-react";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { UsageNotice } from "../components/UsageNotice";
import { useRegistrationClicks, useUsage } from "../lib/usage";
import { CUP_SIZES, type CupConfig } from "../../shared/cup";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import { TEMP_PACKS } from "../../shared/room-live";
import { EXCHANGE_TEAMS, type ExchangeConfig } from "../../shared/exchange";
import { INVALID_PHRASE, roomPhrase, validPhrase, validRoomCode, type Creation, type Invitation } from "../../shared/temporary-entry";
import { ApiError } from "../lib/api";
import { Back, CheckRoom, entrySubmit, guardComposition, isAdmission, PhraseField, StepBar, StepTitle, useStepRequest } from "./EntrySteps";
import { initialInvite, InviteChoices } from "./Invitation";
import { CupPolicy, CupSettings, cupTitle } from "./CupSetup";
import { ExchangePolicy, ExchangeSettings } from "./ExchangeSetup";
import { exchangeTitle, fixedFormat, maxTeamSize, relayDuration, seriesFormat, startLimit } from "./exchange";
import { Link, navigate } from "../lib/router";
import {
  canRememberEntry, currentHostRoom, pendingCreation, randomLiveId, rememberCreation, TemporaryAccess,
} from "./temporary-access";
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
  const { status, busy, joining, view } = session.snapshot();
  const [confirm, setConfirm] = useState(false);
  const disabled = busy || !!joining || status !== "online";
  const action = "min-h-11 cursor-pointer rounded-md px-4 py-2 text-sm font-bold disabled:opacity-50";
  return confirm ? <div role="group" aria-labelledby="finish-room" className="max-w-full shrink-0 border-l-2 border-shu bg-shu-tint p-3 text-sm sm:max-w-xs">
    <p id="finish-room" className="font-bold">一時ルームを終了しますか？</p>
    {view?.fixedRelay && !view.fixedRelay.result &&
      <p className="mt-1 font-bold text-shu">進行中のリレーは中止になります。</p>}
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

type Step = "choice" | "check" | "pack" | "exchange" | "cup" | "invite" | "recover";

function entryStep(): Step {
  const step = history.state?.liveStep;
  return step === "check" || step === "pack" || step === "exchange" || step === "cup" || step === "invite" || step === "recover" ? step : "choice";
}

function entryPack() {
  return TEMP_PACKS.find(pack => pack.id === history.state?.livePack)?.id ?? TEMP_PACKS[0].id;
}

const defaultExchange: ExchangeConfig = {
  mode: "total", teamSize: FIXED_RELAY_DEFAULTS.teamSize, signupMinutes: FIXED_RELAY_DEFAULTS.signupMinutes,
};

function entryExchange(): ExchangeConfig | undefined {
  const { liveStep, liveParent, liveExchange } = history.state ?? {};
  if (liveStep !== "exchange" && !(liveStep === "invite" && liveParent === "exchange")) return;
  const { mode, teamSize, teamCount, signupMinutes, wordsPerLeg } = liveExchange ?? {};
  const count = mode === "relay" && Number.isInteger(teamCount) && teamCount > 2 &&
    teamCount <= EXCHANGE_TEAMS.length ? teamCount : 2;
  // An unfinished deadline (including 0 for a cleared field) belongs only
  // on the settings step. It must not reset the other choices on reload.
  const draft = liveStep === "exchange" && Number.isFinite(signupMinutes);
  const valid = Number.isInteger(signupMinutes) && signupMinutes >= 1 && signupMinutes <= 60;
  return {
    mode: mode === "total" || mode === "wins" || mode === "relay" || mode === "series" ? mode : defaultExchange.mode,
    ...(count > 2 && { teamCount: count }),
    ...(mode === "relay" && Number.isInteger(wordsPerLeg) && wordsPerLeg >= 1 && wordsPerLeg <= 20 && { wordsPerLeg }),
    teamSize: Math.min(Number.isInteger(teamSize) && teamSize >= 2 ? teamSize : defaultExchange.teamSize, maxTeamSize(count)),
    signupMinutes: draft || valid ? signupMinutes : defaultExchange.signupMinutes,
  };
}

const defaultCup: CupConfig = { size: 4, signupMinutes: 15, replySeconds: 60 };
function entryCup(): CupConfig | undefined {
  const { liveStep, liveParent, liveCup } = history.state ?? {};
  if (liveStep !== "cup" && !(liveStep === "invite" && liveParent === "cup")) return;
  const { size, signupMinutes, replySeconds } = liveCup ?? {};
  const field = (value: number, min: number, max: number, fallback: number) =>
    (liveStep === "cup" && Number.isFinite(value)) ||
      (Number.isInteger(value) && value >= min && value <= max) ? value : fallback;
  return {
    size: CUP_SIZES.find(n => n === size) ?? defaultCup.size,
    signupMinutes: field(signupMinutes, 1, 60, defaultCup.signupMinutes),
    replySeconds: field(replySeconds, 30, 300, defaultCup.replySeconds),
  };
}

const lifetime = "初回も再戦も、作成から60分後までスタートできます。残り2分を切って始めたときだけ、開始から2分後まで延長します。募集中に主催者との通信が2分間途絶えると、一時ルームは終了します。";

function InvitationForm({ selected, exchange, cup, onCreated, back, chooseAgain }: {
  selected: string; exchange?: ExchangeConfig; cup?: CupConfig; onCreated: () => void; back: () => void; chooseAgain?: (message: string) => void;
}) {
  const [choice, setChoice] = useState(initialInvite);
  const method: Invitation = choice === "link" ? "link" : "number";
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState(pendingCreation);
  const [canReload] = useState(canRememberEntry);
  const { busy, run, goBack } = useStepRequest(back);
  // A receipt opened from the chooser has no selected pack. Never
  // offer creation on that path, even if the receipt has since expired.
  useLayoutEffect(() => {
    if (!receipt) chooseAgain?.(error);
  }, [receipt, chooseAgain, error]);
  useEffect(() => {
    // pagehide aborts the fetch, not a server-side creation. A page restored
    // from the back/forward cache has not run its state initializer again.
    const restore = () => setReceipt(pendingCreation());
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  function finish(data: Creation, at: number, linkFirst: boolean) {
    if (!isAdmission(data) || !/^[\da-f-]{36}$/i.test(data.host) ||
        (data.code !== undefined && !validRoomCode(data.code))) throw new Error("invalid creation");
    new TemporaryAccess(data.id, data.host, data, at, !!data.code && linkFirst);
    rememberCreation();
    onCreated();
    // Back brings the host to the chooser, never to a resubmittable form.
    history.replaceState({ liveStep: "choice" }, "");
    navigate("/live/" + data.id);
  }
  function clear(message: string) {
    rememberCreation();
    setReceipt(undefined);
    setError(message);
  }
  function recover() {
    if (busy || !receipt) return;
    setError("");
    void run<Creation | { absent: true } | { pending: true } | { ended: true }>("recover", { key: receipt.key }, (result, at) => {
      if ("ended" in result) return clear("一時ルームはすでに終了しました。新しい部屋を作れます。");
      if ("absent" in result) return clear("進行中のルームはありません。もう一度作成できます。");
      if ("pending" in result) return setError("まだ作成中です。少し待ってから、もう一度確認してください。");
      finish(result, at, receipt.linkFirst === true);
    }, err => {
      if (err instanceof ApiError && err.code === "claimed") return clear(err.message);
      setError(err instanceof ApiError ? err.message : "接続できませんでした。もう一度確認してください。");
    });
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || receipt) return;
    const unresolved = pendingCreation();
    if (unresolved) return setReceipt(unresolved);
    const form = event.currentTarget;
    const passcode = method === "number" ? roomPhrase(String(new FormData(form).get("passcode") ?? "")) : undefined;
    if (passcode !== undefined && !validPhrase(passcode)) {
      setError(INVALID_PHRASE);
      form.querySelector<HTMLInputElement>("[name=passcode]")?.focus();
      return;
    }
    const key = randomLiveId();
    const linkFirst = choice === "link-phrase";
    const request = rememberCreation(key, linkFirst, exchange && { ...exchange, packId: selected },
      cup && { ...cup, packId: selected });
    setError("");
    const reveal = method === "number" && import.meta.env.OFFER_PHRASE_REVEAL === "1";
    void run<Creation>("create", { key, packId: selected, method: reveal ? "number-v2" : method, passcode,
      ...(exchange && { exchange }), ...(cup && { cup }) }, (data, at) => {
      if ((method === "number") !== !!data.code) throw new Error("invalid invitation");
      finish(data, at, linkFirst);
    }, err => {
      if (reveal && err instanceof ApiError && err.status === 400) {
        return clear("作成できませんでした。時間をおいてもう一度お試しください。");
      }
      if (err instanceof ApiError && [400, 403, 429].includes(err.status)) return clear(err.message);
      setReceipt(request);
      setError("作成できたか確認できませんでした。作成結果を確認してください。");
    });
  }
  if (!receipt && chooseAgain) return null;
  return <>
    <StepBar done={2} total={3} label="招待方法" hint={receipt ? "作成結果の確認" : undefined} />
    {receipt ? <section className="live-sheet mt-5 p-5 sm:p-7">
      <StepTitle>作成結果を確認</StepTitle>
      <p className="mt-2 text-sm">作成済みなら、元の進行画面に戻ります。</p>
      {error && <p role="alert" className="mt-3 text-sm text-shu">{error}</p>}
      <button className={entrySubmit} disabled={busy} onClick={recover}>{busy ? "確認中…" : "作成結果を確認する"}</button>
      <Back onClick={goBack} />
    </section> : <form className="live-sheet mt-5 p-5 sm:p-7" onSubmit={create} onKeyDown={guardComposition} autoComplete="off">
      <StepTitle>参加者に何を伝えますか？</StepTitle>
      <p className="mt-2 text-sm font-bold text-pine">{TEMP_PACKS.find(p => p.id === selected)?.title}　
        {cup ? cupTitle(cup) : exchange ? `${exchangeTitle(exchange)}・${exchange.wordsPerLeg ? fixedFormat(exchange) : exchange.mode === "relay" ? relayDuration(exchange.teamSize) : exchange.mode === "series" ? seriesFormat : "60秒"}` : "2〜20人・1回60秒"}</p>
      {cup && <p className="mt-1 text-sm">作成から{cup.signupMinutes}分後までに初戦を開始してください。各回の打鍵は60秒です。</p>}
      {exchange && <p className="mt-1 text-sm">ルーム作成から{startLimit(exchange)}後までに{exchange.mode === "series" && "第1戦を"}開始してください。</p>}
      <InviteChoices selected={choice} disabled={busy} choose={next => {
        setChoice(next);
        setError("");
        history.replaceState({ ...history.state, liveInvite: next }, "");
      }} />
      {method === "number" && <PhraseField creating disabled={busy} />}
      <p className="mt-4 text-xs leading-5 text-ink-muted" id="temporary-policy">
        {cup ? <CupPolicy config={cup} /> : exchange ? <ExchangePolicy {...exchange} /> : guestNotice}
      </p>
      {!canReload && <p className="mt-3 text-sm text-shu" role="alert">このブラウザでは、再読み込みすると参加情報や主催者の権限が失われます。</p>}
      {error && <p className="mt-3 text-sm text-shu" role="alert">{error}</p>}
      <button aria-describedby="temporary-policy" className={entrySubmit} disabled={busy}>
        {busy ? "作成中…" : cup ? "打鍵杯を作る" : exchange ? "交流戦を作る" : "一時ルームを作る"}
      </button>
      <Back onClick={goBack} />
    </form>}
  </>;
}

const resumeOptions = () => ({ room: currentHostRoom(), pending: pendingCreation() });

export default function TemporaryStart({ signedIn }: { signedIn: boolean | null }) {
  const usage = useUsage("live");
  const clicked = useRegistrationClicks();
  const unsupported = typeof WebSocket !== "function";
  const [selected, setSelected] = useState<string>(entryPack);
  const [exchange, setExchange] = useState(entryExchange);
  const [cup, setCup] = useState(entryCup);
  const competition = !!(cup || exchange);
  const [packMessage, setPackMessage] = useState("");
  const [step, setStep] = useState(entryStep);
  const [{ room, pending }, setResume] = useState(resumeOptions);
  useEffect(() => {
    const pop = () => {
      setStep(entryStep());
      setSelected(entryPack());
      setExchange(entryExchange());
      setCup(entryCup());
      setPackMessage("");
      setResume(resumeOptions());
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("pageshow", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("pageshow", pop);
    };
  }, []);
  function choose(packId: string) {
    setSelected(packId);
    history.replaceState({ ...history.state, livePack: packId }, "");
  }
  function changeExchange(next: ExchangeConfig) {
    setExchange(next);
    history.replaceState({ ...history.state, liveExchange: next }, "");
  }
  function changeCup(next: CupConfig) {
    setCup(next);
    history.replaceState({ ...history.state, liveCup: next }, "");
  }
  function go(next: Step) {
    setPackMessage("");
    const settings = next === "exchange" ? defaultExchange : next === "invite" ? exchange : undefined;
    const tournament = next === "cup" ? defaultCup : next === "invite" ? cup : undefined;
    setCup(tournament);
    setExchange(settings);
    history.pushState({ liveStep: next, liveParent: step, livePack: next === "invite" ? selected : undefined,
      ...(settings && { liveExchange: settings }), ...(tournament && { liveCup: tournament }) }, "");
    setStep(next);
    window.scrollTo?.({ top: 0, behavior: "instant" });
  }
  function chooseAgain(message: string) {
    // popstate can update history before React unmounts the old form.
    // Never replace a pack selection that the user just returned to.
    if (entryStep() !== "recover") return;
    const previous = pending?.exchange;
    const tournament = pending?.cup;
    const next = tournament ? "cup" : previous ? "exchange" : "pack";
    history.replaceState({ liveStep: next, liveParent: "choice",
      ...(tournament && { liveCup: tournament, livePack: tournament.packId }),
      ...(previous && { liveExchange: previous, livePack: previous.packId }) }, "");
    setSelected(entryPack());
    setExchange(entryExchange());
    setCup(entryCup());
    setPackMessage(message || (previous || tournament ? "対戦条件と問題集を確認してください。" : "新しい部屋を作る場合は、問題集を選んでください。"));
    setResume(resumeOptions());
    setStep(next);
    window.scrollTo?.({ top: 0, behavior: "instant" });
  }
  function back() {
    // Reopening an admitted room from its URL has no previous step in
    // this history. Keep the back button inside the entry flow.
    if (history.state?.liveParent) return history.back();
    history.replaceState({ liveStep: "choice" }, "");
    setExchange(undefined);
    setCup(undefined);
    setResume(resumeOptions());
    setStep("choice");
    window.scrollTo?.({ top: 0, behavior: "instant" });
  }
  return <div className="mx-auto max-w-xl px-4 py-6 text-ink sm:px-6 sm:py-9">
    <Link className="text-xs font-bold text-ink-muted hover:text-pine" to="/">← トップへ</Link>
    <header className="my-5">
      <h1 className="text-2xl font-bold">{cup ? "打鍵杯" : exchange ? "交流戦" : "全体練習"}</h1>
    </header>
    {(step === "choice" || unsupported) ? <>
      <StepBar done={0} total={3} label="選ぶ" />
      <section className="live-sheet mt-5 p-5 sm:p-7">
        <StepTitle key="choice">一時ルームで全体練習</StepTitle>
        <p className="mt-1 text-sm font-bold text-pine">2〜20人・全員登録不要</p>
        {unsupported && <p className="mt-3 text-sm text-shu" role="status">リアルタイム通信（WebSocket）を利用できません。{temporaryFallback}</p>}
        {room && <button className="mt-4 min-h-11 font-bold text-pine underline" onClick={() => navigate("/live/" + room)}>進行中のルームに戻る</button>}
        {pending && <button className="mt-4 block min-h-11 font-bold text-pine underline" onClick={() => go("recover")}>作成結果を確認する</button>}
        <div className="mt-5 space-y-3">
          {([["check", "参加する", "部屋番号と合言葉 → 名前", UsersRound],
            ["pack", "一時ルームを作る", "問題集 → 招待方法", Plus],
            ["exchange", "交流戦を開く", "総得点・3戦マッチ・1対1・打鍵リレー", Swords],
            ["cup", "打鍵杯を開く", "4・8・16人の個人戦。負けても順位決定戦へ", Trophy]] as const).map(([next, label, hint, Icon]) =>
            <button type="button" key={next} aria-label={label} aria-describedby={"live-" + next}
              className={`live-choice ${next === "check" ? "btn-keycap" : "btn-keycap-light"}`}
              disabled={unsupported || (next !== "check" && !!pending)} onClick={() => go(next)}>
              <Icon size={23} aria-hidden />
              <span className="grow text-left"><span className="block text-lg font-bold">{label}</span>
                <span id={"live-" + next} className="mt-0.5 block text-xs">{hint}</span>
              </span>
              <ArrowRight size={19} aria-hidden />
            </button>)}
        </div>
        <p className="mt-5 text-sm text-ink-muted">主催者も一緒に打てます。</p>
      </section>
    </> : step === "check" ? <CheckRoom back={back} /> :
      step === "pack" || step === "exchange" || step === "cup" ? <>
        <StepBar done={1} total={3} label={competition ? "対戦条件と問題集" : "問題集"} />
        <form className="live-sheet mt-5 p-5 sm:p-7" onSubmit={e => { e.preventDefault(); go("invite"); }} onKeyDown={guardComposition}>
          <StepTitle key="pack">{pending ? "作成結果が未確認です" : competition ? "対戦条件と問題集を選ぶ" : "問題集を選ぶ"}</StepTitle>
          {packMessage && <p role="status" className="mt-3 text-sm font-bold text-pine">{packMessage}</p>}
          {cup && <CupSettings config={cup} disabled={!!pending} change={changeCup} />}
          {exchange && <ExchangeSettings config={exchange} disabled={!!pending} change={changeExchange} />}
          <fieldset className="mt-4 min-w-0 space-y-2" disabled={!!pending}>
            <legend className={competition ? "mb-2 text-sm font-bold" : "sr-only"}>問題集</legend>
            {TEMP_PACKS.map(({ id, title, examples }) =>
              <label key={id} className={`block rounded border px-3 py-2.5 ${pending ? "cursor-not-allowed" : "cursor-pointer"}
                ${selected === id ? "border-pine bg-pine-tint text-pine" : "border-rule hover:border-rule-strong"}`}>
                <span className="flex items-center gap-2.5 font-bold">
                  <input type="radio" name="pack" value={id} className="size-4 shrink-0 accent-pine"
                    aria-label={title} aria-describedby={id + "-examples"} checked={selected === id} onChange={() => choose(id)} />
                  {title}
                </span>
                <span id={id + "-examples"} className="-mx-[0.5em] mt-1 block text-sm text-ink-muted">
                  <span className="sr-only">出題例</span>
                  {examples.map(example => <span key={example} className="inline-block">「{example}」</span>)}
                </span>
              </label>)}
          </fieldset>
          <p className="mt-4 text-sm text-ink-muted">{pending ? "問題集を選び直す前に、先ほどの部屋が作成されたか確認してください。" :
            cup ? "募集を始めると、選手の人数、期限、問題集は変えられません。" :
            exchange ? "募集を始めると、対戦条件と問題集は変えられません。" :
              "2〜20人・1回60秒。待機中の人がいなければ、あとから問題集を変更できます。"}</p>
          <button type="submit" className={entrySubmit}>{pending ? "作成結果の確認へ" : "招待方法へ"}</button>
          <Back onClick={back} />
        </form>
      </> : <InvitationForm key={step} selected={selected} exchange={exchange} cup={cup} onCreated={() => usage("created")} back={back}
        chooseAgain={step === "recover" ? chooseAgain : undefined} />}
    {step !== "check" && <p className="mt-4 text-xs leading-5 text-ink-muted">{cup
      ? "初戦が期限に間に合わないと不成立です。全試合をルーム作成から60分以内に開始してください。募集や次の回の参加確認中に主催者との通信が2分間途絶えると、ルームは終了します。"
      : exchange?.mode === "series" ? "第1戦の開始期限を過ぎると部屋が閉じます。募集や休憩、結果の表示中に主催者との通信が2分間途絶えた場合も終了します。"
      : exchange?.wordsPerLeg ? "開始期限までに始まらなければ不成立です。募集中は、主催者との通信が2分間途絶えると部屋が閉じます。試合中は主催者の通信が切れても続行します。"
      : exchange ? "開始期限までに始まらなければ交流戦は不成立となり、部屋は閉じます。募集中や結果発表後に主催者との通信が2分間途絶えた場合も終了します。"
      : lifetime}</p>}
    {(step === "invite" || step === "recover" || step === "choice") && <Registration signedIn={signedIn} onRegister={() => clicked("before")} />}
    <UsageNotice page="live" />
  </div>;
}
