import { useLayoutEffect, useRef, useState } from "react";
import { relayTiming } from "../../shared/relay";
import type { RelayMessage } from "../../shared/tournament/relay";
import { LIVE_GRACE, LIVE_HEARTBEAT } from "../../shared/room-live";
import { enabledForTournament } from "../../shared/tournament";
import type { Control, LiveDown, LiveUp, Seat, TournamentView } from "../../shared/tournament/live";
import { RoomClock } from "../live/clock";
import { sameRoom } from "./seat-access";
import { type Disconnect, disconnectReason, live } from "./transport";

export type { Disconnect } from "./transport";
export type Link = { view?: TournamentView; clock: RoomClock; reconnecting: boolean; refresh?: () => void; race?: (msg: RelayMessage) => void };
type Credential = Control | Seat;

export function validState(access: Credential, data: TournamentView) {
  return !!data && data.role === access.role && sameRoom(access, data) && Array.isArray(data.roster) &&
    !!data.match?.config && enabledForTournament(data.match.config) && Number.isSafeInteger(data.revision) && Number.isFinite(data.closesAt);
}

// One channel per role. Closing the organizer channel must not interrupt
// the player on this screen. No ticket or proof goes in the socket URL.
export function connect(access: Credential, emit: (link: Link) => void, end: (cause: Disconnect) => void) {
  const owner = new AbortController();
  let socket: WebSocket | undefined;
  let timer: number;
  let heartbeat: number;
  let measurement: number;
  let expected: number;
  let failures = 0;
  let latest: TournamentView | undefined;
  const clock = new RoomClock();

  const disconnect = () => {
    window.clearInterval(heartbeat);
    window.clearTimeout(measurement);
    clock.reset();
    window.clearTimeout(expected);
    window.clearTimeout(timer);
    const old = socket;
    socket = undefined;
    old?.close();
  };
  const stop = () => {
    owner.abort();
    disconnect();
  };
  const finish = (cause: Disconnect) => {
    stop();
    end(cause);
  };
  const reconnect = () => {
    disconnect();
    if (owner.signal.aborted) return;
    latest = undefined;
    emit({ clock, reconnecting: true });
    timer = window.setTimeout(open, Math.min(5000, 400 * 2 ** Math.min(4, failures++)));
  };
  const open = async () => {
    if (owner.signal.aborted) return;
    try {
      const reply = await live({ ...access, action: "ticket" }, owner.signal);
      if (owner.signal.aborted) return;
      const cause = disconnectReason(reply);
      if (cause) return finish(cause);
      if (reply.status === "denied") {
        if (reply.reason !== "throttled" && reply.reason !== "conflict") return finish("replaced");
      }
      if (reply.status !== "ticket" || !reply.ticket) return reconnect();
      const url = new URL("/api/tournaments/live/" + encodeURIComponent(access.tournamentId) + "/socket", location.origin);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(url);
      socket = ws;
      let sequence = 0;
      let authenticatedAt = 0;
      let lastReply = performance.now();
      let syncing = false;
      const send = (up: LiveUp) => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        try { ws.send(JSON.stringify(up)); } catch { reconnect(); }
      };
      // One outstanding sample per socket. During the three initial round
      // trips, replace a lost reply without waiting for the 5 s heartbeat.
      // Back off if responses stay slow. Steady state uses only heartbeats.
      let pending: number | undefined;
      let previous = -1;
      let retryDelay = 250;
      const ping = () => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        window.clearTimeout(measurement);
        const sent = performance.now();
        if (sent <= previous) {
          measurement = window.setTimeout(ping, 1);
          return;
        }
        pending = previous = sent;
        send({ type: "ping", sent });
        if (socket === ws && !clock.ready && retryDelay < LIVE_HEARTBEAT) {
          measurement = window.setTimeout(() => {
            retryDelay *= 2;
            ping();
          }, retryDelay);
        }
      };
      const resync = () => {
        if (socket !== ws || syncing) return;
        syncing = true;
        window.clearTimeout(expected);
        // Even the first frame may require a sync. Retire the handshake
        // timeout before replacing it with the sync timeout.
        window.clearTimeout(timer);
        timer = window.setTimeout(reconnect, LIVE_HEARTBEAT);
        emit({ clock, reconnecting: true });
        send({ type: "sync" });
      };
      const ready = (view: TournamentView) => {
        // A state authorized before the deadline can arrive after it.
        // Use the earliest possible close, including on the first frame.
        // During a sync, stale replies must not restart its timeout.
        const lifetime = Math.min(clock.earliestLocal(view.closesAt), clock.local(view.closesAt)) - performance.now();
        if (!(lifetime > 0) || clock.lowerBound() >= view.closesAt) return resync();
        window.clearTimeout(timer);
        syncing = false;
        failures = 0;
        window.clearTimeout(expected);
        const transition = view.phase === "lobby" ? view.startBy :
          view.phase === "break" ? view.cup?.current?.replyBy ?? view.series?.resumeAt :
          view.phase === "playing" && view.race ? relayTiming(view.race.firstStartsAt, view.race.leg).endsAt :
          view.phase === "playing" ? view.game?.endsAt :
          view.phase === "saving" && view.game ? view.game.endsAt + LIVE_GRACE + 1000 : undefined;
        const remaining = (transition ?? Infinity) - clock.now();
        // Allow for an upcoming phase signal, but never extend visibility
        // past the last confirmed room deadline while waiting for it.
        const next = remaining > 0 ? remaining + 500 : LIVE_HEARTBEAT;
        expected = window.setTimeout(resync, Math.ceil(Math.min(lifetime, next)));
        // The director can confirm the roster or start as soon as the
        // lobby is visible. Its clock is independent of any playing seat.
        if (access.role === "director" && (view.phase === "lobby" || view.phase === "break") && !clock.ready) return;
        emit({clock, view, reconnecting:false, race:send, refresh:() => { if (view === latest) resync(); }});
      };
      timer = window.setTimeout(reconnect, LIVE_HEARTBEAT * 2);
      ws.onopen = () => {
        if (socket !== ws) return;
        authenticatedAt = performance.now();
        send({ type: "auth", ticket: reply.ticket });
        if (socket !== ws) return;
        heartbeat = window.setInterval(() => {
          if (performance.now() - lastReply >= 2 * LIVE_HEARTBEAT) return reconnect();
          if (latest) ping();
        }, LIVE_HEARTBEAT);
      };
      ws.onmessage = event => {
        if (socket !== ws || owner.signal.aborted) return;
        let message: LiveDown;
        try { message = JSON.parse(event.data); } catch { return reconnect(); }
        if (message.type === "closed" || message.type === "signed-out" || message.type === "replaced") {
          return finish(message.type);
        }
        const received = performance.now();
        if (!("now" in message) || !Number.isFinite(message.now)) return reconnect();
        if (message.type === "pong") {
          if (pending === undefined || pending !== message.sent) return;
          pending = undefined;
          window.clearTimeout(measurement);
          lastReply = received;
          const measured = clock.ready;
          clock.measure(message.sent, message.now, received);
          if (latest && !syncing && Math.max(clock.now(), clock.lowerBound()) >= latest.closesAt) resync();
          if (!clock.ready) ping();
          else if (!measured && latest && !syncing) ready(latest);
          return;
        }
        if (message.type !== "state" || !validState(access, message.view) || !Number.isSafeInteger(message.sequence)) {
          return reconnect();
        }
        if (latest && message.sequence <= sequence && !syncing) return;
        if (latest && message.sequence > sequence + 1 && !syncing) {
          sequence = message.sequence;
          resync();
          return;
        }
        if (syncing && message.sequence < sequence) return;
        sequence = message.sequence;
        if (!latest) clock.reset({ sentMs: authenticatedAt, serverMs: message.now });
        clock.estimate(message.now, received);
        if (!latest) {
          lastReply = received;
          ping();
          if (socket !== ws) return;
        }
        latest = message.view;
        ready(latest);
      };
      ws.onclose = () => { if (socket === ws) reconnect(); };
      ws.onerror = () => { if (socket === ws) reconnect(); };
    } catch {
      if (!owner.signal.aborted) reconnect();
    }
  };
  void open();
  return stop;
}

export function useRoom(access: Credential, onEnd: (cause: Disconnect) => void) {
  const [link, setLink] = useState<Link>();
  const callback = useRef(onEnd);
  callback.current = onEnd;
  useLayoutEffect(() => {
    const stop = connect(access, setLink, cause => callback.current(cause));
    const pagehide = () => { stop(); setLink(undefined); };
    window.addEventListener("pagehide", pagehide);
    return () => {
      window.removeEventListener("pagehide", pagehide);
      stop();
    };
  }, [access]);
  return link;
}
