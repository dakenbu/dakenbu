import { PRESET_PACKS } from "../../shared/presets";
import type { ExchangeConfig, ExchangeTeam } from "../../shared/exchange";
import { relayDeadline } from "../../shared/relay-rules";
import { LOBBY_BLOCKERS } from "../../shared/temporary-entry";
import { TEMP_FINISH_WINDOW, TEMP_LIFETIME, type LiveAction, type LiveHistory, type LiveView, type SeatNotice } from "../../shared/room-live";
import { ExchangeMatch } from "./exchange-match";
import { RelayMatch, type RelayConnected } from "./relay-match";
import type { LiveMeter } from "./metrics";
import { freezePack } from "./pack";
import { Progress } from "./progress";
import {
  action, advance, AFTER_COLLECTION, disconnected, finishedRound, heartbeat, MIN_REVEAL_DELAY, nextDeadline, openLobby, standings,
  startRound, viewFor, type FinishedRound, type Game, type RoomState, type Viewer,
} from "./round";

function preset(id: string, now: number) {
  const pack = PRESET_PACKS.find(p => p.id === id)!;
  return freezePack({
    id, title: pack.title, words: pack.words.map((word, i) => ({ ...word, id: id + "-w-" + (i + 1) })),
  }, now);
}

// The whole book lives with the open invite, never with an account or D1.
// The same clock is advanced for timers, HTTP, socket messages and disconnects.
export class TemporaryPractice {
  readonly state: RoomState = { version: 0 };
  readonly expiresAt: number;
  private exchange?: ExchangeMatch;
  relay?: RelayMatch;
  pack: ReturnType<typeof preset>;
  progress = new Progress();
  private history: FinishedRound[] = [];
  // A key means the guest was in a revealed round. Even a player
  // without an accepted score can read that round's standings.
  private best = new Map<string, number | undefined>();
  private names = new Map<string, string>();
  private notices = new Map<string, SeatNotice>();
  private director?: { id: string; tab: string; online: boolean; activeUntil: number };
  private away = new Map<number, number>();
  private offline = new WeakSet<Game["players"][number]>();
  private openedAt: number;
  private closesAt: number;
  private readOnly = false;
  private missedStart = false;

  constructor(packId: string, now: number, expiresAt: number, private meter?: LiveMeter, private code?: string,
    exchange?: ExchangeConfig) {
    this.expiresAt = expiresAt;
    this.closesAt = expiresAt - TEMP_FINISH_WINDOW;
    if (exchange) this.exchange = new ExchangeMatch(exchange);
    this.openedAt = now;
    this.pack = preset(packId, now);
    openLobby(this.state, this.pack, now, { expiresAt });
    this.meter?.open(this.state, now);
  }

  get lastStart() {
    if (!this.exchange) return this.expiresAt - TEMP_FINISH_WINDOW;
    const { mode, teamSize, signupMinutes } = this.exchange.config;
    const createdAt = this.expiresAt - TEMP_LIFETIME;
    const signup = createdAt + signupMinutes * 60_000;
    return mode === "relay" ? Math.min(signup, relayDeadline(createdAt, teamSize)) : signup;
  }

  get isExchange() { return !!this.exchange; }
  get isRelay() { return this.exchange?.config.mode === "relay"; }
  get exchangeFull() { return this.exchange?.filled; }

  checkReady(now: number) {
    if (!this.meter) return;
    const lobby = this.state.round;
    if (this.exchange && (lobby?.kind !== "lobby" || this.directorSeatElsewhere() ||
        this.exchange.startError(lobby, this.exchange.revision))) return;
    this.meter.checkReady(this.state, now);
  }

  get closedForEntry() {
    const round = this.state.round;
    // Even the earliest possible reveal leaves no time to recruit again.
    return this.readOnly || (round?.kind === "game" && (round.revealAt ?? round.endsAt + MIN_REVEAL_DELAY) >= this.lastStart);
  }

  get inviteDeadline() {
    // Keep credentials usable across a last-second start, even for a
    // disconnected player. Once the final game is known, tighten the limit.
    return this.closedForEntry ? this.closesAt : this.expiresAt;
  }

