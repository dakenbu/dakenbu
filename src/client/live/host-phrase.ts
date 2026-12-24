import type { LiveClientMessage, LiveView } from "../../shared/room-live";
import { PHRASE_INTERVAL, roomPhrase, validPhrase, type PhraseReply, type RevealPhrase } from "../../shared/temporary-entry";
import { randomLiveId } from "./temporary-access";

type Stamp = { mono: number; wall: number };
type Wait = { sent: Stamp; id: string };
type Stage = "none" | "legacy" | "idle" | "blocked" | "waiting" | "shown" | "cooldown" | "retry";
type Ping = Extract<LiveClientMessage, { type: "ping" }>;
type State = { view: LiveView; now: number; check?: string; supportsPhraseReveal?: true };
const TIMEOUT = 3000;
const DISPLAY = 10_000;
const stamp = (): Stamp => ({ mono: performance.now(), wall: Date.now() });
const elapsed = (from: Stamp, to: Stamp) => Math.max(to.mono - from.mono, to.wall - from.wall);
// A suspended tab may advance only one clock. Allow small wall-clock corrections.
const shifted = (from: Stamp, to: Stamp) => to.wall < from.wall || to.mono < from.mono ||
  Math.abs((to.wall - from.wall) - (to.mono - from.mono)) > 2000;

// One per temporary connection manager. Only the stage crosses into React.
// The revealed text lives in one text node, never in a view, store or closure.
export class HostPhrase {
  private readonly send: (message: RevealPhrase | Ping) => boolean;
  private readonly started = new Set<string>();
  private initial?: Stamp | "superseded";
  private owner = false;
  private lobby?: { id: string; code: string; expiresAt: number };
  private expiredLobby?: string;
  private check?: Wait;
  private verified?: { sent: Stamp; lifetime: number; supported: boolean };
  private pending?: Wait;
  private shown?: { sent: Stamp; received: Stamp; remaining: number };
  private value: HTMLElement | null = null;
  private blocked = false;
  private suspended = false;
  private blurred = false;
  private failed = false;
  private cooldownUntil = 0;
  private timer?: number;
  private timerDue = Infinity;
  private lastWall = -Infinity;
  private stage: Stage = "none";
  private operation = 0;
  private listeners = new Set<() => void>();

  constructor(send: HostPhrase["send"]) { this.send = send; }

  snapshot = () => this.stage;
  currentOperation = () => this.operation;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  attach = (node: HTMLElement | null) => {
    if (node !== this.value) this.clear();
    this.value = node;
    this.update();
  };

  private clear() {
    if (this.value) this.value.textContent = "";
    this.pending = this.shown = undefined;
    this.failed = false;
  }

  private invalidate() {
    this.clear();
    this.verified = this.check = undefined;
  }

  disconnect(resetScreen = false) {
    this.initial = undefined;
    this.owner = false;
    this.expiredLobby = undefined;
    // A reconnect keeps the session's latest screen, but no authority from
    // the previous socket. Even a stale auth reply must trigger a fresh check.
    if (resetScreen) {
      this.lobby = undefined;
      this.started.clear();
    }
    this.invalidate();
    this.update();
  }

  auth() {
    this.initial = this.awake() ? stamp() : "superseded";
  }

  private awake() {
    return !this.suspended && !document.hidden && navigator.onLine !== false;
  }

  private usable() {
    return this.awake() && !this.blocked && !this.blurred && document.hasFocus();
  }

  // Called at most once per outstanding check, including on the normal heartbeat.
  heartbeat = () => {
    this.update();
    if (!this.lobby || !this.owner || !this.awake() || this.verified || this.check) return false;
    const id = randomLiveId();
    const sent = stamp();
    this.check = { id, sent };
    if (!this.send({ type: "ping", sent: sent.mono, check: id })) {
      this.check = undefined;
      return false;
    }
    this.update();
    return true;
  };

