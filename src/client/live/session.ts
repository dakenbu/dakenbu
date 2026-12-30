import {
  LIVE_GRACE, LIVE_RETENTION, type LiveGame, type LiveHistory, type LiveReceipt, type LiveResult, type LiveServerMessage, type LiveView,
} from "../../shared/room-live";
import { FIXED_WATCH_WINDOW, type FixedRelayView } from "../../shared/fixed-relay-live";
import type { RoomClock } from "./clock";
import { FixedRelayAttempt, type FixedCheck } from "./fixed-relay-session";
import type { CupCommand } from "../../shared/cup";
import { exchangeTeams, type ExchangeCommand, type ExchangeNotice, type ExchangeTeam } from "../../shared/exchange";
import { relayTiming, type RelayNotice, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { computeScoreMetrics } from "../../shared/scoring";
import { LOBBY_BLOCKERS, type Admission } from "../../shared/temporary-entry";
import type { KeyInputResult } from "../../shared/typing-engine";
import type { WordItem } from "../../shared/types";
import type { ScheduledStart, TypingRunSummary } from "../components/TypingGame";
import { api, ApiError } from "../lib/api";
import { storeMember } from "../lib/room-member";
import { soundEngine } from "../lib/sound";
import { LiveConnection, randomLiveId, type LinkState, type Snapshot } from "./connection";
import { currentExchangeNotice, loadExchangePrompt, lobbyCapacity } from "./exchange";
import { dismissals, noticeKey } from "./relay-notice";
import { RelayObservation } from "./relay-commentary";

interface Run extends ScheduledStart {
  id: string;
  submitBy: number;
  words: WordItem[];
  title: string;
  prompt?: Awaited<ReturnType<typeof loadExchangePrompt>>;
  relayGame?: LiveGame;
}

export interface Attempt {
  id: string;
  outcome: LiveReceipt | "checking" | "withdrawing" | "missed" | "late" | "unconfirmed";
  number?: number;
  expiresAt?: number;
  confirmedUntil?: number;
  score?: number;
  correctKeys?: number;
}

// A start accepted in the last millisecond can reach this page after the
// scheduled close. Hide the old standings until we learn what happened.
function needsDeadlineCheck(view: LiveView, now: number, clock: RoomClock) {
  if (view.temporary?.closesAt === undefined) return false;
  if (view.round?.kind !== "lobby") return now >= view.temporary.closesAt;
  // The fixed relay accepts starts through the last millisecond. A fast
  // midpoint estimate can hide the start button even after a fresh reply.
  if (view.round.exchange?.wordsPerLeg) return clock.lowerBound() >= view.round.expiresAt + 1;
  // The host's return deadline can end a match before the (inclusive)
  // start deadline. Wait for a fresh view to show any results again.
  return now > view.round.expiresAt || ((!!view.round.cup || !!view.series) && view.temporary.closesAt < view.round.expiresAt &&
    now >= view.temporary.closesAt);
}

function withoutStandings(view: LiveView): LiveView {
  return { ...view, result: undefined, cup: undefined, series: undefined, temporary: { ...view.temporary!, best: undefined, hasHistory: false },
    ...(view.fixedRelay && { fixedRelay: { ...view.fixedRelay, watch: undefined, result: undefined } }),
    ...(view.relay && { relay: { ...view.relay, watch: undefined } }) };
}

function fixedWaiting(relay?: FixedRelayView) {
  return relay?.me?.phase === "waiting" ? relay.me : undefined;
}

// The waiting seat belongs to the relay. Once the countdown starts only
// the locked game seat can send a withdrawal, samples and a submission.
function waitingSeat(relay?: RelayView) {
  if (relay?.me && relay.me.leg > relay.leg && !relay.me.absent) return relay.me;
}

function resolvedHostIssue(view: LiveView | undefined, issue: string) {
  const lobby = view?.round;
  if (!view?.temporary || !view.owner || lobby?.kind !== "lobby") return false;
  switch (issue) {
    case LOBBY_BLOCKERS.elsewhere: return lobby.seat !== "elsewhere";
    case LOBBY_BLOCKERS.preparing: return lobby.seat !== "here" || lobby.ready;
    case LOBBY_BLOCKERS.tooFew: return lobby.readyCount >= 2;
    case LOBBY_BLOCKERS.occupied: return lobby.count === 0;
    default: return false;
  }
}

// A receipt alone is not proof that the player saw the standings. Once the
// result arrives, remember its deadline even if a countdown hides it. Never
// redisplay that confirmed record under a different round's standings.
function updateRecord(record: Attempt | undefined, { round, result, relay }: LiveView): Attempt | undefined {
  // A temporary submission has no local score, but its receipt can still
  // arrive through the live state after the HTTP response was lost.
  if (!record || record.outcome === "missed" || record.outcome === "withdrawn") return record;
  if (result?.id === record.id) {
    const outcome = result.receipt ?? "late";
    const confirmed = outcome === "accepted" || outcome === "empty";
    return { ...record, outcome, confirmedUntil: confirmed ? result.revealedAt + LIVE_RETENTION : undefined };
  }
  if (result && record.confirmedUntil !== undefined) return undefined;
  if (round?.kind === "game" && round.id === record.id) {
    return round.receipt ? { ...record, outcome: round.receipt } : record;
  }
  // The three-second handoff is shorter than the submission window.
  // A changed game id does not settle an upload from the previous leg.
  if (relay?.me && record.number === relay.me.leg && record.outcome === "checking") return record;
  // If the reveal is hidden on reconnect, its own receipt will be
  // displayed when the page is validated. Never carry a pending leave.
  if (record.outcome === "withdrawing") return undefined;
  return record.outcome === "checking" ? { ...record, outcome: "unconfirmed" } : record;
}

function expiredRecord(record: Attempt | undefined, roomTime: number, localTime: number) {
  return record && ((record.expiresAt !== undefined && localTime >= record.expiresAt) ||
    (record.confirmedUntil !== undefined && roomTime >= record.confirmedUntil));
}

interface Screen {
  status: LinkState;
  view?: LiveView;
  result?: LiveResult;
  historyRevision?: string;
  run?: Run;
  paused: boolean;
  busy: boolean;
  joining?: string;
  cancellingSeat?: boolean;
  joinIssue?: boolean;
  missedStart?: boolean;
  missedExchange?: boolean;
  missedCup?: boolean;
  exchangeNotice?: ExchangeNotice;
  fixedPlay?: FixedRelayAttempt;
  fixedCheck?: FixedCheck;
  fixedWatch?: FixedRelayView["watch"];
  fixedCancelled?: boolean;
  relayBoard?: RelayScoreboard;
  relayNotice?: RelayNotice;
  relaySwitch?: { id: string; team: ExchangeTeam; version: number; deadline: number };
  moved?: boolean;
  issue?: string;
  attempt?: Attempt;
  previous?: Attempt;
  hidden?: boolean;
  checkDelayed?: boolean;
}

// One instance per mounted room page. The tab secret, locked schedule and any
// unsent submission deliberately have no storage or cross-tab fallback.
export class LiveSession {
  private screen: Screen = { status: "connecting", paused: false, busy: false };
  private listeners = new Set<() => void>();
  private link: LiveConnection;
  private pack?: Extract<LiveServerMessage, { type: "pack" }>;
  private order?: Extract<LiveServerMessage, { type: "order" }>;
  private entry?: { nickname: string; key: string };
  private requestedSeat?: string;
  private checkJoin = false;
  private seatDeadline = Infinity;
  private transferring = false;
  private leaving?: { id: string; seatVersion: number; missed?: true };
  private leaveSent = false;
  private readySent = false;
  private loadingPrompt = false;
  private exchangePrompt?: Run["prompt"];
  private lastSnapshotAt = 0;
  private lastFixedSample = 0;
  private retentionTime = 0;
  private stopped = false;
  private seq = 0;
  private correct = 0;
  private misses = 0;
  private started = false;
  private nextProgress = 0;
  private samples: { second: number; correctKeys: number; missKeys: number }[] = [];
  private nextStatus = 0;
  private refreshing?: AbortController;
  private needsValidation = false;
  private resumeCheck?: string;
  private visibilityEpoch = 0;
  private identity = 0;
  private observation = new RelayObservation();
  private watchTimer?: number;
  private watchTime = 0;
  private nextFixedCheck = 0;

  constructor(slug: string, temporary = false) {
    this.link = new LiveConnection(slug, (status, missedStart, fixedCancelled) => {
      if (status !== "online") {
        this.readySent = this.leaveSent = false;
        if (this.screen.joining) this.checkJoin = true;
      } else this.screen.fixedPlay?.reconnected();
      if (status === "deleted" || status === "missing" || status === "entry" || status === "signed-out") {
        this.phrase?.disconnect(true);
        this.cancelRefresh();
        this.identity++;
        this.pack = this.order = undefined;
        this.entry = undefined;
        this.requestedSeat = this.leaving = undefined;
        this.lastSnapshotAt = this.lastFixedSample = 0;
        return this.patch({ status, view: undefined, result: undefined, run: undefined, attempt: undefined, previous: undefined,
          historyRevision: undefined, issue: undefined, paused: false, joining: undefined, moved: false, missedStart,
          fixedPlay: undefined, fixedCheck: undefined, fixedCancelled,
          missedCup: !!missedStart && !!this.screen.view?.round?.cup,
          missedExchange: !!missedStart && !!this.screen.view?.round?.exchange });
      }
      if (temporary && status !== "online") {
        this.hideTemporaryResults();
        // connect() invalidates the old socket before receiving any more
        // messages. A handshake requested after returning is fresh too.
        if (status === "connecting" && !document.hidden) this.needsValidation = false;
      }
      this.patch({ status });
    }, msg => this.message(msg), temporary);
  }

  openingStartMs(serverMs: number) {
    const clock = this.link?.clock;
    return clock?.ready ? clock.latestLocal(serverMs) : undefined;
  }

  private get relayPrepared() {
    const { view, paused, joining } = this.screen;
    return !!view?.relay && !paused && !joining && this.link.clock.ready &&
      !!this.exchangePrompt && this.leaving?.id !== view.relay.id;
  }
  get waitingReady() {
    return this.relayPrepared && this.pack?.id === this.screen.view?.relay?.id;
  }
  get canShowWaitingNotice() {
    const room = this.screen.view?.temporary;
    // The spectator cutoff can precede the handoff. Keep the room deadlines.
    return room && this.waitingReady && this.watchTime < Math.min(room.closesAt ?? Infinity, room.expiresAt);
  }
  get relayCountdownReady() {
    const { view } = this.screen;
    // At handoff the waiting pack is discarded before the leg pack arrives.
    return view?.relay && view.relay.leg > 1
      ? this.relayPrepared && this.leaving?.id !== view.round?.id : this.waitingReady;
  }
  get phrase() { return this.link.phrase; }
  get canReload() { return this.link.access?.canReload ?? true; }
  get hasHostKey() { return !!this.link.access?.proof.host; }
  get linkFirst() { return this.link.access?.linkFirst === true; }
  get entryRoute() { return this.link.access?.route ?? "link"; }
  get invitation() {
    const access = this.link.access!;
    return {
      id: this.link.slug, guest: access.proof.guest,
      enter: (data: Admission, at: number) => {
        if (this.stopped || this.screen.status !== "entry" || data.id !== this.link.slug) return;
        access.grant(data, "passcode", at);
        this.reconnect();
      },
    };
  }

  backToPasscode = () => {
    const { view, joining } = this.screen;
    if (this.entryRoute !== "passcode" || view?.owner || view?.nickname || joining) return;
    this.link.access?.resetEntry();
    this.link.end("entry");
  };

  private cancelRefresh() {
    this.refreshing?.abort();
    this.refreshing = undefined;
  }

  private hideTemporaryResults(validate = false) {
    if (!this.link.access) return;
    this.visibilityEpoch++;
    this.cancelRefresh();
    this.nextStatus = 0;
    this.resumeCheck = undefined;
    if (validate) this.needsValidation = true;
    const { view } = this.screen;
    if (!view?.temporary) return;
    this.patch({
      hidden: true, checkDelayed: false, result: undefined, previous: undefined,
      view: withoutStandings(view),
    });
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  snapshot = () => this.screen;
  now = () => {
    const clock = this.link.clock;
    return this.screen.view?.relay || this.screen.view?.fixedRelay ? Math.max(clock.now(), clock.lowerBound()) : clock.now();
  };

  private patch(changes: Partial<Screen>) {
    this.screen = { ...this.screen, ...changes };
    this.observeRelay();
    this.screen.exchangeNotice = this.exchangeNotice();
    // Hosts can operate the room and apply at the same time. Keep each
    // message beside the action that produced it, including after a retry.
    if ("issue" in changes) this.screen.joinIssue = !!changes.joinIssue;
    this.screen.cancellingSeat = !!this.leaving && !!this.screen.view?.temporary && this.screen.view.round?.kind === "lobby";
    // Either the status refresh or the refusal can arrive first.
    if (this.screen.issue && resolvedHostIssue(this.screen.view, this.screen.issue)) this.screen.issue = undefined;
    // The team selector already reports a full side from the live counters.
    // Do not repeat a stale rejection when the player changes sides or a seat opens.
    const round = this.screen.view?.round;
    if (round?.kind === "lobby" && (round.exchange || round.cup) && round.count < lobbyCapacity(round) &&
        this.screen.joinIssue && this.screen.issue?.includes("満員")) this.screen.issue = undefined;
    if (this.screen.view?.temporary && (changes.view || "joining" in changes)) {
      this.link.access?.recordApplication(!!this.screen.view.nickname || !!this.screen.joining);
    }
    this.listeners.forEach(notify => notify());
  }

  private relaySnapshot() {
    const { view, status, hidden } = this.screen;
    if (status !== "online" || hidden || document.hidden) {
      this.observation.clear();
      return;
    }
    if (view?.relay) {
      // Expire comparisons, commentary and viewing rights together. Keep
      // this conservative time separate from the typing and room clocks.
      // A better ping must never revive an expired comparison or old seat.
      this.watchTime = Math.max(this.watchTime, this.retentionTime, this.link.clock.upperBound());
    }
    return this.observation.update(view, this.watchTime, !!this.screen.run?.relayGame, !!this.screen.relaySwitch);
  }

  get fixedClockReady() { return this.link.clock.ready; }

  private observeFixed(relay: FixedRelayView) {
    const { status, hidden, paused, view } = this.screen;
    const { watch, me } = relay;
    const clock = this.link.clock;
    if (!view?.temporary || (!view.owner && !me) || me?.phase === "active" ||
        status !== "online" || hidden || document.hidden || !clock.ready) return;
    this.watchTime = Math.max(this.watchTime, this.retentionTime, clock.upperBound());
    // The final results have no next broadcast. Expire them and the open
    // personal records at the earliest possible close, even before "deleted".
    let deadline = Math.min(view.temporary.closesAt ?? Infinity, view.temporary.expiresAt);
    if (this.watchTime >= deadline) {
      this.screen.hidden = true;
      this.screen.view = withoutStandings(view);
      return;
    }
    if (watch && !relay.result && !paused) {
      const until = Math.min(watch.issuedAt + FIXED_WATCH_WINDOW, watch.expiresAt, relay.deadline);
      if (this.watchTime < until) {
        this.screen.fixedWatch = watch;
        deadline = Math.min(deadline, until);
      }
    }
    this.watchTimer = window.setTimeout(() => {
      this.watchTime = Math.max(this.watchTime, deadline);
      this.patch({});
    }, Math.max(0, Math.floor(clock.earliestLocal(deadline) - performance.now())));
  }

  private observeRelay() {
    window.clearTimeout(this.watchTimer);
    const { view, relaySwitch } = this.screen;
    this.screen.fixedWatch = undefined;
    if (view?.fixedRelay) return this.observeFixed(view.fixedRelay);
    if (relaySwitch) {
      // Only an acknowledged selection on a newer snapshot can expose the
      // new comparisons. A fresh connection uses the room's current choice.
      if (this.screen.status !== "online" || !view?.owner || view.relay?.id !== relaySwitch.id || view.relay.me ||
          (view.version > relaySwitch.version && view.relay.watch?.board.focus?.team === relaySwitch.team)) {
        this.screen.relaySwitch = undefined;
      }
    }
    const board = this.screen.relayBoard = this.relaySnapshot();
    this.screen.relayNotice = this.observation.notice;
    if (!view?.relay || !view.temporary) return;
    if (!board) {
      this.screen.view = withoutStandings(view);
      this.screen.historyRevision = undefined;
      return;
    }
    this.screen.historyRevision = view.relay.id + "/" + view.relay.watch!.results.length;
    const seat = waitingSeat(view.relay);
    const cutoff = seat ? relayTiming(view.relay.firstStartsAt, seat.leg).countdownAt : Infinity;
    const deadline = Math.min(cutoff, this.observation.deadline(view.relay),
      view.temporary.closesAt ?? Infinity, view.temporary.expiresAt);
    if (Number.isFinite(deadline) && deadline > this.watchTime) {
      // Never wait for another message or the next periodic tick.
      // Round towards safety at the timer's millisecond resolution.
      const remaining = this.link.clock.earliestLocal(deadline) - performance.now();
      this.watchTimer = window.setTimeout(() => {
        this.watchTime = Math.max(this.watchTime, deadline);
        this.patch({});
      }, Math.max(0, Math.floor(remaining)));
    }
  }

  private exchangeNotice() {
    const { view, status, hidden } = this.screen;
    if (view?.temporary && !hidden && status === "online") return currentExchangeNotice(view, this.retentionTime);
  }

  mount = () => {
    this.stopped = false;
    const unmountPhrase = this.phrase?.mount();
    void this.link.connect();
    const timer = window.setInterval(() => this.tick(), 100);
    const pagehide = (event: PageTransitionEvent) => {
      if (!event.persisted && this.screen.status !== "host-active") this.link.access?.leavingPage();
      this.hideTemporaryResults(true);
      this.link.close();
    };
    const pageshow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (this.link.access && !this.link.access.restorePage()) {
        // Start clean when this tab discarded the admission or changed
        // identity in a newer document. Never copy the old roster over it.
        location.reload();
        return;
      }
      this.reconnect();
    };
    const logout = (event: StorageEvent) => {
      const view = this.screen.view;
      if (!this.link.access && event.key === "dakenbu_logout" && (view?.owner || view?.signedIn)) this.link.end("signed-out");
    };
    document.addEventListener("visibilitychange", this.visibility);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("pageshow", pageshow);
    window.addEventListener("storage", logout);
    return () => {
      this.stopped = true;
      unmountPhrase?.();
      this.cancelRefresh();
      window.clearInterval(timer);
      window.clearTimeout(this.watchTimer);
      this.observation.clear();
      document.removeEventListener("visibilitychange", this.visibility);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("pageshow", pageshow);
      window.removeEventListener("storage", logout);
      this.link.close();
      // Going back to the chooser (including browser Back) ends an
      // unsubmitted draft. Reloading the live page does not unmount it.
      // Back may also arrive before the first socket snapshot. React's
      // development effect check remounts this same session synchronously.
      if (this.link.access && !this.screen.view?.temporary?.hostingElsewhere) {
        queueMicrotask(() => { if (this.stopped) this.link.access?.discardDraft(); });
      }
    };
  };

  reconnect = () => {
    if (this.screen.status !== "host-active") void this.link.connect();
  };
  reconnectFromButton = () => {
    void this.link.connect(undefined, this.screen.status === "host-active");
  };
  markMissing = () => this.link.end("missing");

  private visibility = () => {
    if (this.link.access) {
      if (document.hidden) this.hideTemporaryResults(true);
      else if (this.screen.hidden && this.screen.view) void this.refresh();
    }
    const { round, relay, fixedRelay } = this.screen.view ?? {};
    const seat = waitingSeat(relay) ?? fixedWaiting(fixedRelay);
    const match = relay ?? fixedRelay;
    if (!document.hidden || this.screen.paused) return;
    if (round?.kind === "lobby" && round.seat === "here") {
      this.readySent = false;
      this.patch({ paused: true });
      // A relay can start while this packet is in flight. The same
      // selected waiting seat must still become unavailable then.
      this.link.send({ type: "away", id: round.id, ...(round.exchange?.mode === "relay" && { seatVersion: round.seatVersion }) });
    } else if (match && seat?.seat === "here") {
      this.readySent = false;
      this.patch({ paused: true });
      this.link.send({ type: "away", id: match.id, seatVersion: seat.seatVersion });
    }
  };

  resume = () => {
    this.patch({ paused: false, issue: undefined });
    this.readySent = false;
    this.prepare();
  };

  private prepare() {
    const { view, status, paused } = this.screen;
    const lobby = view?.round;
    const fixed = view?.fixedRelay;
    if (fixed?.me?.phase === "active") {
      this.armFixed(fixed);
      return;
    }
    const seat = waitingSeat(view?.relay) ?? fixedWaiting(fixed);
    const id = seat ? (fixed ?? view?.relay)?.id : lobby?.kind === "lobby" && !view?.temporary?.hostingElsewhere ? lobby.id : undefined;
    // A fixed relay never sends the pack or the next runner's order to a waiting page.
    const fixedOrder = !!fixed || !!lobby?.exchange?.wordsPerLeg;
    const target = seat ?? (lobby?.kind === "lobby" ? lobby : undefined);
    if (!id || status !== "online" || paused || target?.seat !== "here" || this.leaving?.id === id ||
        this.readySent || (!fixedOrder && this.pack?.id !== id) || !this.link.clock.ready) return;
    if (document.hidden) return this.visibility();
    if (seat && ((!fixed && !this.screen.relayBoard) || this.screen.hidden)) return;
    if ((seat || lobby?.exchange || lobby?.cup) && !this.exchangePrompt) {
      if (!this.loadingPrompt) void this.prepareExchange(id);
      return;
    }
    if (!target.ready) this.readySent = this.link.send({ type: "ready", id,
      ...((seat || lobby?.exchange?.mode === "relay") && { seatVersion: target.seatVersion }) });
  }

  // Load before reporting ready. Never suspend or replace the native input
  // during the start signal, including on a slow connection.
  private async prepareExchange(id: string) {
    this.loadingPrompt = true;
    try {
      this.exchangePrompt = await loadExchangePrompt(!!this.screen.view?.round?.cup);
    } catch {
      const { round: lobby, relay, fixedRelay } = this.screen.view ?? {};
      if (!this.stopped && ((lobby?.kind === "lobby" && lobby.id === id && lobby.seat === "here" && (lobby.exchange || lobby.cup)) ||
          (fixedRelay?.id === id && fixedRelay.me?.seat === "here") ||
          (relay?.id === id && waitingSeat(relay)?.seat === "here"))) {
        this.patch({ paused: true, issue: "入力欄を読み込めませんでした。「待機に戻る」で再試行し、直らない場合は開始前にページを再読み込みしてください。" });
      }
      return;
    } finally {
      this.loadingPrompt = false;
    }
    if (!this.stopped) {
      this.prepare();
      if (this.waitingReady) this.patch({});
    }
  }

  private checkFixedReceipt() {
    const { fixedCheck, status, hidden } = this.screen;
    if (fixedCheck?.status !== "checking" || status !== "online" || hidden || document.hidden) return;
    const now = performance.now();
    if (now >= this.nextFixedCheck && this.link.send(fixedCheck.request)) this.nextFixedCheck = now + 2000;
  }

  private armFixed(match: FixedRelayView) {
    const { me } = match;
    const { fixedPlay, hidden, status } = this.screen;
    if (!me?.turn || me.seat !== "here" || status !== "online" || hidden) return;
    if (fixedPlay) return fixedPlay.tick();
    // This seat was already admitted. On a missed cue the authenticated
    // state itself supplies a safe lower bound, even before the first pong.
    if (!Number.isFinite(this.link.clock.lowerBound())) return;
    if (!this.exchangePrompt) {
      if (!this.loadingPrompt) void this.prepareExchange(match.id);
      return;
    }
    const play: FixedRelayAttempt = new FixedRelayAttempt(match, me, this.exchangePrompt, this.link.clock, message => {
      const { view, status, fixedPlay } = this.screen;
      if (status !== "online" || fixedPlay !== play || !view?.fixedRelay || !play.matches(view.fixedRelay)) return false;
      return this.link.send(message);
    }, () => this.patch({}));
    this.patch({ fixedPlay: play, paused: false, issue: undefined });
  }

  // HTTP can deliver a newer snapshot before the WebSocket delivers the pack
  // or order. Recheck immediately on each independent prerequisite.
  private synchronize() {
    const round = this.screen.view?.round;
    if (round?.kind === "game" && round.canPlay) this.lock(round);
    else this.prepare();
  }

  private message(msg: LiveServerMessage) {
    switch (msg.type) {
      case "pack":
      case "order": {
        const view = this.screen.view;
        const preparation = msg.type === "pack" && view?.relay?.id === msg.id && waitingSeat(view.relay)?.seat === "here";
        if (view && view.round?.id !== msg.id && !preparation && msg.version <= view.version) return;
        if (msg.type === "pack") this.pack = msg;
        else this.order = msg;
        this.synchronize();
        if (preparation && this.waitingReady) this.patch({});
        break;
      }
      case "fixed-receipt":
      case "fixed-missing": {
        if (this.screen.view?.fixedRelay?.id !== msg.id) break;
        if (msg.type === "fixed-receipt") this.screen.fixedPlay?.receipt(msg.receipt);
        const check = this.screen.fixedCheck;
        const leg = msg.type === "fixed-receipt" ? msg.receipt.leg : msg.leg;
        const key = msg.type === "fixed-receipt" ? msg.receipt.id : msg.submission;
        if (check?.status === "checking" && check.request.leg === leg && check.request.submission === key) {
          this.patch({ fixedCheck: { ...check, status: msg.type === "fixed-missing" ? "missing" :
            msg.receipt.accepted ? "accepted" : "rejected" } });
        }
        break;
      }
      case "state": this.receive(msg, "socket"); break;
      case "pong":
        // Reschedule the local audience cutoff when the room clock moves.
        if (this.screen.view?.relay?.watch || this.screen.view?.fixedRelay) this.patch({});
        this.synchronize();
        break;
      case "error": {
        const view = this.screen.view;
        const round = view?.round;
        const seat = waitingSeat(view?.relay);
        if (view?.relay && seat && (msg.op === "ready" || msg.op === "transfer") &&
            (msg.id === view.relay.id || msg.id === round?.id) && msg.phase === "game") {
          if (msg.op === "ready" && seat.seat === "here" && !seat.ready) {
            this.readySent = false;
            this.patch({ paused: true, issue: msg.message });
          } else if (msg.op === "transfer" && this.screen.joining === view.relay.id && seat.seat === "elsewhere") {
            this.patch({ issue: msg.message, joining: undefined });
          }
          return;
        }
        if (!view || !round || msg.id !== round.id || msg.phase !== round.kind) return;
        // A state for the new pack already settled the old request. Keep
        // the change notice, and never cancel a retry on the new pack.
        if (msg.requestedId && msg.requestedId !== this.screen.joining) return;
        const application = msg.op === "join" || msg.op === "transfer";
        if (application && this.screen.joining && this.transferring !== (msg.op === "transfer")) return;
        if (msg.version < view.version) {
          // HTTP can overtake this rejection. Settle the request but
          // don't overwrite a more recent availability or seat notice.
          if (application && this.screen.joining === round.id) this.patch({ joining: undefined });
          return;
        }
        if (msg.op === "join" && round.kind === "lobby" && round.seat) return;
        if (msg.op === "leave" && (round.kind === "lobby" ? round.seat !== "here" :
            this.screen.attempt?.id === round.id || !round.canPlay || this.now() >= round.endsAt)) return;
        if (msg.op === "ready") {
          if (round.kind !== "lobby" || round.seat !== "here" || round.ready || this.screen.paused) return;
          this.readySent = false;
        }
        this.patch({ issue: msg.message, joinIssue: msg.op === "join", ...(application && { joining: undefined }) });
        break;
      }
      case "total": {
        const view = this.screen.view;
        const game = view?.round;
        if (view && game?.kind === "game" && !game.exchange && !game.cup && msg.id === game.id && msg.at >= this.lastSnapshotAt &&
            game.total !== undefined && msg.total > game.total) {
          this.patch({ view: { ...view, round: { ...game, total: msg.total } } });
        }
        break;
      }
    }
  }

  private receive(snapshot: Snapshot & { check?: string; supportsPhraseReveal?: true }, source: "socket" | "status" | "action") {
    let { view } = snapshot;
    const { now } = snapshot;
    const check = source === "socket" ? snapshot.check : undefined;
    const old = this.screen.view;
    if (this.stopped || ["entry", "missing", "deleted", "signed-out"].includes(this.screen.status)) return;
    if (!Number.isSafeInteger(view.version) || view.version < 0 || !Number.isSafeInteger(now) || now < 0) {
      this.phrase?.observe(snapshot, source === "socket", "unknown");
      return "stale";
    }
    // A progress update between a broadcast and a status reply can share
    // both their room version and timestamp. Keep its order even while hidden.
    const sample = view.fixedRelay?.watch?.sampleVersion;
    const equal = old && old.version === view.version && now === this.lastSnapshotAt;
    const stale = old && (old.version > view.version || (old.version === view.version && now < this.lastSnapshotAt) ||
      (equal && sample !== undefined && sample < this.lastFixedSample));
    // The session's resumeCheck cannot authorize a reveal. HostPhrase checks
    // its own nonce before reporting a fresh confirmation to the session.
    const checked = this.phrase?.observe(snapshot, source === "socket", stale ? "stale" : equal ? "equal" : "new");
    if (stale) return "stale";
    if (!this.link.access && ((old?.owner && !view.owner) || (old?.signedIn && !view.signedIn))) {
      return this.link.end("signed-out");
    }
    // The server may have expired the host socket before the browser gets
    // its close event. Only a fresh socket handshake can settle the role.
    if (this.link.access && old?.owner && !view.owner && source !== "socket") {
      if (this.screen.status === "online") this.reconnect();
      return;
    }
    this.lastSnapshotAt = now;
    this.lastFixedSample = sample ?? 0;
    const local = performance.now();
    this.link.clock.estimate(now, local);
    // Never revive expired standings when a delayed state arrives with a
    // newer version, even if a clock recalibration moved slightly backwards.
    this.retentionTime = Math.max(this.retentionTime, now, this.now());
    if (view.temporary && this.retentionTime >= view.temporary.expiresAt) return this.link.end("deleted");
    if (view.fixedRelay) {
      const { me, watch, id, result } = view.fixedRelay;
      if (!view.temporary || (!view.owner && !me)) view = { ...view, fixedRelay: undefined };
      else {
        if (old?.fixedRelay && old.fixedRelay.id !== id) return "stale";
        if (me?.phase === "active" || result || (watch && watch.issuedAt > now)) view.fixedRelay.watch = undefined;
        if (me && (me.seat !== "here" || me.phase !== "active")) me.turn = undefined;
        if (!result || result.status === "void" || (me && me.seat !== "here")) view.temporary.hasHistory = false;
      }
    } else if (view.series || view.round?.exchange?.mode === "series" || view.result?.exchange?.mode === "series") {
      // Once the first game starts there is no public lobby. Even while
      // rejoining, only the original lineup and director can see scores.
      const initial = view.round?.kind === "lobby" && view.round.number === 1;
      if (!view.temporary || !view.series || (!view.owner && !view.series.me) || initial) {
        view = view.temporary ? withoutStandings(view) : { ...view, result: undefined, series: undefined };
        if (!initial) view = { ...view, round: null };
      } else {
        if (view.result && ((!view.owner && !view.result.participant) || now < view.result.revealedAt ||
            view.result.number !== view.series.rounds.length || view.round?.kind === "game")) {
          view = { ...view, result: undefined };
        }
        if (view.series?.awards && (view.round || view.series.cancelled || view.series.rounds.length !== 3 ||
            !view.series.outcome || !view.result || (!view.owner && !view.result.participant))) {
          view = { ...view, series: { ...view.series, awards: undefined } };
        }
      }
    } else if (view.cup || view.round?.cup) {
      // A place in the original draw authorizes the bracket, never another
      // round's ranking. Only the current host sees every score sheet.
      if (!view.temporary || (!view.owner && !view.cup?.me)) {
        const initial = view.round?.kind === "lobby" && view.round.number === 1;
        view = view.temporary ? withoutStandings(view) : { ...view, result: undefined, cup: undefined };
        // Keep initial registration available. Later rounds are private:
        // fall back to the closed-entry screen if a frame lacks authority.
        if (!initial) view = { ...view, round: null };
      } else if (view.result && ((!view.owner && !view.result.participant) ||
          now < view.result.revealedAt || this.retentionTime >= view.result.revealedAt + LIVE_RETENTION)) {
        view = { ...view, result: undefined };
      }
    } else if (view.relay || view.round?.exchange?.mode === "relay") {
      // Relay standings and personal tables have separate audiences.
      view = { ...view, result: undefined };
      if (!view.temporary || (!view.owner && !view.relay?.me)) view.relay = undefined;
      if (view.temporary && !view.relay) view = withoutStandings(view);
    } else if (view.result?.exchange) {
      if (!view.temporary || (!view.owner && !view.result.participant) || view.round || now < view.result.revealedAt) {
        view = view.temporary ? withoutStandings(view) : { ...view, result: undefined };
      }
    } else if (view.result && this.retentionTime >= view.result.revealedAt + LIVE_RETENTION) {
      view = { ...view, result: undefined };
    }
    const changes: Partial<Screen> = {};
    if (view.temporary) {
      this.link.access?.limit(view.temporary.expiresAt, now);
      // An ordinary queued update can predate this return. A matching
      // check, like the HTTP snapshot, was requested after it.
      if (document.hidden) this.needsValidation = true;
      else if (source === "status" || checked || (check && check === this.resumeCheck)) this.needsValidation = false;
      changes.hidden = this.needsValidation || this.screen.status !== "online" || needsDeadlineCheck(view, this.retentionTime, this.link.clock);
      if (!changes.hidden) {
        this.resumeCheck = undefined;
        changes.checkDelayed = false;
      }
      changes.result = undefined;
      if (changes.hidden) view = withoutStandings(view);
    }
    const { round, result, relay, fixedRelay } = view;
    const { fixedPlay: play, fixedCheck } = this.screen;
    const finished = fixedRelay?.me?.phase === "done" && fixedRelay.me.seat === "here" ? fixedRelay.me : undefined;
    if (fixedRelay?.me?.phase === "done") changes.paused = false;
    if (fixedCheck && (!finished || fixedCheck.request.id !== fixedRelay?.id ||
        finished.seatVersion !== fixedCheck.seatVersion || finished.team !== fixedCheck.team ||
        finished.leg !== fixedCheck.request.leg)) changes.fixedCheck = undefined;
    if (play && (!fixedRelay?.me?.turn || !play.matches(fixedRelay))) {
      if (finished && fixedRelay && play.matches(fixedRelay)) changes.fixedCheck = play.pendingCheck();
      changes.fixedPlay = undefined;
    }
    const waiting = waitingSeat(relay) ?? fixedWaiting(fixedRelay);
    const oldSeat = waitingSeat(old?.relay) ?? fixedWaiting(old?.fixedRelay);
    // A duplicate may have missed the initial broadcast. Ask again as
    // soon as its seat is known, before the transfer button is rendered.
    if (relay && waiting?.seat === "elsewhere" && !view.temporary?.hostingElsewhere &&
        (oldSeat?.seat !== "elsewhere" || old?.relay?.id !== relay.id || oldSeat.seatVersion !== waiting.seatVersion)) {
      this.checkDismissal(relay, relay.me!);
    }
    const waitingHere = waiting?.seat === "here";
    const moving = !!waiting && this.transferring && this.screen.joining === (relay ?? fixedRelay)?.id;
    if (view.temporary) {
      changes.missedStart = view.temporary.missedStart;
      changes.moved = round?.kind === "lobby" && round.seat === "elsewhere" &&
        old?.round?.kind === "lobby" && old.round.id === round.id && (old.round.seat === "here" || this.screen.moved);
    }
    if (moving && this.screen.joining) {
      if (waitingHere || (this.checkJoin && source === "socket")) {
        this.checkJoin = false;
        changes.joining = undefined;
        if (!waitingHere) changes.issue = "このタブには移せませんでした。もう一度お試しください。";
      }
    } else if (this.screen.joining && (round?.kind !== "lobby" || round.id !== this.screen.joining ||
        round.seat === "here" || (round.seat === "elsewhere" && !this.transferring) || (this.checkJoin && source === "socket"))) {
      // A state without our seat can predate the send. Only a fresh
      // handshake (which replaces the old socket) proves non-delivery.
      changes.joining = undefined;
      this.checkJoin = false;
      if (this.transferring && round?.kind === "lobby" && round.seat === "elsewhere" && round.id === this.screen.joining) {
        changes.issue = "このタブには移せませんでした。もう一度お試しください。";
      }
      if (round?.kind === "lobby" && !round.seat && round.id === this.screen.joining) {
        changes.joinIssue = !this.transferring;
        // A release notice may refer to an older seat or one accepted
        // and lost during this very outage. Only the current seat is known.
        changes.issue = round.count >= lobbyCapacity(round) ? "今回は満員です。" : view.temporary?.seatNotice
          ? "現在は待機していません。参加するにはもう一度お申し込みください。"
          : "待機は受け付けられていません。募集内容を確認して、もう一度お申し込みください。";
      }
    }
    if (round?.kind === "game" && !round.exchange && !round.cup && old?.round?.kind === "game" && round.id === old.round.id &&
        round.total !== undefined && old.round.total !== undefined) round.total = Math.max(round.total, old.round.total);
    changes.view = view;
    // Closing recruitment or expiring the public reveal does not change
    // the saved rounds, nor should it reset the reader's current page.
    if (result && (result.saveHistory || view.temporary)) changes.historyRevision = result.id;
    const fixedCancel = fixedRelay && fixedRelay.me?.seat === "here" && this.leaving?.id === fixedRelay.id &&
      this.leaving.seatVersion === fixedRelay.me.seatVersion;
    const cancellingBeforeStart = (relay || fixedRelay) && waitingHere && this.leaving?.id === (relay ?? fixedRelay)?.id &&
      old?.round?.kind === "lobby" && this.leaving?.seatVersion === waiting.seatVersion;
    if (!round || round.id !== this.leaving?.id || round.seatVersion !== this.leaving.seatVersion ||
        (round.kind === "lobby" ? round.seat !== "here" : !round.canPlay)) {
      if (this.leaving) changes.issue = undefined;
      this.leaving = undefined;
      this.leaveSent = false;
    }
    if (result && !changes.hidden) changes.result = result;
    else if (this.screen.result && !this.screen.result.exchange && this.retentionTime >= this.screen.result.revealedAt + LIVE_RETENTION) {
      changes.result = undefined;
    }
    if (round?.id !== old?.round?.id || round?.kind !== old?.round?.kind) {
      changes.issue = undefined;
      if (!waitingHere) changes.paused = false;
      this.nextStatus = 0;
    }
    if (waiting) {
      if (!waitingHere || waiting.ready || waiting.seatVersion !== oldSeat?.seatVersion) this.readySent = false;
      if (!waitingHere || oldSeat?.seat === "elsewhere") changes.paused = false;
      if (waitingHere && (waiting.ready || !oldSeat || oldSeat.seat !== "here")) changes.issue = undefined;
      if (cancellingBeforeStart) changes.paused = true;
    }
    if (view.temporary && old?.owner && !view.owner) {
      changes.issue = "進行は別のタブに移りました。";
    }
    if (view.temporary && round?.kind === "lobby" && old?.round?.kind === "lobby" && !round.seat) {
      if (old.round.seat === "here") changes.paused = false;
      if (old.round.seat === "elsewhere" && !changes.issue) changes.issue = undefined;
      if (old.round.count >= lobbyCapacity(old.round) && round.count < lobbyCapacity(round)) changes.issue = undefined;
      else if (!view.owner && old.round.count < lobbyCapacity(old.round) && round.count >= lobbyCapacity(round) &&
          !this.screen.issue?.includes("満員") && !changes.issue) changes.issue = undefined;
      if (this.screen.joining === old.round.id && round.id !== old.round.id &&
          old.round.number === round.number && !old.round.cup && !old.round.exchange && !changes.issue) {
        changes.joinIssue = true;
        changes.issue = "問題集が変わりました。内容を確認して、もう一度お申し込みください。";
      }
      if (old.round.cup && !round.cup) {
        changes.issue = "打鍵杯の募集を取りやめました。同じ部屋で全体練習をする方は、改めてお申し込みください。";
      }
      if (old.round.exchange && !round.exchange) {
        changes.issue = "交流戦の募集を取りやめました。同じ部屋で全体練習をする方は、改めてお申し込みください。";
      }
    }
    if (view.temporary && round?.kind === "lobby" && round.seat === "here" && !this.leaving &&
        (old?.round?.kind !== "lobby" || old.round.seat !== "here" || (!old.round.ready && round.ready))) changes.issue = undefined;
    const keep = (data: { id: string; version: number }) => data.version > view.version ||
      (data.id === round?.id && (round.kind === "lobby" ? round.seat === "here" : round.canPlay));
    if (this.pack && !keep(this.pack) && !(waitingHere && this.pack.id === relay?.id)) this.pack = undefined;
    if (this.order && !keep(this.order)) this.order = undefined;
    const run = this.screen.run;
    let attempt = this.screen.attempt;
    // A room state can advance the baton before TypingGame's last timer
    // callback. Keep exactly that keyboard and schedule through its finish.
    const finishing = run?.relayGame && this.started && relay?.me?.seat === "here" && !relay.me.absent &&
      relay.me.leg === run.relayGame.number && this.retentionTime >= run.relayGame.endsAt &&
      this.retentionTime < run.relayGame.endsAt + LIVE_GRACE;
    if (!finishing && (round?.kind !== "game" || !round.canPlay || run?.id !== round.id)) {
      changes.run = undefined;
      // A suspended page can receive the reveal before the game timer gets
      // another turn. Preserve the typed counts locally, never submit late.
      const prior = old?.round;
      if (!view.temporary && run && this.started && prior?.kind === "game" && prior.id === run.id && now >= prior.endsAt) {
        const remaining = prior.endsAt + LIVE_GRACE + LIVE_RETENTION - now;
        if (remaining > 0) {
          attempt = {
            id: run.id, number: prior.number, outcome: "late", correctKeys: this.correct,
            score: computeScoreMetrics(this.correct, this.misses).score, expiresAt: performance.now() + remaining,
          };
        }
      }
    }
    changes.attempt = updateRecord(attempt, view);
    changes.previous = updateRecord(this.screen.previous, view);
    if (expiredRecord(changes.attempt, this.retentionTime, local)) changes.attempt = undefined;
    if (expiredRecord(changes.previous, this.retentionTime, local)) changes.previous = undefined;
    this.patch(changes);
    if (round?.kind === "lobby") {
      if (round.seat !== "here" || round.ready) this.readySent = false;
      if (this.leaving?.id === round.id && round.seat === "here") {
        if (!this.leaveSent && this.screen.status === "online") {
          this.leaveSent = this.link.send({ type: "leave", ...this.leaving });
        }
        return;
      }
      if (this.requestedSeat && view.nickname && this.screen.status === "online") {
        if (this.requestedSeat === round.id && !round.seat) this.link.send({ type: "join", id: round.id });
        this.requestedSeat = undefined;
      }
      this.prepare();
    } else if (fixedRelay) {
      this.checkFixedReceipt();
      if (fixedCancel && fixedRelay.me?.phase === "active") {
        this.link.send({ type: "fixed-withdraw", id: fixedRelay.id, leg: fixedRelay.me.leg, reason: "withdrawn" });
      } else if (cancellingBeforeStart) {
        this.link.send({ type: "away", id: fixedRelay.id, seatVersion: waiting.seatVersion });
      } else this.prepare();
    } else if (relay && waitingHere) {
      if (cancellingBeforeStart) this.link.send({ type: "away", id: relay.id, seatVersion: waiting.seatVersion });
      else this.prepare();
    } else if (round) {
      if (this.leaving?.id === round.id && round.canPlay) {
        // Start won the race with a cancellation. Do not arm the keyboard,
        // even if the transport that carried the cancellation disappeared.
        this.skip(round.id, attempt?.id === round.id && attempt.outcome === "missed" ? "missed" : "withdrawn");
      } else this.lock(round);
    }
  }

  private lock(game: LiveGame) {
    if (!game.canPlay || this.leaving?.id === game.id || this.screen.run?.id === game.id || this.screen.attempt?.id === game.id ||
        !this.link.clock.ready || this.pack?.id !== game.id || this.order?.id !== game.id) return;
    // Midpoint estimates can run ahead of the room on a slow uplink.
    // Lock the same conservative start for both prompts and input.
    const startMs = this.link.clock.latestLocal(game.startsAt);
    if (performance.now() >= startMs || ((game.exchange || game.cup) && !this.exchangePrompt)) return this.skip(game.id);
    // The safer unlock time does not move the room's submission cutoff.
    // Freeze its estimate too, so a resync cannot extend this attempt.
    const submitBy = this.link.clock.local(game.endsAt + LIVE_GRACE);
    const prompts = this.pack.words;
    const words = this.order.order.map(index => prompts[index]);
    this.seq = this.correct = this.misses = 0;
    this.samples = [];
    this.started = false;
    this.nextProgress = startMs + 1000;
    this.patch({
      run: { id: game.id, title: game.title, words, startMs, submitBy, count: game.count, onMissed: () => this.skip(game.id),
        ...(game.exchange?.mode === "relay" && { relayGame: game }),
        prompt: game.exchange || game.cup ? this.exchangePrompt : undefined },
      previous: this.lastRecord(game.id), attempt: undefined, result: undefined, paused: false,
    });
  }

  private lastRecord(id: string) {
    const { attempt, previous } = this.screen;
    return attempt?.score !== undefined && attempt.id !== id ? attempt : previous;
  }

  // Locking the roster only starts the countdown. Someone whose tab misses
  // the signal never enters the typing phase and can still read their score.
  playing = (started: boolean) => {
    if (started) this.started = true;
    if (started && this.screen.previous) this.patch({ previous: undefined });
  };

  private tick() {
    this.phrase?.tick();
    const { view, result, run, attempt, previous, status } = this.screen;
    const now = this.now();
    const local = performance.now();
    if (status === "online" && this.screen.relaySwitch && local >= this.screen.relaySwitch.deadline) {
      this.reconnect();
      return;
    }
    // A connection can still answer heartbeats while a seat update is
    // missing. Recheck once. Only a matching seat can resume a cancellation.
    if (status === "online" && local >= this.seatDeadline &&
        ((this.screen.joining && !this.checkJoin) || this.screen.cancellingSeat)) {
      this.seatDeadline = Infinity;
      this.reconnect();
      return;
    }
    this.retentionTime = Math.max(this.retentionTime, now);
    if (view?.temporary && this.retentionTime >= view.temporary.expiresAt) return this.link.end("deleted");
    if (view?.temporary && !this.screen.hidden && needsDeadlineCheck(view, this.retentionTime, this.link.clock)) {
      this.hideTemporaryResults(false);
    }
    if (view?.temporary && status === "online" && this.screen.hidden && !document.hidden && now >= this.nextStatus) {
      void this.refresh();
    }
    const expired = result && !result.exchange && this.retentionTime >= result.revealedAt + LIVE_RETENTION;
    const removeAttempt = expiredRecord(attempt, this.retentionTime, local);
    const removePrevious = expiredRecord(previous, this.retentionTime, local);
    if (view?.relay && (this.relaySnapshot() !== this.screen.relayBoard || this.observation.notice !== this.screen.relayNotice)) {
      this.patch({});
    }
    if (expired || removeAttempt || removePrevious || this.exchangeNotice()?.id !== this.screen.exchangeNotice?.id) {
      this.patch({
        attempt: removeAttempt ? undefined : attempt,
        previous: removePrevious ? undefined : previous,
        ...(expired ? { result: undefined, view: view && { ...view, result: undefined } } : {}),
      });
    }
    if (view?.fixedRelay) {
      this.screen.fixedPlay?.tick();
      this.checkFixedReceipt();
      // Active matches publish every second, but the final state has no
      // successor. A pong or receipt alone cannot restore a lost result.
      if (!view.fixedRelay.result && !this.screen.hidden && status === "online" && !document.hidden &&
          now >= this.lastSnapshotAt + FIXED_WATCH_WINDOW && now >= this.nextStatus && !this.refreshing) {
        this.nextStatus = now + FIXED_WATCH_WINDOW;
        void this.refresh();
      }
      return;
    }
    const game = view?.round;
    if (game?.kind !== "game") return;
    const relay = game.exchange?.mode === "relay";
    // Use the same bound for opening and closing the sample window.
    // A fast midpoint must not discard a deliverable final second.
    const relayNow = relay ? this.link.clock.lowerBound(local) : now;
    if (relay && game.canPlay && !run && attempt?.id !== game.id &&
        local >= this.link.clock.latestLocal(game.startsAt) && relayNow < game.endsAt) {
      // A missing pack or order must never start a shortened leg, nor
      // generate idle samples for a game which never actually started.
      this.skip(game.id);
    }
    if (run?.relayGame && this.started && run.id === game.id && relayNow < game.endsAt) {
      this.captureSample(local - run.startMs);
      // The playing clock is locked for the entire leg. A skewed estimate
      // can finish a second before the server will accept its packet. Keep
      // that frozen sample until the server has reached the same second.
      const elapsed = relayNow - game.startsAt;
      let due = this.samples.length - 1;
      while (due >= 0 && this.samples[due].second * 1000 > elapsed) due--;
      if (due >= 0 && status === "online" &&
          this.link.send({ type: "relay-progress", id: game.id, ...this.samples[due] })) this.samples.splice(0, due + 1);
    }
    if (run && !game.exchange && !game.cup && run.count >= 3 && local >= this.nextProgress && now < game.endsAt) {
      this.nextProgress = local + 1000;
      this.link.send({ type: "progress", id: game.id, seq: ++this.seq, correctKeys: this.correct });
    }
    // Repair lost collection/reveal notifications over the authenticated HTTP
    // path. No alternate timer, play session or submission window is created.
    const watching = !game.participant && !view?.owner && !view?.relay && !view?.cup;
    const collecting = game.received !== undefined || game.exchange?.collecting || game.cup?.collecting ||
      view?.relay?.watch?.board.phase === "finalizing";
    const expected = watching && status === "online" ? game.endsAt + LIVE_GRACE + 1000 :
      game.revealAt ?? (collecting ? game.endsAt + LIVE_GRACE : game.endsAt);
    if (now >= expected + 100 && now >= this.nextStatus && !this.refreshing) {
      this.nextStatus = now + (now > game.endsAt + LIVE_GRACE + 2000 ? 10_000 : 1000);
      void this.refresh();
    }
  }

  private checkOnSocket() {
    if (!this.link.access || !this.screen.hidden || document.hidden || this.screen.status !== "online") return;
    if (this.resumeCheck) this.patch({ checkDelayed: true });
    this.resumeCheck ??= randomLiveId();
    this.link.send({ type: "ping", sent: performance.now(), check: this.resumeCheck });
  }

  private async refresh(retryStale = true) {
    if (this.refreshing || (this.link.access && (this.screen.status !== "online" || document.hidden))) return;
    if (this.link.access && this.screen.hidden) this.nextStatus = this.now() + 3000;
    const control = this.refreshing = new AbortController();
    const timer = window.setTimeout(() => {
      if (this.refreshing === control) {
        this.cancelRefresh();
        this.checkOnSocket();
      }
    }, 2500);
    const identity = this.identity;
    let retry = false;
    try {
      const snapshot = await this.link.post<Snapshot>("status", {}, control.signal);
      if (this.identity !== identity || control.signal.aborted || this.refreshing !== control) return;
      // A newer socket update can overtake the visibility check. Keep scores
      // hidden and repeat it once, then fall back to the regular interval.
      const outcome = this.receive(snapshot, "status");
      retry = outcome === "stale" && this.needsValidation && retryStale;
      if (outcome === "stale" && !retry) this.checkOnSocket();
    } catch {
      if (this.refreshing === control && !control.signal.aborted) this.checkOnSocket();
    }
    finally {
      window.clearTimeout(timer);
      if (this.refreshing === control) this.refreshing = undefined;
    }
    if (retry) void this.refresh(false);
  }

  private async task(fn: (signal: AbortSignal) => Promise<void>, cancelling = false) {
    if (this.screen.busy) return;
    const { round } = this.screen.view ?? {};
    const identity = this.identity;
    const epoch = this.visibilityEpoch;
    const control = new AbortController();
    let timer: number | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        control.abort();
        reject(new Error("timeout"));
      }, 8000);
    });
    this.patch({ busy: true, issue: undefined });
    try {
      await Promise.race([fn(control.signal), timeout]);
    } catch (err) {
      if (this.stopped || identity !== this.identity || epoch !== this.visibilityEpoch) return;
      // A host action can reach the server after the socket expired but
      // before the browser was notified. Recheck the role, never replay
      // the action or assert that the host has lost permission.
      if (this.link.access && this.screen.view?.owner && !cancelling && err instanceof ApiError && err.status === 403) {
        this.patch({ issue: "操作を完了できませんでした。再接続後にもう一度お試しください。" });
        this.reconnect();
        return;
      }
      if (this.screen.view && identity === this.identity) {
        if (control.signal.aborted) void this.refresh();
        else await Promise.race([this.refresh(), timeout]).catch(() => {});
      }
      const current = this.screen.view?.round;
      if (this.stopped || identity !== this.identity || epoch !== this.visibilityEpoch ||
          round?.kind !== current?.kind || round?.id !== current?.id) return;
      if (cancelling && (current?.kind !== "lobby" || current.seat !== "here" || current.seatVersion !== round?.seatVersion)) return;
      this.patch({ issue: err instanceof ApiError ? err.message : "通信に失敗しました。接続を確認してやり直してください。" });
    } finally {
      window.clearTimeout(timer);
      this.phrase?.setBlocked(false);
      this.patch({ busy: false });
    }
  }

  enter = (nickname: string, passcode?: string, joinId?: string) => this.task(async signal => {
    // Only regular rooms create memberships. A temporary application
    // always goes through requestSeat and its acknowledgement timeout.
    if (this.link.access) return;
    if (joinId) void soundEngine.prepare();
    const identity = this.identity;
    // Keep a request key only while this form has an unresolved entry. A
    // retry can then recover the membership even if the first response died.
    if (this.entry?.nickname !== nickname) this.entry = { nickname, key: randomLiveId() };
    const request = this.entry;
    const { member, anonymousToken } = await api.joinRoom(this.link.slug, {
      nickname, passcode, joinRequest: request.key,
    }, signal).catch(err => {
      if (!signal.aborted && !this.stopped && this.entry === request && err instanceof ApiError) {
        if (err.status === 409) this.entry = undefined;
        if (err.status === 401 && err.code === "signed-out") this.link.end("signed-out");
        if (err.status === 404) this.markMissing();
      }
      throw err;
    });
    if (signal.aborted || this.stopped || identity !== this.identity) return;
    this.entry = undefined;
    storeMember(this.link.slug, { nickname: member.nickname, anonymousToken, nicknameRevision: member.nicknameRevision });
    this.requestedSeat = joinId;
    void this.link.connect(anonymousToken);
  });

  async history(before: number | undefined, signal: AbortSignal) {
    const epoch = this.visibilityEpoch;
    try {
      return await this.link.post<LiveHistory>("history", { before }, signal);
    } catch (err) {
      // Reopening the history panel after authentication fetches a new
      // list. A response for a panel that has since closed must do nothing.
      if (!signal.aborted && !this.stopped && epoch === this.visibilityEpoch && this.link.access &&
          this.screen.status === "online" && this.screen.view?.owner &&
          err instanceof ApiError && err.status === 403 && err.code === "host-recheck") this.reconnect();
      throw err;
    }
  }

  cup = (op: CupCommand["op"], id: string, revision: number, seatVersion?: number) => {
    const round = this.screen.view?.round;
    if (round?.kind !== "lobby" || !round.cup) return;
    return this.manage({ op, id, revision, seatVersion });
  };

  manage = (command: "create" | "start" | "close" | "pack" | "remove" | ExchangeCommand | CupCommand,
    options: { packId?: string; saveHistory?: boolean; seatVersion?: number } = {}) => this.task(async signal => {
    const op = typeof command === "string" ? command : command.op;
    const view = this.screen.view;
    if (!view || this.screen.joining || (!view.owner && op !== "confirm" && op !== "decline")) return;
    const round = view.round;
    if (typeof command !== "string") {
      // Bind a click to the exact roster the player saw, even if the room
      // switched back to practice between pointerdown and pointerup.
      if (!view.temporary || round?.kind !== "lobby" || !(round.exchange || round.cup) || this.screen.hidden ||
          this.screen.status !== "online" || this.screen.cancellingSeat || view.temporary.hostingElsewhere) return;
      if (op === "decline" && (!round.cup || !view.cup?.me || view.cup.current?.replyClosed)) return;
      if (command.id !== round.id || command.revision !== (round.cup ?? round.exchange)!.revision) {
        this.patch({ issue: round.cup ? "参加状況が変わりました。対戦表と名前をもう一度確認してください。" :
          "名簿が変わりました。所属と名前をもう一度確認してください。" });
        return;
      }
      const full = round.count === lobbyCapacity(round);
      if (op === "confirm" && (!full || round.seat === "elsewhere" || (!view.owner && round.seat !== "here"))) return;
      if ((op === "practice" && full) || (op === "start" && !round.canStart)) return;
    } else if (op === "start" && (round?.exchange || round?.cup)) return;
    if (op === "start" || op === "close" || op === "pack" || op === "practice") this.phrase?.setBlocked(true);
    const identity = this.identity;
    const epoch = this.visibilityEpoch;
    const snapshot = await this.link.post<Snapshot | { closed: true }>(op, {
      version: view.version, id: view.fixedRelay?.id ?? round?.id, ...(typeof command === "string" ? options : { revision: command.revision,
        ...(command.op === "decline" && { seatVersion: command.seatVersion }) }),
    }, signal).catch(err => {
      if ((op === "start" || op === "decline") && view.temporary && !this.stopped && this.screen.view?.round?.kind === "lobby" &&
          this.screen.view.round.id === view.round?.id && !(err instanceof ApiError && err.status < 500)) this.reconnect();
      throw err;
    });
    if (signal.aborted || identity !== this.identity) return;
    if ("closed" in snapshot) this.link.end("deleted");
    else if (epoch === this.visibilityEpoch) this.receive(snapshot, "action");
  });

  private checkDismissal(relay: RelayView, seat: NonNullable<RelayView["me"]>) {
    const { startsAt } = relayTiming(relay.firstStartsAt, seat.leg);
    dismissals.get(this)?.check(noticeKey({ id: relay.id, startsAt, team: seat.team, leg: seat.leg }));
  }

  transfer = ({ id, version }: { id: string; version?: number }) => {
    const { view, status, hidden, joining, busy, relayBoard } = this.screen;
    const seat = waitingSeat(view?.relay) ?? fixedWaiting(view?.fixedRelay);
    const match = view?.relay ?? view?.fixedRelay;
    if (match) {
      if (!seat || seat.seat !== "elsewhere" || seat.seatVersion !== version || id !== match.id ||
          status !== "online" || hidden || busy || joining || document.hidden || view?.temporary?.hostingElsewhere) return;
      if (view?.relay) {
        if (!relayBoard || this.now() >= relayTiming(view.relay.firstStartsAt, seat.leg).countdownAt) return;
        this.checkDismissal(view.relay, view.relay.me!);
      }
      void soundEngine.prepare();
      this.checkJoin = false;
      this.transferring = true;
      this.seatDeadline = performance.now() + 8000;
      this.patch({ joining: id, paused: false, issue: undefined });
      if (!this.link.send({ type: "transfer", id, seatVersion: version })) this.reconnect();
      return;
    }
    if (version !== undefined) this.requestSeat(id, undefined, version);
  };

  requestSeat = (id: string, nickname?: string, seatVersion?: number, team?: ExchangeTeam, leg?: number) => {
    const { view, status, hidden, joining, busy } = this.screen;
    const lobby = view?.round;
    const transfer = seatVersion !== undefined;
    if (!view?.temporary || status !== "online" || hidden || busy || joining || view.temporary.hostingElsewhere ||
        lobby?.kind !== "lobby" || lobby.seat === "here") return;
    if (transfer && (lobby.seatVersion ?? lobby.roster?.find(s => s.me)?.seatVersion) !== seatVersion) {
      this.patch({ issue: "自分の席が変わりました。最新の待機状況を確認してください。" });
      return;
    }
    if (id !== lobby.id || transfer !== (lobby.seat === "elsewhere")) {
      this.patch({ issue: "募集内容が変わりました。回と問題集を確認してお申し込みください。", joinIssue: !transfer });
      return;
    }
    const returning = lobby.exchange?.mode === "series" && lobby.number > 1;
    if (returning && (!view.series?.me || team !== undefined || leg !== undefined || nickname !== undefined)) return;
    if (!transfer && !returning && lobby.exchange && (!team || !Number.isInteger(lobby.exchange.counts[team]) ||
        lobby.exchange.counts[team] >= lobby.exchange.teamSize)) {
      this.patch({ issue: "空きのあるチームを選んでください。", joinIssue: true });
      return;
    }
    if (!transfer && lobby.exchange?.mode === "relay" &&
        (!team || !leg || !Number.isInteger(leg) || leg < 1 || leg > lobby.exchange.teamSize ||
         !Array.isArray(lobby.exchange.occupied?.[team]) || lobby.exchange.occupied[team].includes(leg))) {
      this.patch({ issue: "空いている区間を選んでください。", joinIssue: true });
      return;
    }
    void soundEngine.prepare();
    this.checkJoin = false;
    this.transferring = transfer;
    this.seatDeadline = performance.now() + 8000;
    this.patch({ joining: id, paused: false, issue: undefined });
    if (!this.link.send({ type: transfer ? "transfer" : "join", id, nickname, seatVersion,
      ...(!transfer && !returning && lobby.exchange && { team, ...(lobby.exchange.mode === "relay" && { leg }) }) })) this.reconnect();
  };

  focusRelay = (team: ExchangeTeam) => {
    const { view, status, hidden, relayBoard, relaySwitch } = this.screen;
    const relay = view?.relay;
    if (!view?.owner || !view.temporary || view.temporary.hostingElsewhere || !relay || relay.me ||
        !relayBoard?.multi || !relayBoard.focus || relayBoard.focus.team === team || relaySwitch ||
        status !== "online" || hidden || document.hidden || !exchangeTeams(relay.teamCount).includes(team)) return;
    this.patch({ relaySwitch: { id: relay.id, team, version: view.version, deadline: performance.now() + 8000 } });
    if (!this.link.send({ type: "relay-focus", id: relay.id, team })) this.reconnect();
  };

  join = () => {
    const round = this.screen.view?.round;
    if (round?.kind !== "lobby") return;
    if (this.link.access) return this.requestSeat(round.id, undefined, round.seatVersion);
    void soundEngine.prepare();
    this.patch({ paused: false, issue: undefined });
    this.link.send({ type: round.seat === "elsewhere" ? "transfer" : "join", id: round.id });
  };

  leave = () => {
    const lobby = this.screen.view?.round;
    if (lobby?.kind !== "lobby" || lobby.seat !== "here" || lobby.seatVersion === undefined || this.leaveSent) return;
    // Returning cup entrants use the confirmed decline, never a lobby leave.
    if (lobby.cup && lobby.number > 1) return;
    this.readySent = false;
    const target = this.leaving = { id: lobby.id, seatVersion: lobby.seatVersion };
    this.seatDeadline = performance.now() + 8000;
    this.patch({ paused: false, issue: undefined });
    this.leaveSent = this.screen.status === "online" && this.link.send({ type: "leave", ...target });
    if (!this.leaveSent) {
      const identity = this.identity;
      const epoch = this.visibilityEpoch;
      void this.task(async signal => {
        const snapshot = await this.link.post<Snapshot>("leave", target, signal);
        if (!signal.aborted && identity === this.identity && epoch === this.visibilityEpoch) this.receive(snapshot, "action");
      }, true);
    }
  };

  private skip(id: string, outcome: "missed" | "withdrawn" = "missed") {
    const game = this.screen.view?.round;
    if (game?.kind !== "game" || game.id !== id) return;
    this.samples = [];
    // Stop typing immediately. A temporary room only counts withdrawal
    // when it receives the cancellation before the end of the game.
    const pending = outcome === "withdrawn" && this.screen.view?.temporary;
    this.patch({ run: undefined, previous: this.lastRecord(id), attempt: { id, outcome: pending ? "withdrawing" : outcome } });
    // A slow uplink on earlier pings can put the displayed time ahead.
    // While the game might still be open, let the room decide on arrival.
    const relay = game.exchange?.mode === "relay";
    if (game.seatVersion === undefined || this.link.clock.lowerBound() >= game.endsAt || this.leaveSent) return;
    this.leaving = { id, seatVersion: game.seatVersion,
      ...(relay && outcome === "missed" && { missed: true }) };
    this.leaveSent = this.screen.status === "online" && this.link.send({ type: "leave", ...this.leaving });
    if (!this.leaveSent) void this.link.post("leave", this.leaving, AbortSignal.timeout(8000)).catch(() => {});
  }

  abort = () => {
    const { run, view } = this.screen;
    if (!run) return;
    const leg = run.relayGame;
    if (leg && (view?.round?.id !== leg.id || this.lastSnapshotAt >= leg.endsAt)) {
      // A handoff or collection frame can precede the keyboard's final
      // tick. Escape closes that keyboard without cancelling another leg.
      this.samples = [];
      this.patch({ run: undefined, attempt: { id: leg.id, number: leg.number, outcome: "late" } });
      return;
    }
    this.skip(run.id, "withdrawn");
  };

  private captureSample(elapsedMs: number) {
    const second = Math.floor(elapsedMs / 1000);
    if (second <= this.seq || second >= 60) return;
    this.seq = second;
    this.samples.push({ second, correctKeys: this.correct, missKeys: this.misses });
  }

  judge = (_key: string, result: KeyInputResult, elapsedMs?: number) => {
    // Freeze the completed second before applying its successor's first
    // keystroke. The timer also takes snapshots during idle seconds.
    if (elapsedMs !== undefined && this.screen.run?.relayGame) this.captureSample(elapsedMs);
    if (result.accepted) this.correct++;
    else this.misses++;
  };

  finish = (summary: TypingRunSummary) => {
    const run = this.screen.run;
    if (!run) return;
    this.samples = [];
    const { correctKeys, missKeys, wordLogs, durationMs } = summary;
    const { score } = computeScoreMetrics(correctKeys, missKeys);
    const local = performance.now();
    const game = run.relayGame ?? this.screen.view?.round;
    const deadline = Math.min(run.submitBy, run.startMs + durationMs + LIVE_GRACE,
      game?.kind === "game" ? local + (game.endsAt + LIVE_GRACE - this.lastSnapshotAt) : Infinity);
    const expiresAt = deadline + LIVE_RETENTION;
    if (local >= expiresAt) return this.patch({ run: undefined, attempt: undefined });
    const attempt: Attempt = { id: run.id, number: game?.number, outcome: local >= deadline ? "late" : "checking",
      ...(!this.link.access && { score, correctKeys }), expiresAt };
    this.patch({ run: undefined, attempt });
    if (attempt.outcome === "checking") void this.submit(attempt, wordLogs, deadline);
  };

  private async submit(pending: Attempt, wordLogs: TypingRunSummary["wordLogs"], deadline: number) {
    let delay = 100;
    let sent = false;
    const active = () => !this.stopped && this.screen.attempt === pending;
    const send = async () => {
      const remaining = Math.ceil(deadline - performance.now());
      if (!active() || remaining <= 0) return;
      try {
        sent = true;
        const { receipt } = await this.link.post<{ receipt: LiveReceipt }>("scores",
          { id: pending.id, wordLogs }, AbortSignal.timeout(remaining));
        if (active()) this.patch({ attempt: { ...pending, outcome: receipt } });
      } catch (err) {
        if (err instanceof ApiError && [400, 401, 403, 404, 410, 413].includes(err.status)) {
          const outcome = [400, 410, 413].includes(err.status) ? "late" : "unconfirmed";
          if (active()) this.patch({ attempt: { ...pending, outcome } });
        }
      }
    };
    // Keep a slow upload alive until the actual deadline. If it stalls, make
    // one idempotent second attempt while there is still time to reach the room.
    const backup = window.setTimeout(() => void send(), LIVE_GRACE / 2);
    try {
      while (active() && performance.now() < deadline) {
        await send();
        if (!active()) return;
        await new Promise(resolve => window.setTimeout(resolve, delay));
        delay = Math.min(600, delay * 2);
      }
    } finally {
      window.clearTimeout(backup);
    }
    if (active()) {
      this.patch({ attempt: { ...pending, outcome: sent ? "unconfirmed" : "late" } });
      await this.refresh();
    }
  }
}