  // A suspended Worker may handle the host's last heartbeat timeout and
  // reveal in one event. Start the grace period from the later actual instant.
  private get hostDeadline() {
    const reveal = this.relay?.revealedAt ?? this.exchange?.result?.notice.at;
    return reveal === undefined ? Infinity : Math.max(reveal, this.director?.activeUntil ?? reveal) + TEMP_FINISH_WINDOW;
  }

  private get closeDeadline() {
    // The exact signup cutoff is inclusive. Starting a match consumes the
    // only start, so there is no reason to extend its result by a tick.
    if (this.exchange) return this.readOnly ? Math.min(this.closesAt, this.hostDeadline) : this.lastStart + 1;
    return Math.max(this.closesAt, this.lastStart + 1);
  }

  get deadline() {
    const { state } = this;
    if (this.relay) return Math.min(this.closeDeadline, this.relay.deadline);
    return Math.min(this.closeDeadline, nextDeadline(state),
      state.round?.kind === "game" && !state.round.revealAt && !this.closedForEntry ? this.lastStart - AFTER_COLLECTION : Infinity,
      state.round?.kind === "lobby" ? this.lastStart + 1 : Infinity, ...this.away.values());
  }

  // False means the invite is dead. Its caller must release all connections
  // and drop this object, including the standings and the guest identities.
  advance(now: number, connected?: RelayConnected) {
    const { state } = this;
    if (now >= this.closeDeadline) return false;
    if (this.relay) {
      const finished = this.relay.advance(now, connected);
      if (finished) this.meter?.reveal(finished);
      return now < this.hostDeadline;
    }
    const before = state.round?.kind === "lobby" ? state.round.seats : undefined;
    advance(state, now, (result, game) => {
      this.notices.clear();
      this.meter?.reveal(game);
      this.exchange?.reveal(result, this.closesAt);
      this.history.push(finishedRound(result));
      for (const { memberId, score } of result.players) {
        const previous = this.best.get(memberId);
        this.best.set(memberId, score ? Math.max(score.score, previous ?? 0) : previous);
      }
    });
    if (now >= this.hostDeadline) return false;
    const result = state.result;
    if (result?.reopen) {
      if (this.exchange || now >= this.lastStart || result.revealedAt >= this.lastStart) {
        result.reopen = false;
        this.readOnly = true;
        return true;
      }
      this.progress = new Progress();
      this.openedAt = result.revealedAt;
      this.pack = preset(result.packId, result.revealedAt);
      openLobby(state, this.pack, result.revealedAt, { expiresAt: this.expiresAt });
      advance(state, now);
    }
    const lobby = state.round;
    if (!lobby) return this.readOnly;
    // Until collection ends, each missing receipt pushes the earliest
    // possible reveal later. A reveal at the cutoff cannot reopen a lobby.
    if (lobby.kind === "game" && !lobby.revealAt && !this.closedForEntry && now + AFTER_COLLECTION >= this.lastStart) {
      this.readOnly = true;
      state.version++;
    }
    if (lobby.kind === "lobby") {
      if (before && before.length > lobby.seats.length) {
        for (const seat of before) if (!lobby.seats.includes(seat)) {
          this.notices.set(seat.memberId, "expired");
          this.exchange?.setTeam(seat.memberId);
          this.away.delete(seat.seatVersion);
        }
      }
      for (const [version, at] of this.away) {
        if (now < at) continue;
        this.away.delete(version);
        const i = lobby.seats.findIndex(s => s.seatVersion === version);
        if (i !== -1) {
          this.notices.set(lobby.seats[i].memberId, "disconnected");
          this.exchange?.setTeam(lobby.seats[i].memberId);
          lobby.seats.splice(i, 1);
          state.version++;
        }
      }
      if (now > this.lastStart) {
        // Only a completed late start can leave time for history here.
        // Two minutes from reveal is always later than two from acceptance.
        this.readOnly = true;
        this.missedStart = true;
        delete state.round;
        state.version++;
        this.away.clear();
        this.notices.clear();
      }
    }
    return true;
  }

  viewer(guest: string, tab: string, owner: boolean): Viewer {
    return { member: { id: guest, nickname: this.names.get(guest) ?? "" }, tab, owner };
  }

