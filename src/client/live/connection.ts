import {
  LIVE_BUSY, LIVE_HEARTBEAT, LIVE_RETRY, type LiveClientMessage, type LiveServerMessage, type LiveView,
} from "../../shared/room-live";
import type { PhraseReply, RevealPhrase } from "../../shared/temporary-entry";
import { api, ApiError } from "../lib/api";
import { HostPhrase } from "./host-phrase";
import { readStoredMember } from "../lib/room-member";
import { RoomClock } from "./clock";
import { randomLiveId, TemporaryAccess, type TempTicket } from "./temporary-access";
export { randomLiveId } from "./temporary-access";

export type LinkState = "connecting" | "retrying" | "online" | "reconnecting" | "crowded" | "tabs" | "unavailable" | "unsupported" |
  "host-active" | "entry" | "missing" | "deleted" | "signed-out";
export type Snapshot = { view: LiveView; now: number };

export class LiveConnection {
  readonly clock = new RoomClock();
  readonly slug: string;
  readonly access?: TemporaryAccess;
  readonly phrase?: HostPhrase;
  private readonly tab = randomLiveId();
  private readonly onMessage: (message: LiveServerMessage) => void;
  private readonly onStatus: (status: LinkState, missedStart?: boolean, cancelled?: boolean) => void;
  private token?: string;
  private socket?: WebSocket;
  private generation = 0;
  private retries = 0;
  private initialFailures = 0;
  private wasOnline = false;
  private reconnectTimer?: number;
  private heartbeatTimer?: number;
  private lastPong = 0;

  constructor(slug: string, onStatus: LiveConnection["onStatus"], onMessage: (message: LiveServerMessage) => void, temporary = false) {
    this.slug = slug;
    this.onStatus = onStatus;
    this.onMessage = onMessage;
    if (temporary) {
      this.access = new TemporaryAccess(slug);
      this.phrase = new HostPhrase(message => {
        try { return this.send(message); } catch { return false; }
      });
    } else this.token = readStoredMember(slug)?.anonymousToken;
  }

  async post<T>(op: string, body: object = {}, signal?: AbortSignal) {
    const generation = this.generation;
    try {
      if (this.access) {
        return await api.temporary<T>(`${this.slug}/${op}`, { ...body, ...this.access.proof, tab: this.tab }, signal);
      }
      return await api.live<T>(this.slug, op, { ...body, anonymousToken: this.token, tab: this.tab }, signal);
    } catch (err) {
      if (this.access && generation === this.generation && err instanceof ApiError && err.status === 410 && op !== "scores") {
        this.end("deleted", this.wasOnline && err.code === "missed-start");
      }
      // A logout can commit even if the browser never gets the cookie
      // deletion. Do not send this page through the join form on a loop.
      if (generation === this.generation && err instanceof ApiError && err.status === 401 && err.code === "signed-out") {
        this.end("signed-out");
      }
      throw err;
    }
  }

  send(message: LiveClientMessage | RevealPhrase) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  close() {
    this.phrase?.disconnect();
    this.generation++;
    window.clearTimeout(this.reconnectTimer);
    window.clearInterval(this.heartbeatTimer);
    this.socket?.close();
    this.socket = undefined;
  }

  end(status: "signed-out" | "missing" | "deleted" | "entry", missedStart?: boolean, cancelled?: boolean) {
    this.close();
    if (status === "deleted" || status === "missing") this.access?.forget();
    this.onStatus(status, missedStart, cancelled);
  }

  private retry(reason: "connect" | "crowded" | "tabs" | "refused") {
    this.close();
    if (this.access?.needsHostConfirmation()) return this.onStatus("host-active");
    // A duplicated tab can carry the host's sessionStorage. Do not wait in
    // the background and take control the moment the original tab closes.
    if (reason === "tabs" && this.access?.proof.host) {
      // A reload can outrun the previous socket's close notification.
      // Give only that navigation one chance after the heartbeat timeout.
      const delay = !this.wasOnline && this.access.reloadRetryDelay();
      if (!delay) {
        this.access.requireHostConfirmation();
        return this.onStatus("host-active");
      }
      this.onStatus("reconnecting");
      this.reconnectTimer = window.setTimeout(() => void this.open(), delay);
      return;
    }
    const limited = reason === "crowded" || reason === "tabs";
    // The ticket and the first socket state are both part of connecting.
    // Explicit refusals have their own retry path and prove the server replied.
    this.initialFailures = !this.wasOnline && reason === "connect" ? this.initialFailures + 1 : 0;
    this.onStatus(limited ? reason : this.wasOnline ? "reconnecting" :
      this.initialFailures >= 3 ? "unavailable" : "retrying");
    const delay = Math.max(limited ? 5000 : 0, Math.min(12_000, 400 * 2 ** this.retries++)) + Math.random() * 350;
    this.reconnectTimer = window.setTimeout(() => void this.open(), delay);
  }

