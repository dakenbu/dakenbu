import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { LiveLobby, LiveView } from "../../shared/room-live";
import type { ExchangeTeam } from "../../shared/exchange";
import { validLiveName } from "../../shared/temporary-entry";
import { navigate } from "../lib/router";
import { Back, entryField, entrySubmit, guardComposition, roomCheckState, StepBar, StepTitle } from "./EntrySteps";
import { guestNotice } from "./TemporaryRoom";
import { CupPolicy, cupTitle } from "./CupSetup";
import { ExchangePolicy, LegChoice, TeamChoice } from "./ExchangeSetup";
import { lobbyCapacity, modes, seriesFormat } from "./exchange";
import type { LiveSession } from "./session";

export const reasons = {
  expired: "準備が間に合わず待機を取り消しました。",
  disconnected: "接続が切れたため席を解放しました。",
  unready: "準備が終わる前に始まりました。",
  removed: "主催者が待機を取り消しました。",
  released: "自分の席を外しました。進行だけを続けられます。",
};

export function stepCount(session: LiveSession) {
  return session.entryRoute === "number" ? 3 : session.entryRoute === "passcode" ? 2 : 1;
}

export function capacityNotice(issue?: string) {
  return issue?.includes("満員") ? "直前に満員になりました。" : "今回は満員です。";
}

// A pointer can go down before a pack change and come up after it.
// Never substitute the newly displayed recruitment for the one chosen.
export function useTarget<T>(id: T) {
  const pressed = useRef<T | undefined>(undefined);
  const cancel = () => { pressed.current = undefined; };
  const pointer = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const release = (event: Event) => {
      if (pointer.current && (pointer.current.disabled || !pointer.current.contains(event.target as Node))) cancel();
      pointer.current = null;
    };
    window.addEventListener("pointerup", release, true);
    return () => window.removeEventListener("pointerup", release, true);
  }, []);
  return {
    bind: {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0) return;
        pointer.current = event.currentTarget;
        pressed.current = id;
      },
      onPointerCancel: cancel,
      onBlur: cancel,
      onKeyDown(event: KeyboardEvent) {
        if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229 &&
            (event.key === "Enter" || event.key === " ")) pressed.current = id;
      },
    },
    consume: () => {
      const request = pressed.current ?? id;
      pressed.current = undefined;
      return request;
    },
    cancel,
  };
}

function ClosingSoon({ session, expiresAt }: { session: LiveSession; expiresAt: number }) {
  const [nearEnd, setNearEnd] = useState(false);
  useEffect(() => {
    const remaining = expiresAt - session.now() - 30000;
    setNearEnd(remaining <= 0);
    if (remaining > 0 && remaining < 2_147_483_647) {
      const timer = window.setTimeout(() => setNearEnd(true), remaining);
      return () => clearTimeout(timer);
    }
  }, [session, expiresAt]);
  return nearEnd ? <p className="text-shu">締切が近いため、準備が間に合わない場合があります。</p> : null;
}

export function HostPresence({ lobby, session }: { lobby: LiveLobby; session: LiveSession }) {
  const waiting = lobby.count - lobby.readyCount;
  return <div className="text-center font-bold text-pine" role="status">
    <p className="text-sm">準備OK {lobby.readyCount}人／{lobby.count}人</p>
    {waiting > 0 && <p className="mt-1 text-xs text-ink-muted">準備中 {waiting}人</p>}
    <ClosingSoon session={session} expiresAt={lobby.expiresAt} />
  </div>;
}

export function HostSeat({ session, lobby }: { session: LiveSession; lobby: LiveLobby }) {
  const { busy, joining, hidden, status } = session.snapshot();
  const seat = lobby.roster?.find(s => s.me)?.seatVersion;
  const target = useTarget({ id: lobby.id, version: seat });
  const disabled = busy || !!joining || hidden || status !== "online";
  return <div className="mt-3 text-sm">
    <p className="font-bold">前の画面か別のタブに自分の席が残っています。</p>
    <div className="mt-2 flex flex-wrap justify-center gap-3">
      <button type="button" className="btn-keycap-light min-h-11 px-3 font-bold" disabled={disabled || !seat}
        {...target.bind}
        onClick={() => session.transfer(target.consume())}>このタブに移す</button>
      <button type="button" className="min-h-11 cursor-pointer font-bold text-pine underline" disabled={disabled || !seat}
        key={seat}
        onClick={() => void session.manage("remove", { seatVersion: seat })}>席を外して進行だけにする</button>
    </div>
  </div>;
}