  // Reuse the session's ordering decision. An obsolete first state still
  // completes socket authentication but cannot authorize the UI.
  observe(msg: State, socket: boolean, order: "stale" | "equal" | "new" | "unknown") {
    this.update();
    const initial = socket ? this.initial : undefined;
    const match = socket && msg.check && this.check?.id === msg.check ? this.check : undefined;
    if (socket) this.initial = undefined;
    if (match) this.check = undefined;
    const { view, now } = msg;
    const { round, temporary } = view;
    if (socket && (initial || (order !== "stale" && order !== "unknown"))) this.owner = view.owner && !!temporary?.code;
    if (order === "stale") {
      if (initial) this.heartbeat();
      return false;
    }
    const lobby = view.owner && temporary?.code && !temporary.closed && !temporary.hostingElsewhere && !temporary.hostAway &&
      round?.kind === "lobby" && round.id !== this.expiredLobby && !this.started.has(round.id) && Number.isSafeInteger(round.expiresAt) &&
      (order === "unknown" || now < round.expiresAt)
      ? { id: round.id, code: temporary.code, expiresAt: round.expiresAt } : undefined;
    if (order === "unknown") {
      // Don't replace the accepted screen with an unordered reply. A first
      // socket state can at most tell us that we need to ask again.
      const retry = !!this.verified || !!initial;
      this.invalidate();
      this.lobby ??= lobby;
      this.update();
      if (retry && !match) this.heartbeat();
      return false;
    }
    if (round?.kind === "game") this.started.add(round.id);
    const changed = this.lobby?.id !== lobby?.id || this.lobby?.code !== lobby?.code ||
      this.lobby?.expiresAt !== lobby?.expiresAt;
    const conflict = order === "equal" && changed;
    const supported = msg.supportsPhraseReveal === true;
    const changedSupport = socket && !!this.verified && this.verified.supported !== supported;
    if (changed || changedSupport || !this.owner) this.invalidate();
    this.lobby = lobby;
    const sent = initial && initial !== "superseded" ? initial : match?.sent;
    const at = stamp();
    // A check for the previous lobby cannot validate its replacement.
    const fresh = this.awake() && !!sent && !shifted(sent, at) && !conflict && !changedSupport &&
      (!match || (!changed && elapsed(match.sent, at) < TIMEOUT));
    if (fresh && lobby && this.owner && round?.kind === "lobby") {
      this.verified = { sent, lifetime: round.expiresAt - now, supported };
    }
    this.update();
    if (changed || changedSupport || initial) this.heartbeat();
    return !!match && fresh;
  }

  setBlocked(blocked: boolean) {
    this.blocked = blocked;
    this.update();
  }

  act = (operation = this.operation) => {
    this.update();
    if (operation !== this.operation) return;
    if (this.shown || this.pending) return this.cancel();
    if ((this.stage !== "idle" && this.stage !== "retry") || !this.value || !this.lobby) return;
    const id = randomLiveId();
    this.failed = false;
    this.pending = { sent: stamp(), id };
    if (!this.send({ type: "revealPhrase", id: this.lobby.id, requestId: id })) this.fail();
    this.update();
  };

  reply(message: PhraseReply) {
    this.update();
    const request = this.pending;
    if (!request || message.id !== this.lobby?.id || message.requestId !== request.id) return;
    const received = stamp();
    if (message.type !== "phraseRevealed" || !this.value || !this.verified?.supported || !this.usable() ||
        typeof message.phrase !== "string" || !validPhrase(message.phrase) || message.phrase !== roomPhrase(message.phrase) ||
        !Number.isSafeInteger(message.remainingMs) || message.remainingMs <= 0 ||
        elapsed(request.sent, received) >= Math.min(message.remainingMs, TIMEOUT) ||
        elapsed(this.verified.sent, received) >= this.verified.lifetime) {
      this.fail();
    } else {
      this.pending = undefined;
      this.cooldownUntil = received.mono + PHRASE_INTERVAL;
      this.shown = { sent: request.sent, received, remaining: message.remainingMs };
      this.value.textContent = message.phrase;
    }
    this.update();
  }

  private fail() {
    this.clear();
    this.failed = true;
  }

  private cancel = () => {
    this.clear();
    this.update();
  };