  connect(token = this.token, takeOverOnce = false) {
    this.retries = this.initialFailures = 0;
    this.token = token;
    this.onStatus("connecting");
    return this.open(takeOverOnce);
  }

  private async open(takeOverOnce = false) {
    this.close();
    const generation = this.generation;
    if (typeof WebSocket !== "function") return this.onStatus("unsupported");
    // A clone's very first ticket request could otherwise arrive just
    // after the original host disconnects and silently take its place.
    // The button authorizes this attempt only. Continuing as host across
    // retries requires a confirmed owner state on this document.
    if (!takeOverOnce && this.access?.needsHostConfirmation()) return this.onStatus("host-active");
    try {
      const requestedAt = Date.now();
      const info = await this.post<TempTicket>("ticket", {}, AbortSignal.timeout(8000));
      if (generation !== this.generation) return;
      this.access?.stage(info, requestedAt);
      const url = new URL(this.access ? `/api/live/${this.slug}/socket` : `/api/r/${this.slug}/live/socket`, location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      let authSent = performance.now();
      const socket = this.socket = new WebSocket(url);
      let authenticated = false;
      const ping = () => this.send({ type: "ping", sent: performance.now() });
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.phrase?.auth();
        authSent = performance.now();
        this.send({ type: "auth", ticket: info.ticket });
      };
      socket.onmessage = event => {
        if (this.socket !== socket) return;
        this.phrase?.tick();
        const msg: LiveServerMessage | PhraseReply = JSON.parse(event.data);
        if (msg.type === "phraseRevealed" || msg.type === "phraseUnavailable") {
          if (authenticated) this.phrase?.reply(msg);
          return;
        }
        if (msg.type === "deleted" || msg.type === "signed-out") {
          return msg.type === "deleted" ? this.end("deleted", msg.missedStart, msg.cancelled) : this.end("signed-out");
        }
        const now = performance.now();
        if (!authenticated && msg.type === "state") {
          this.access?.confirm(msg.view.owner);
          authenticated = true;
          this.wasOnline = true;
          this.retries = this.initialFailures = 0;
          this.clock.reset({ sentMs: authSent, serverMs: msg.now });
          this.lastPong = now;
          this.onStatus("online");
          ping();
        }
        if (msg.type === "pong") {
          this.lastPong = now;
          this.clock.measure(msg.sent, msg.now, now);
          if (this.access && msg.fixedProbe) this.send({ type: "fixed-echo", probe: msg.fixedProbe });
          if (!this.clock.ready) ping();
        }
        this.onMessage(msg);
      };
      socket.onclose = event => {
        if (this.socket !== socket) return;
        if (event.code === 4004 || event.code === 4003) {
          this.end(event.code === 4004 ? "deleted" : "signed-out");
        } else if (event.code === LIVE_BUSY) {
          this.retry(event.reason === "tabs" ? "tabs" : "crowded");
        } else {
          this.retry(event.code === 4001 || event.code === LIVE_RETRY ? "refused" : "connect");
        }
      };
      this.lastPong = performance.now();
      this.heartbeatTimer = window.setInterval(() => {
        if (performance.now() - this.lastPong >= LIVE_HEARTBEAT * 2) this.retry("connect");
        else if (authenticated && !this.phrase?.heartbeat()) ping();
      }, LIVE_HEARTBEAT);
    } catch (err) {
      if (generation !== this.generation) return;
      if (err instanceof ApiError && err.status === 401) this.onStatus("entry");
      else if (err instanceof ApiError && err.status === 404) this.onStatus("missing");
      else if (err instanceof ApiError && err.status === 410) this.onStatus("deleted");
      else if (err instanceof ApiError && err.status === 429) this.retry(err.code === "tabs" ? "tabs" : "crowded");
      else this.retry("connect");
    }
  }
}
