import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { relayTiming } from "../../shared/relay";
import type { RelayMessage } from "../../shared/tournament/relay";
import { LIVE_GRACE, LIVE_HEARTBEAT } from "../../shared/room-live";
import { enabledForTournament } from "../../shared/tournament";
import type { Control, LiveDown, LiveUp, Seat, TournamentView } from "../../shared/tournament/live";
import { RoomClock } from "../live/clock";
import { onResume, startRequestClock } from "./parts";
import { type SeatWatch, attachWatch, sampleWatchTiming, startWatchTiming, watchWindow } from "./relay-watch";
import { sameRoom } from "./seat-access";
import { type Disconnect, disconnectReason, live } from "./transport";

export type { Disconnect } from "./transport";
type GameTiming = (end: number, now: number) => { clockOffset?: number; awaitingSample: boolean; lower: number; upper: number; earliestEnd: number; midpointEnd: number };
export type Link = { gameFinish?: { roundId: string; end: number; at: number }; gameTiming?: GameTiming; view?: TournamentView; clock: RoomClock; reconnecting: boolean; expired?: () => boolean; refresh?: () => void; race?: (msg: RelayMessage) => void };
type Credential = Control | Seat;

export function validState(access: Credential, data: TournamentView) {
  return !!data && data.role === access.role && sameRoom(access, data) && Array.isArray(data.roster) &&
    !!data.match?.config && enabledForTournament(data.match.config) && Number.isSafeInteger(data.revision) && Number.isFinite(data.closesAt);
}