  // Only a live connection to the original playing page makes "return to
  // that tab" actionable. A reload creates a new page, even in the same tab.
  private setPlayerOffline(viewer: Viewer, offline: boolean) {
    const game = this.state.round;
    if (game?.kind !== "game" || game.collecting) return;
    const player = game.players.find(p => p.memberId === viewer.member?.id && p.tab === viewer.tab);
    if (!player || player.receipt || this.offline.has(player) === offline) return;
    if (offline) this.offline.add(player);
    else this.offline.delete(player);
    this.state.version++;
  }

  connect(viewer: Viewer, now: number, activeUntil = Infinity) {
    this.setPlayerOffline(viewer, false);
    this.relay?.unready(viewer);
    if (viewer.owner && viewer.member) {
      if (!this.director?.online || this.director.tab !== viewer.tab) this.state.version++;
      this.director = { id: viewer.member.id, tab: viewer.tab, online: true, activeUntil };
    }
    if (this.hostingElsewhere(viewer)) return;
    const lobby = this.state.round;
    if (lobby?.kind === "lobby") {
      for (const seat of lobby.seats) {
        const here = seat.memberId === viewer.member?.id && seat.tab === viewer.tab;
        if (!viewer.owner && !here) continue;
        const owner = viewer.owner && here;
        if (seat.owner !== owner) {
          seat.owner = owner;
          this.state.version++;
        }
      }
    }
    disconnected(this.state, viewer, now, false);
    this.ping(viewer, now, activeUntil);
  }

  ping(viewer: Viewer, now: number, activeUntil = Infinity) {
    if (this.hostingElsewhere(viewer)) return;
    if (this.director && this.isDirector(viewer)) this.director.activeUntil = activeUntil;
    heartbeat(this.state, viewer, now);
    const lobby = this.state.round;
    if (lobby?.kind === "lobby") {
      const seat = lobby.seats.find(s => s.tab === viewer.tab && s.memberId === viewer.member?.id);
      if (seat) this.away.delete(seat.seatVersion);
    }
  }

  disconnect(viewer: Viewer, now: number) {
    this.setPlayerOffline(viewer, true);
    this.relay?.unready(viewer);
    if (viewer.owner && this.director?.online && this.director.tab === viewer.tab) {
      this.director.online = false;
      this.director.activeUntil = Math.min(this.director.activeUntil, now);
      this.state.version++;
    }
    if (this.hostingElsewhere(viewer)) return;
    const lobby = this.state.round;
    if (lobby?.kind === "lobby") {
      const seat = lobby.seats.find(s => s.tab === viewer.tab && s.memberId === viewer.member?.id);
      if (seat) this.away.set(seat.seatVersion, now + 10_000);
    }
    disconnected(this.state, viewer, now, false);
  }

  isDirector(viewer: Viewer) {
    return viewer.owner && !!this.director?.online && this.director.tab === viewer.tab && this.director.id === viewer.member?.id;
  }

  private hostingElsewhere(viewer: Viewer) {
    return !!this.director && this.director.id === viewer.member?.id && this.director.tab !== viewer.tab;
  }

  private directorSeatElsewhere() {
    const round = this.state.round;
    const host = this.director;
    return !!host && round?.kind === "lobby" && round.seats.some(s => s.memberId === host.id && s.tab !== host.tab);
  }

  act(viewer: Viewer, id: string, op: Exclude<LiveAction, "join">, now: number, seatVersion?: number, missed?: true) {
    if (this.relay) {
      if (op === "transfer" && this.hostingElsewhere(viewer)) return "別のタブで進行中です。";
      return this.relay.act(viewer, id, op, now, seatVersion, missed);
    }
    if (missed) return "リレーの打鍵は始まっていません。";
    const round = this.state.round;
    // Moving the host controls never moves the right to play a game that
    // has already started. In the lobby only the new host tab may act.
    if (round?.kind === "lobby" && this.hostingElsewhere(viewer)) return "別のタブで進行中です。";
    const seat = round?.kind === "lobby" && round.seats.find(s => s.memberId === viewer.member?.id);
    const prior = seat && seat.seatVersion;
    // Leaving and rejoining the same recruitment creates a different seat.
    if (op === "transfer" && (!prior || prior !== seatVersion)) return "自分の席が変わりました。最新の待機状況を確認してください。";
    const problem = action(this.state, id, viewer, op, now, seatVersion);
    if (!problem && seat && (op === "transfer" || (op === "leave" && seatVersion === prior))) {
      if (op === "leave") this.exchange?.setTeam(seat.memberId);
      this.away.delete(prior as number);
      this.notices.delete(seat.memberId);
    }
    return problem;
  }