export function TemporaryName({ view, session, editing, stopPlaying, applicationError }: {
  view: LiveView; session: LiveSession; editing: RefObject<boolean>; stopPlaying: () => void; applicationError?: string;
}) {
  const { round, temporary, nickname, owner, result } = view;
  const { busy, joining, status, hidden, issue } = session.snapshot();
  const lobby = round?.kind === "lobby" ? round : null;
  const exchange = lobby?.exchange;
  const cup = lobby?.cup;
  const [team, setTeam] = useState<ExchangeTeam>();
  const [leg, setLeg] = useState<number>();
  const relay = exchange?.mode === "relay";
  const series = exchange?.mode === "series";
  const target = useTarget({ id: round?.id ?? "", team, leg });
  const online = status === "online" && !hidden;
  const full = !!lobby && lobby.count >= lobbyCapacity(lobby);
  const open = online && !!lobby && !lobby.seat && !full;
  const [draft, setDraft] = useState(open);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<{ next: boolean; pack?: "changed" | "restored" } | "available" | "empty">();
  const previous = useRef(round);
  const [leaving, setLeaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const closedNotice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (temporary?.closed && editing.current) {
      editing.current = false;
      closedNotice.current?.focus();
    }
  }, [temporary?.closed, editing]);
  const total = owner ? 1 : stepCount(session);
  const last = result?.participant && result.packId === lobby?.packId && nickname;
  const actionLabel = last ? "次も参加する" : "参加して待機";
  const opening = feedback === "available" ? `空きが出ました。「${actionLabel}」を押せます。` :
    feedback === "empty" ? "空きが出ました。名前を入力できます。" : undefined;
  const reason = temporary?.seatNotice && temporary.seatNotice !== "released" ? reasons[temporary.seatNotice] : undefined;
  useLayoutEffect(() => {
    if (open) setDraft(true);
    if (!online) return;
    const before = previous.current;
    previous.current = round;
    // Compare with the last visible recruitment. Several hidden snapshots
    // can cover a pack change, the next round and a full room.
    if (!lobby) setFeedback(undefined);
    else if ((before?.exchange && !lobby.exchange) || (before?.cup && !lobby.cup)) setFeedback(undefined);
    else if (before && before.id !== lobby.id) {
      const next = before.number !== lobby.number;
      // A new ID within the same round invalidates a pending application
      // even if the pack was changed back while the tab was hidden.
      const pack = before.packId !== lobby.packId ? "changed" : next ? undefined : "restored";
      setFeedback({ next, pack });
    } else if (open && before?.kind === "lobby" && before.count >= lobbyCapacity(before)) {
      setFeedback(nickname || field.current?.value.trim() ? "available" : "empty");
    } else if (full) setFeedback(current => typeof current === "string" ? undefined : current);
  }, [open, online, round, lobby, full, nickname]);

  function back() {
    if (joining && !leaving) return setLeaving(true);
    if (owner) stopPlaying();
    else if (joining || nickname || session.entryRoute === "link") navigate("/live");
    else if (session.entryRoute === "passcode") session.backToPasscode();
    else if (history.state?.fromNumber) history.back();
    else navigate("/live", { replace: true,
      state: roomCheckState(temporary?.code, temporary ? temporary.expiresAt - session.now() : 0) });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = target.consume();
    if (!open || joining || busy) return;
    const name = nickname ?? field.current?.value.trim();
    if (!name || !validLiveName(name)) {
      setError("ニックネームは1〜24文字で入力してください。");
      field.current?.focus();
      return;
    }
    setError("");
    setFeedback(undefined);
    setLeaving(false);
    session.requestSeat(chosen.id, nickname ? undefined : name, undefined,
      exchange ? chosen.team : undefined, relay ? chosen.leg : undefined);
  }
  const directorOnly = <button className="mt-3 min-h-11 cursor-pointer text-sm font-bold text-pine underline" type="button"
    disabled={!!joining} onClick={back}>進行だけに戻る</button>;
  if (temporary?.hostingElsewhere) return <section className="live-sheet p-5">
    <p role="status">{temporary.hostAway
      ? "このタブでは進行できません。最後に進行していたタブで接続し直してください。そのタブを閉じた場合は、新しい部屋が必要です。"
      : "別のタブで進行中です。進行中のタブに戻ってください。"}</p>
    <Back home onClick={() => navigate("/live")} />
  </section>;
  if (temporary?.closed) return <>
    <StepBar done={total - 1} total={total} label="参加の確認" hint="受付終了" />
    <section className="live-sheet mt-5 p-5">
      <p role="status" ref={closedNotice} tabIndex={-1}>{reason}このルームの参加受付は終了しました。</p>
      {owner ? directorOnly : <Back home onClick={() => navigate("/live")} />}
    </section>
  </>;

  const checking = hidden && status === "online";
  const started = (reason ?? "") + (temporary?.seatNotice === "unready" ? "" : "今回は始まっています。");
  const waiting = joining ? "待機できたか確認しています…" : checking ? "状況を確認しています…" : !online ? "再接続しています…" :
    full ? capacityNotice(issue) + "空きが出たら、ここでお知らせします。" :
      !lobby ? started + "次の募集が始まると、ここから参加できます。" : "";
  const canShow = draft || open || !!nickname;
  const home = !owner && (!!nickname || session.entryRoute === "link");
  return <div className="mx-auto mb-5 max-w-xl">
    <StepBar done={total - 1} total={total} label={nickname ? "参加の確認" : "名前"}
      hint={joining ? "受付を確認中" : checking ? "状況を確認中" : !online ? "再接続中" : full ? "空き待ち" : !lobby ? "次の募集を待っています" : nickname ? "最後の確認" : undefined} />
    <form className="live-sheet mt-5 p-5 sm:p-7" onSubmit={submit} onKeyDown={guardComposition}>
      <StepTitle>{nickname ? "参加の確認" : canShow ? "名前を入力" : "募集状況"}</StepTitle>
      {round && <div className="my-4 flex flex-wrap items-center justify-between gap-2 border-y border-rule py-3 text-sm">
        <div>
          {temporary?.code && <p>部屋番号 <b className="font-mono text-base">{temporary.code}</b></p>}
          <p className="font-bold">{cup ? cupTitle(cup) : exchange ? modes[exchange.mode] : `第${round.number}回`}　<span>{round.title}</span></p>
        </div>
        {online && lobby && <p>待機 {lobby.count} / {lobbyCapacity(lobby)}人</p>}
      </div>}
      {cup && lobby && <p className="mb-3 text-sm font-bold text-pine">
        1対1・各回60秒　{new Date(lobby.expiresAt).toLocaleTimeString("ja-JP")}までに初戦を開始
      </p>}
      {exchange && lobby && <p className="mb-3 text-sm font-bold text-pine">
        {relay && `${exchange.teamCount ?? 2}チーム・`}各{exchange.teamSize}人・{relay ? "1人60秒・交代3秒" : series ? seriesFormat : "60秒・1回限り"}{"　"}
        <span className="inline-block">{new Date(lobby.expiresAt).toLocaleTimeString("ja-JP")}までに{series && "第1戦を"}開始</span>
      </p>}
      <div aria-live="polite" className="space-y-1 text-sm leading-6">
        {online && !owner && lobby && temporary?.hostAway && <p>主催者の再接続を待っています。</p>}
        {online && !owner && lobby && <ClosingSoon session={session} expiresAt={lobby.expiresAt} />}
        {online && lobby && reason && <p>{reason}</p>}
        {online && lobby && !joining && typeof feedback === "object" && <>
          {feedback.next && <p>第{lobby.number}回の募集が始まりました。</p>}
          {feedback.pack && <p>問題集が「{lobby.title}」に{feedback.pack === "restored" ? "戻りました。" : "変わりました。"}
            {open && !busy && !owner && (nickname ? "内容を確認してからお申し込みください。" : "内容を確認して「参加して待機」を押してください。")}
          </p>}
        </>}
        {(waiting || opening) && <p className="font-bold text-pine">{waiting || opening}</p>}
      </div>
      {canShow && <>
        {nickname ? <p className="mt-4 break-all font-bold">{nickname} さん</p> :
          <label className="mt-4 block text-sm font-bold">ニックネーム
            <input ref={field} className={entryField} name="nickname" placeholder="例　たなか" autoComplete="off"
              onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }}
              readOnly={!!joining} onKeyDown={target.cancel} onInput={() => setError("")} aria-describedby="live-notice" />
          </label>}
        {exchange && <TeamChoice exchange={exchange} selected={team} disabled={!open || !!joining || busy}
          choose={next => { target.cancel(); setTeam(next); setLeg(undefined); }} />}
        {relay && <LegChoice exchange={exchange} team={team} leg={leg} disabled={!open || !!joining || busy}
          choose={next => { target.cancel(); setLeg(next); }} />}
        <p id="live-notice" className="mt-3 text-xs leading-5 text-ink-muted">
          {!nickname && "受付後は名前を変更できません。"}{cup ? <CupPolicy config={cup} /> : exchange ? <ExchangePolicy mode={exchange.mode} teamCount={exchange.teamCount} /> : guestNotice}
        </p>
        {(error || applicationError) && <p role="alert" className="mt-2 text-sm text-shu">{error || applicationError}</p>}
        <button className={entrySubmit} disabled={!open || busy || !!joining || !!exchange &&
          (!team || exchange.counts[team] >= exchange.teamSize || relay && (!leg || !exchange.occupied || exchange.occupied[team].includes(leg)))}
          aria-describedby="live-notice" {...target.bind}>
          {joining ? "確認中…" : actionLabel}
        </button>
        <p className="mt-3 text-xs leading-5 text-ink-muted">{relay
          ? "参加は1人1区間です。打順と所属を確認してお申し込みください。試合が始まると変更できません。"
          : cup ? "全員がそろったら名簿を確認してください。初戦の相手はそのあとに決まります。"
          : exchange
          ? "参加は1人1チームです。全員がそろったら名簿を確認してください。主催者の合図で一斉に始まります。"
          : "受付後に席が決まります。スタート時に準備OKの人が参加できます。"}</p>
      </>}
      {owner ? directorOnly :
        <>
          {leaving && joining && <p className="mt-4 text-sm text-shu" role="alert">待機が取り消されていない場合があります。もう一度押すと全体練習に戻ります。</p>}
          <Back home={home || !!joining} onClick={back} />
        </>}
    </form>
  </div>;
}