// One channel per role. Closing the organizer channel must not interrupt
// the player on this screen. No ticket or proof goes in the socket URL.
export function connect(access: Credential, emit: (link: Link) => void, end: (cause: Disconnect) => void, watch?: SeatWatch) {
  const owner = new AbortController();
  let socket: WebSocket | undefined;
  let timer: number;
  let heartbeat: number;
  let measurement: number;
  let expected: number;
  let watchTimer: number;
  let hiddenAt: number | undefined;
  let failures = 0;
  let latest: TournamentView | undefined;
  const clock = new RoomClock();
  const bindWatch = attachWatch(clock, owner.signal, watch);

  // Keep the proven cutoff through clock.reset(), including a pong
  // immediately followed by disconnect before the next game tick.
  let gameFinish: Link["gameFinish"];
  // Even when a frame cannot update the clock or replace the view, its
  // timestamp can prove this round ended. Never project that time forward.
  const recordEnd = (game: TournamentView["game"], serverMs: number, received: number) => {
    if (gameFinish && game && game.roundId === gameFinish.roundId &&
        game.endsAt === gameFinish.end && serverMs >= gameFinish.end) {
      gameFinish.at = Math.min(gameFinish.at, received);
    }
  };
  const rememberFinish = (serverMs: number, received: number) => {
    const game = latest?.game;
    if (access.role !== "player" || !game) return;
    const {endsAt:end, roundId} = game;
    if (gameFinish?.end !== end || gameFinish.roundId !== roundId) gameFinish = {roundId, end, at:Infinity};
    recordEnd(game, serverMs, received);
    // A single reply can prove time-up even while start calibration is pending.
    const at = clock.latestLocal(end);
    if (at < gameFinish.at && clock.lowerBound(at) >= end) gameFinish.at = at;
  };

  const disconnect = () => {
    window.clearInterval(heartbeat);
    window.clearTimeout(watchTimer);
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
      let authWall = 0;
      // Display only. Pair each server timestamp with its own request on
      // this socket. A tighter probe can correct a slow authentication.
      let elapsed: () => number;
      // A monotonic clock may stop during sleep. Project each upper bound
      // from its own send time including sleep, so a fresh probe can narrow
      // it without adding earlier network delays or pauses a second time.
      const gameClock = new RoomClock();
      // Date can jump independently of the room. Use a change in the
      // clock difference only to invalidate probes sent before it. Keep
      // the reference fixed through sub-millisecond rounding noise.
      const clockOffset = () => Date.now() - performance.now();
      let reference: number;
      let generation = 0;
      let confirmed = 0;
      const observeClock = () => {
        const offset = clockOffset();
        if (!Object.is(offset, reference) && !(Math.abs(offset - reference) <= 1)) {
          reference = offset;
          generation++;
        }
        return generation;
      };
      const gameTiming: GameTiming = (end, now) => {
        const at = elapsed();
        const lower = clock.lowerBound(now);
        const upper = gameClock.upperBound(at);
        return {
          awaitingSample: observeClock() !== confirmed || !Number.isFinite(reference),
          clockOffset: reference,
          lower,
          // Inconsistent samples cannot establish that time remains.
          upper: upper >= lower ? upper : Infinity,
          earliestEnd: now + (gameClock.earliestLocal(end) - at),
          midpointEnd: now + (gameClock.local(end) - at),
        };
      };
      let serverAtStart = Infinity;
      let provisional = false;
      const lifetime = (view: TournamentView) => Math.min(
        Math.min(clock.earliestLocal(view.closesAt), clock.local(view.closesAt)) - performance.now(),
        view.closesAt - clock.lowerBound(),
        view.closesAt - serverAtStart - elapsed(),
      );
      let lastReply = performance.now();
      let syncing = false;
      const send = (up: LiveUp) => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        try { ws.send(JSON.stringify(up)); } catch { reconnect(); }
      };
      // Keep a bounded history on this socket even if another heartbeat
      // overtakes a late reply. Only timely samples can refresh the link.
      const pending = new Map<number, {wall: number; at: number; generation: number}>();
      const timeout = 2 * LIVE_HEARTBEAT;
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
        if (pending.size >= 16) pending.delete(pending.keys().next().value!);
        pending.set(sent, {wall: Date.now(), at: elapsed(), generation: observeClock()});
        previous = sent;
        send({ type: "ping", sent });
        if (socket === ws && !clock.ready && retryDelay < LIVE_HEARTBEAT) {
          measurement = window.setTimeout(() => {
            retryDelay *= 2;
            ping();
          }, retryDelay);
        }
      };
      const resync = (expired = false, wait = LIVE_HEARTBEAT) => {
        if (socket !== ws) return;
        // Only an uncertain deadline may be reconsidered by the initial
        // probes. A sequence gap still requires a replacement state.
        provisional = expired && !clock.ready && latest?.phase === "published";
        if (syncing) return;
        syncing = true;
        window.clearTimeout(watchTimer);
        window.clearTimeout(expected);
        // Even the first frame may require a sync. Retire the handshake
        // timeout before replacing it with the sync timeout.
        window.clearTimeout(timer);
        timer = window.setTimeout(reconnect, wait);
        emit({ clock, reconnecting: true });
        send({ type: "sync" });
      };
      const checkExpiry = () => {
        if (latest && !syncing && !(lifetime(latest) > 0)) resync(true);
      };
      // Expire the board independently of the network watchdog. Keep the
      // state and input channel alive, including during a slow handoff.
      const display = (view: TournamentView) => {
        window.clearTimeout(watchTimer);
        const publish = (visible: TournamentView) => {
          if (socket !== ws || syncing || view !== latest) return;
          if (!(lifetime(view) > 0)) return resync(true);
          emit({
            clock, gameFinish, view: visible, reconnecting: false, race: send,
            // Turn.sync can reach the cutoff between receipt and layout.
            // Arm the same retry from the exact bounds that held the start.
            gameTiming: (end, now) => {
              const timing = gameTiming(end, now);
              if (view === latest && socket === ws && !syncing && view.game?.endsAt === end &&
                  timing.lower < end && (timing.awaitingSample || timing.upper >= end) && lifetime(view) > 0) {
                recheckGame = true;
                probeGame(view.game.roundId);
              }
              return timing;
            },
            expired: () => socket !== ws || syncing || view !== latest || !(lifetime(view) > 0),
            refresh: () => { if (!syncing && view === latest) resync(!(lifetime(view) > 0)); },
          });
        };
        const race = view.race;
        const limit = watchWindow(view, clock);
        if (limit && race) {
          const hide = () => {
            // A slow handshake alone may span the handoff. Hide now,
            // but let the first bounded samples prove it is still ahead.
            if (clock.ready || clock.lowerBound() >= limit.countdownAt) hiddenAt = limit.countdownAt;
            publish({...view, race:{...race, watch:undefined}});
          };
          if (hiddenAt === limit.countdownAt || !limit.before) return hide();
          if (race.watch) watchTimer = window.setTimeout(hide, Math.ceil(limit.remaining));
        }
        publish(view);
      };
      let recheckGame = false;
      let probedRound: string | undefined;
      let probedGeneration = -1;
      // A ping sent before sleep cannot confirm the current clock.
      const probeGame = (roundId: string) => {
        if ((probedRound === roundId && probedGeneration === generation) ||
            pending.get(previous)?.generation === generation) return;
        probedGeneration = generation;
        probedRound = roundId;
        ping();
      };
      const uncertainGame = (end: number) => {
        const {lower, upper, awaitingSample} = gameTiming(end, performance.now());
        return lower < end && (awaitingSample || upper >= end);
      };
      const ready = (view: TournamentView) => {
        // A state authorized before the deadline can arrive after it.
        // Use the earliest possible close, including on the first frame.
        // During a sync, stale replies must not restart its timeout.
        const left = lifetime(view);
        if (!(left > 0)) return resync(true);
        bindWatch(view);
        provisional = false;
        window.clearTimeout(timer);
        syncing = false;
        failures = 0;
        window.clearTimeout(expected);
        // A cup may start before replies close. Older series frames only
        // prove the rest ended when the director can already start.
        const breakConfirmed = view.cup ? view.cup.current?.replyClosed :
          view.series && (view.series.restElapsed === true || view.canStart);
        const transition = view.phase === "lobby" ? view.startBy :
          view.phase === "break" ? (breakConfirmed ? view.startBy :
            view.breakTransition ?? view.cup?.current?.replyBy ?? view.series?.resumeAt) :
          view.phase === "playing" && view.race ? relayTiming(view.race.firstStartsAt, view.race.leg).endsAt :
          view.phase === "playing" ? view.game?.endsAt :
          view.phase === "saving" && view.game ? view.game.endsAt + LIVE_GRACE + 1000 : undefined;
        const remaining = (transition ?? Infinity) - clock.now();
        // Allow for an upcoming phase signal, but never extend visibility
        // past the last confirmed room deadline while waiting for it.
        const next = remaining > 0 ? remaining + 500 : LIVE_HEARTBEAT;
        expected = window.setTimeout(() => {
          const expired = !(lifetime(view) > 0);
          // A break update can take as long as a valid probe. Keep the
          // controls hidden until a state arrives, even if all probes finish.
          const awaitingBreak = view.phase === "break" && !breakConfirmed && !expired;
          if (expired) flushSync(() => resync(true));
          else resync(false, awaitingBreak ? timeout : LIVE_HEARTBEAT);
        }, Math.ceil(Math.min(left, next)));
        // The director can confirm the roster or start as soon as the
        // lobby is visible. Its clock is independent of any playing seat.
        if (access.role === "director" && (view.phase === "lobby" || view.phase === "break") && !clock.ready) return;
        const game = view.game;
        recheckGame = access.role === "player" && view.phase === "playing" && !game?.receipt && !!game?.words?.length &&
          clock.ready && uncertainGame(game.endsAt);
        display(view);
        if (recheckGame && game) probeGame(game.roundId);
      };
      timer = window.setTimeout(reconnect, LIVE_HEARTBEAT * 2);
      ws.onopen = () => {
        if (socket !== ws) return;
        authWall = startWatchTiming(clock);
        const request = startRequestClock();
        authenticatedAt = request.requestedAt;
        reference = clockOffset();
        elapsed = request.elapsed;
        send({ type: "auth", ticket: reply.ticket });
        if (socket !== ws) return;
        heartbeat = window.setInterval(() => {
          if (performance.now() - lastReply >= timeout) return reconnect();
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
          const probe = pending.get(message.sent);
          pending.delete(message.sent);
          if (!probe) return checkExpiry();
          if (received - message.sent >= timeout) {
            recordEnd(latest?.game, message.now, received);
            return checkExpiry();
          }
          sampleWatchTiming(clock, probe.wall, message.now);
          serverAtStart = Math.min(serverAtStart, message.now - probe.at);
          lastReply = received;
          const measured = clock.ready;
          if (probe.generation === observeClock()) confirmed = generation;
          gameClock.measure(probe.at, message.now, elapsed());
          clock.measure(message.sent, message.now, received);
          rememberFinish(message.now, received);
          checkExpiry();
          // An older reply must not cancel the latest probe's retry.
          if (!clock.ready) {
            if (message.sent === previous) ping();
            return;
          }
          // After initial sync the timer may be a fresh ping deferred
          // by one tick because its timestamp would repeat the old one.
          if (!measured) window.clearTimeout(measurement);
          if (!measured && latest && (!syncing || provisional)) ready(latest);
          else if (recheckGame && latest?.game && !syncing) {
            // Re-evaluate the current frame without moving its sync timer.
            if (clock.upperBound() >= latest.closesAt) return resync();
            recheckGame = uncertainGame(latest.game.endsAt);
            if (recheckGame && confirmed !== generation) probeGame(latest.game.roundId);
            if (!recheckGame || latest.race?.watch) display(latest);
          } else if (latest?.race?.watch && !syncing) display(latest);
          return;
        }
        if (message.type !== "state" || !validState(access, message.view) || !Number.isSafeInteger(message.sequence)) {
          return reconnect();
        }
        recordEnd(message.view.game, message.now, received);
        if (latest && message.sequence <= sequence && !syncing) return checkExpiry();
        if (latest && message.sequence > sequence + 1 && !syncing) {
          sequence = message.sequence;
          resync();
          return;
        }
        if (syncing && message.sequence < sequence) return;
        sequence = message.sequence;
        if (!latest) {
          serverAtStart = message.now;
          sampleWatchTiming(clock, authWall, message.now);
          gameClock.reset({ sentMs: 0, serverMs: message.now });
          clock.reset({ sentMs: authenticatedAt, serverMs: message.now });
        }
        clock.estimate(message.now, received);
        // Subsequent pushes have no matching request. Their timestamp
        // can advance the estimate, never restart the elapsed interval.
        serverAtStart = Math.max(serverAtStart, message.now - elapsed());
        if (!latest) {
          lastReply = received;
          ping();
          if (socket !== ws) return;
        }
        latest = message.view;
        rememberFinish(message.now, received);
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

export function useRoom(access: Credential, onEnd: (cause: Disconnect) => void, watch?: SeatWatch) {
  const [link, setLink] = useState<Link>();
  const latest = useRef<Link | undefined>(undefined);
  const callback = useRef(onEnd);
  callback.current = onEnd;
  useLayoutEffect(() => {
    const receive = (next: Link | undefined) => {
      latest.current = next;
      setLink(next);
    };
    const stop = connect(access, receive, cause => callback.current(cause), watch);
    const pagehide = () => { stop(); receive(undefined); };
    window.addEventListener("pagehide", pagehide);
    return () => {
      window.removeEventListener("pagehide", pagehide);
      stop();
    };
  }, [access, watch]);
  // A sync or a newer state may already be queued. In that case
  // refresh is a no-op and the pending update alone can miss paint.
  const expire = useCallback(() => {
    link?.refresh?.();
    setLink(latest.current === link ? undefined : latest.current);
  }, [link]);
  // A deadline can pass between render and commit, even on a parent
  // update. Layout updates already run before paint.
  useLayoutEffect(() => {
    if (link?.expired?.()) expire();
  });
  useLayoutEffect(() => {
    if (!link?.expired) return;
    let frame: number;
    const check = () => {
      window.cancelAnimationFrame(frame);
      if (!link.expired?.()) {
        frame = window.requestAnimationFrame(check);
        return;
      }
      flushSync(expire);
    };
    frame = window.requestAnimationFrame(check);
    const remove = onResume(check);
    return () => {
      remove();
      window.cancelAnimationFrame(frame);
    };
  }, [link, expire]);
  return link?.expired?.() ? undefined : link;
}