  join(viewer: Viewer, id: string, nickname: string | undefined, now: number, team?: ExchangeTeam, leg?: number) {
    if (this.hostingElsewhere(viewer)) return "別のタブで進行中です。";
    const member = viewer.member!;
    if (this.exchange && (this.state.round?.kind !== "lobby" || this.state.round.id !== id)) {
      return "この交流戦の募集は終了しました。";
    }
    const rejected = this.exchange?.checkJoin(member.id, team, leg);
    if (rejected) {
      if (rejected.full) this.meter?.count("full", now);
      return rejected.message;
    }
    if (!this.exchange && (team || leg !== undefined)) return "現在は全体練習の参加を受け付けています。";
    const name = this.names.get(member.id) ?? nickname;
    if (!name) return "ニックネームを入力してください。";
    if (nickname && name !== nickname) return "このルームではすでに名前が決まっています。表示された名前で参加してください。";
    const candidate = { ...viewer, member: { ...member, nickname: name } };
    const problem = action(this.state, id, candidate, "join", now);
    if (problem) return problem;
    this.exchange?.setTeam(member.id, team, leg);
    if (!viewer.owner && !this.names.has(member.id)) this.meter?.invited(now);
    member.nickname = name;
    this.names.set(member.id, name);
    this.notices.delete(member.id);
  }

  confirm(viewer: Viewer, id: string, revision: number) {
    const lobby = this.state.round;
    if (!this.exchange || lobby?.kind !== "lobby" || lobby.id !== id) return "この交流戦の募集は終了しました。";
    if (this.hostingElsewhere(viewer) || (viewer.owner && !this.isDirector(viewer))) return "進行中のタブで確認してください。";
    const confirmed = this.exchange.confirm(lobby, viewer, revision);
    if (confirmed !== true) return confirmed;
    this.state.version++;
  }

  // This cancels recruitment, not a match in progress. Everyone opts into
  // the fresh practice separately. Previously issued actions keep the old ID.
  practice(id: string, revision: number) {
    const lobby = this.state.round;
    if (!this.exchange || this.exchange.revision !== revision || lobby?.kind !== "lobby" || lobby.id !== id) {
      return "募集の状況が変わりました。もう一度確認してください。";
    }
    if (this.exchange.filled) return "すでに全チームの人数がそろっています。";
    this.exchange = undefined;
    this.state.round = { ...lobby, id: crypto.randomUUID(), seats: [] };
    this.away.clear();
    this.notices.clear();
    this.state.version++;
  }

  start(id: string, now: number, revision?: number) {
    if (now > this.lastStart) return "スタートの受付を終了しました。";
    if (this.directorSeatElsewhere()) return LOBBY_BLOCKERS.elsewhere;
    const lobby = this.state.round;
    if (lobby?.kind === "lobby" && lobby.id === id) {
      const rejected = this.exchange?.startError(lobby, revision);
      if (rejected) return rejected;
      if (lobby.seats.some(s => s.owner && s.unreadySince !== null)) return LOBBY_BLOCKERS.preparing;
      if (lobby.seats.filter(s => s.unreadySince === null).length < 2) return LOBBY_BLOCKERS.tooFew;
    }
    const problem = startRound(this.state, id, this.pack, now);
    if (!problem) {
      if (lobby?.kind === "lobby") {
        for (const s of lobby.seats) if (s.unreadySince !== null) this.notices.set(s.memberId, "unready");
      }
      this.meter?.start(this.state, now);
      if (this.exchange) this.readOnly = true;
      // Reserve through the anchor's turn once, never at each handoff.
      if (this.exchange && this.isRelay) {
        this.relay = new RelayMatch(this.state, this.state.round as Game, this.pack, this.exchange, now,
          this.expiresAt - TEMP_LIFETIME);
        this.closesAt = this.relay.closesAt;
        this.notices.clear();
      } else this.closesAt = Math.max(this.closesAt, now + TEMP_FINISH_WINDOW);
      this.away.clear();
    }
    return problem;
  }