  // Run on the exact next boundary as well as the session tick. Do not renew
  // either deadline from subsequent state pushes or heartbeat replies.
  private update = () => {
    const at = stamp();
    let next = Infinity;
    let recheck = false;
    const rolledBack = at.wall < this.lastWall;
    this.lastWall = at.wall;
    if (this.check) {
      const left = TIMEOUT - elapsed(this.check.sent, at);
      if (left <= 0 || rolledBack || shifted(this.check.sent, at)) this.check = undefined;
      else next = left;
    }
    if (this.verified) {
      const left = this.verified.lifetime - elapsed(this.verified.sent, at);
      if (rolledBack || shifted(this.verified.sent, at)) {
        this.invalidate();
        recheck = true;
      } else if (left <= 0) {
        // The round trip can put our cutoff ahead of the server's. A late
        // count change must not reopen this lobby on the same connection.
        this.expiredLobby = this.lobby?.id;
        this.invalidate();
        this.lobby = undefined;
      } else next = Math.min(next, left);
    }
    const usable = this.usable();
    if (!usable && (this.shown || this.pending)) this.clear();
    if (this.pending) {
      const left = TIMEOUT - elapsed(this.pending.sent, at);
      if (left <= 0) this.fail();
      else next = Math.min(next, left);
    }
    if (this.shown) {
      const left = Math.min(DISPLAY - elapsed(this.shown.received, at), this.shown.remaining - elapsed(this.shown.sent, at));
      if (left <= 0) this.clear();
      else next = Math.min(next, left);
    }
    const stage: Stage = !this.verified ? "none" : !this.verified.supported ? "legacy" :
      this.shown ? "shown" : this.pending ? "waiting" : !usable ? "blocked" :
        at.mono < this.cooldownUntil ? "cooldown" : this.failed ? "retry" : "idle";
    if (stage === "cooldown") next = Math.min(next, this.cooldownUntil - at.mono);
    const due = Math.ceil(at.mono + next);
    if (due !== this.timerDue) {
      window.clearTimeout(this.timer);
      this.timerDue = due;
      if (Number.isFinite(next)) this.timer = window.setTimeout(() => {
        this.timerDue = Infinity;
        this.update();
      }, Math.ceil(next));
    }
    if (stage !== this.stage) {
      // Cancelling an in-flight reply can also hide that same reply. A
      // release must never start a new request after the old one expires.
      if (this.stage !== "waiting" || stage !== "shown") this.operation++;
      this.stage = stage;
      this.listeners.forEach(fn => fn());
    }
    if (recheck) this.heartbeat();
  };

  tick() {
    if (this.verified || this.check) this.update();
  }

  private suspend = () => {
    this.suspended = true;
    if (this.initial) this.initial = "superseded";
    this.invalidate();
    this.update();
  };

  private resume = () => {
    if (!this.suspended || document.hidden || navigator.onLine === false) return;
    this.suspended = false;
    this.blurred = !document.hasFocus();
    this.heartbeat();
  };

  mount() {
    this.suspended = document.hidden || navigator.onLine === false;
    this.blurred = !document.hasFocus();
    const blur = () => { this.blurred = true; this.cancel(); };
    const focus = () => { this.blurred = false; this.update(); };
    const visibility = () => document.hidden ? this.suspend() : this.resume();
    const key = (e: KeyboardEvent) => {
      if ((e.key === "Escape" || e.code === "Escape") && (this.pending || this.shown)) this.cancel();
    };
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.addEventListener("blur", blur, options);
    window.addEventListener("focus", focus, options);
    window.addEventListener("offline", this.suspend, options);
    window.addEventListener("online", this.resume, options);
    window.addEventListener("pageshow", this.resume, options);
    window.addEventListener("beforeprint", this.cancel, options);
    window.addEventListener("keydown", key, { ...options, capture: true });
    document.addEventListener("visibilitychange", visibility, options);
    document.addEventListener("freeze", this.suspend, options);
    document.addEventListener("resume", this.resume, options);
    return () => { controller.abort(); this.disconnect(true); };
  }
}