  changePack(id: string, packId: string) {
    if (this.exchange) return "交流戦の問題集は変更できません。";
    const lobby = this.state.round;
    if (lobby?.kind !== "lobby" || lobby.id !== id) return "募集が変わりました。最新の状況を確認してください。";
    if (lobby.seats.length) return LOBBY_BLOCKERS.occupied;
    if (lobby.packId === packId) return;
    this.pack = preset(packId, this.openedAt);
    // It is still the same round. A returning player needs the reason
    // their seat was released until rejoining or the following reveal.
    // Replace the round ID, not its deadlines. Stale joins must be rejected.
    lobby.id = crypto.randomUUID();
    lobby.packId = packId;
    lobby.title = this.pack.title;
    this.state.version++;
  }

  remove(id: string, seatVersion: number) {
    const lobby = this.state.round;
    if (lobby?.kind !== "lobby" || lobby.id !== id) return "募集が終了しました。";
    const i = lobby.seats.findIndex(s => s.seatVersion === seatVersion && !s.owner);
    if (i < 0) return "待機状況が変わりました。";
    const memberId = lobby.seats[i].memberId;
    this.exchange?.setTeam(memberId);
    this.notices.set(memberId, this.director?.id === memberId ? "released" : "removed");
    lobby.seats.splice(i, 1);
    this.away.delete(seatVersion);
    this.state.version++;
  }

  view(viewer: Viewer): LiveView {
    const view = viewFor(this.state, viewer, this.progress.total);
    const lobby = this.state.round;
    if (view.round?.kind === "lobby") {
      view.round.expiresAt = this.lastStart;
      if (lobby?.kind === "lobby" && view.round.seat === "elsewhere") {
        view.round.seatVersion = lobby.seats.find(s => s.memberId === viewer.member?.id)?.seatVersion;
      }
      if (this.directorSeatElsewhere()) view.round.canStart = false;
    }
    if (viewer.owner && lobby?.kind === "lobby" && view.round?.kind === "lobby") {
      view.round.roster?.forEach((row, i) => { row.seatVersion = lobby.seats[i].seatVersion; });
    }
    if (this.exchange) {
      if (lobby?.kind === "lobby" && view.round?.kind === "lobby") this.exchange.lobbyView(lobby, view.round);
      if (lobby?.kind === "game" && view.round?.kind === "game") this.exchange.gameView(lobby, view.round, viewer);
      // A one-round match stays visible until close, including after the
      // ordinary ten-minute live result expires. Apply the same visibility.
      if (this.exchange.result) {
        view.result ??= standings(this.history[0], viewer);
        if (view.result) view.result.exchange = this.exchange.resultFor(viewer);
      }
    }
    const me = viewer.member?.id;
    if (view.round?.kind === "game" && view.round.participant && !view.round.canPlay && !view.round.receipt &&
        lobby?.kind === "game" && !lobby.collecting) {
      const player = lobby.players.find(p => p.memberId === me);
      if (player && !this.offline.has(player)) view.round.playingElsewhere = true;
    }
    // A tab opened before the first join can share a guest identity with
    // another connected tab. Always project the name registered in this room.
    view.nickname = me ? this.names.get(me) : undefined;
    view.temporary = {
      expiresAt: this.inviteDeadline,
      closesAt: this.director?.online ? this.closesAt : Math.min(this.closesAt, this.hostDeadline),
      code: this.code,
      closed: this.closedForEntry,
      missedStart: this.missedStart || undefined,
      hostAway: !this.director?.online,
      hostingElsewhere: this.hostingElsewhere(viewer),
      seatNotice: me ? this.notices.get(me) : undefined,
      hasHistory: this.relay ? this.relay.hasHistory(viewer) : viewer.owner ? this.history.length > 0 : !!me && this.best.has(me),
      best: me ? this.best.get(me) : undefined,
    };
    this.relay?.project(viewer, view);
    return view;
  }

  read(viewer: Viewer): LiveHistory {
    if (this.relay) return this.relay.read(viewer);
    const results = this.history.flatMap(result => {
      const visible = standings(result, viewer);
      if (visible && this.exchange?.result) visible.exchange = this.exchange.resultFor(viewer);
      return visible ? [visible] : [];
    });
    return { results: results.reverse() };
  }
}
