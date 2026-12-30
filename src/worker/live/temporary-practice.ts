import { TemporaryFixed, temporaryDraw, type FixedConnection } from "./temporary-fixed";
import { PRESET_PACKS } from "../../shared/presets";
import type { CupConfig } from "../../shared/cup";
import type { ExchangeConfig, ExchangeTeam } from "../../shared/exchange";
import { relayDeadline } from "../../shared/relay-rules";
import { seriesDeadline } from "../../shared/series-rules";
import { LOBBY_BLOCKERS } from "../../shared/temporary-entry";
import { TEMP_FINISH_WINDOW, TEMP_LIFETIME, type LiveAction, type LiveHistory, type LiveView, type SeatNotice } from "../../shared/room-live";
import { CupMatch } from "./cup-match";
import { ExchangeMatch } from "./exchange-match";
import { RELAY_LEAD } from "../../shared/relay";
import { RelayMatch, type RelayConnected } from "./relay-match";
import { SeriesMatch } from "./series-match";
import type { LiveMeter } from "./metrics";
import { freezePack } from "./pack";
import { Progress } from "./progress";
import {
  action, advance, AFTER_COLLECTION, disconnected, finishedRound, heartbeat, MIN_REVEAL_DELAY, nextDeadline, openLobby, standings,
  startRound, viewFor, type FinishedRound, type Game, type RoomState, type Viewer,
} from "./round";

function originalPreset(id: string) {
  const pack = PRESET_PACKS.find(p => p.id === id)!;
  return {
    id, title: pack.title, words: pack.words.map((word, i) => ({ ...word, id: id + "-w-" + (i + 1) })),
  };
}

export function preset(id: string, now: number) {
  return freezePack(originalPreset(id), now);
}

// The whole book lives with the open invite, never with an account or D1.
// The same clock is advanced for timers, HTTP, socket messages and disconnects.
export class TemporaryPractice {
  readonly state: RoomState = { version: 0 };
  readonly expiresAt: number;
  private exchange?: ExchangeMatch;
  private cup?: CupMatch;
  private series?: SeriesMatch;
  relay?: RelayMatch;
  readonly fixedDraw?: ReturnType<typeof temporaryDraw>;
  fixed?: TemporaryFixed;
  pack: ReturnType<typeof preset>;
  progress = new Progress();
  private history: FinishedRound[] = [];
  // A key means the guest was in a revealed round. Even a player
  // without an accepted score can read that round's standings.
  private best = new Map<string, number | undefined>();
  private names = new Map<string, string>();
  private notices = new Map<string, SeatNotice>();
  private director?: { id: string; tab: string; online: boolean; lastSeen: number; activeUntil: number };
  private away = new Map<number, number>();
  private offline = new WeakSet<Game["players"][number]>();
  private openedAt: number;
  private closesAt: number;
  private readOnly = false;
  private missedStart = false;

  constructor(packId: string, now: number, expiresAt: number, private meter?: LiveMeter, private code?: string,
    exchange?: ExchangeConfig, cup?: CupConfig) {
    this.expiresAt = expiresAt;
    this.closesAt = expiresAt - TEMP_FINISH_WINDOW;
    if (exchange) this.exchange = new ExchangeMatch(exchange);
    if (cup) this.cup = new CupMatch(cup, this.state);
    this.openedAt = now;
    if (exchange?.wordsPerLeg !== undefined) {
      this.pack = originalPreset(packId);
      this.fixedDraw = temporaryDraw(exchange, this.pack, expiresAt - TEMP_LIFETIME);
      if (!this.fixedDraw) throw new Error("固定題数リレーのお題が不足しています。");
    } else this.pack = preset(packId, now);
    openLobby(this.state, this.pack, now, { expiresAt });
    this.meter?.open(this.state, now);
  }

  get lastStart() {
    if (this.fixedDraw) return this.fixedDraw.startBy;
    if (this.cup && !this.cup.started) return this.expiresAt - TEMP_LIFETIME + this.cup.config.signupMinutes * 60_000;
    if (!this.exchange) return this.expiresAt - TEMP_FINISH_WINDOW;
    const { mode, teamSize, signupMinutes } = this.exchange.config;
    const createdAt = this.expiresAt - TEMP_LIFETIME;
    const signup = createdAt + signupMinutes * 60_000;
    if (mode === "series") {
      const limit = seriesDeadline(createdAt, this.series?.game ?? 1);
      return this.series ? limit : Math.min(signup, limit);
    }
    return mode === "relay" ? Math.min(signup, relayDeadline(createdAt, teamSize)) : signup;
  }

  get isExchange() { return !!this.exchange || !!this.cup; }
  get isCup() { return !!this.cup; }
  get cupStarted() { return !!this.cup?.started; }
  hasCupSeat(viewer: Viewer) { return !!viewer.member && !!this.cup?.name(viewer.member.id); }
  cupReceipt(viewer: Viewer, id: string) { return this.cup?.receipt(viewer, id); }
  get isSeries() { return this.exchange?.config.mode === "series"; }
  get seriesStarted() { return !!this.series; }
  hasSeriesSeat(viewer: Viewer) { return !!viewer.member && !!this.series?.entry(viewer.member.id); }
  seriesReceipt(viewer: Viewer, id: string) { return this.series?.receipt(viewer, id); }
  get isRelay() { return this.exchange?.config.mode === "relay"; }
  get exchangeFull() { return this.exchange?.filled ?? this.cup?.filled; }

  checkReady(now: number) {
    if (!this.meter || this.directorSeatElsewhere()) return;
    const lobby = this.state.round;
    const match = this.exchange ?? this.cup;
    if (match && (lobby?.kind !== "lobby" || match.startError(lobby, match.revision))) return;
    this.meter.checkReady(this.state, now);
  }

  get closedForEntry() {
    if (this.cup) return this.cup.started;
    if (this.isSeries) return this.seriesStarted;
    const round = this.state.round;
    // Even the earliest possible reveal leaves no time to recruit again.
    return this.readOnly || (round?.kind === "game" && (round.revealAt ?? round.endsAt + MIN_REVEAL_DELAY) >= this.lastStart);
  }

  get inviteDeadline() {
    // Keep credentials usable across a last-second start, even for a
    // disconnected player. Once the final game is known, tighten the limit.
    if ((this.cup && !this.cup.ended) || (this.isSeries && !this.series?.ended)) return this.expiresAt;
    return this.closedForEntry ? this.closesAt : this.expiresAt;
  }

  // A suspended Worker may handle the host's last heartbeat timeout and
  // reveal in one event. Start the grace period from the later actual instant.
  private get hostDeadline() {
    const match = this.cup ?? this.series;
    if (match) {
      if (match.revealedAt === undefined || this.state.round?.kind === "game" ||
          this.director?.activeUntil === Infinity) return Infinity;
      return Math.max(match.revealedAt, this.director?.lastSeen ?? 0) + TEMP_FINISH_WINDOW;
    }
    const reveal = this.relay?.revealedAt ?? this.exchange?.result?.notice.at;
    return reveal === undefined ? Infinity : Math.max(reveal, this.director?.activeUntil ?? reveal) + TEMP_FINISH_WINDOW;
  }

  private get closeDeadline() {
    // The exact signup cutoff is inclusive. Preserve that last millisecond
    // only while a host can still signal another start.
    if (this.cup && !this.cup.started) return this.lastStart + 1;
    const match = this.cup ?? this.series;
    if (match) {
      const until = match.pending ? Math.max(this.closesAt, this.lastStart + 1) : this.closesAt;
      return Math.min(until, this.hostDeadline);
    }
    if (this.exchange) return this.readOnly ? Math.min(this.closesAt, this.hostDeadline) : this.lastStart + 1;
    return Math.max(this.closesAt, this.lastStart + 1);
  }

  get deadline() {
    const { state } = this;
    if (this.fixed) return Math.min(this.closeDeadline, this.fixed.match.deadline);
    if (this.relay) return Math.min(this.closeDeadline, this.relay.deadline);
    const match = this.cup ?? this.series;
    if (match?.pending) return Math.min(this.closeDeadline, this.lastStart + 1, match.deadline);
    if (match?.ended) return this.closeDeadline;
    return Math.min(this.closeDeadline, nextDeadline(state),
      state.round?.kind === "game" && !state.round.revealAt && !this.closedForEntry ? this.lastStart - AFTER_COLLECTION : Infinity,
      state.round?.kind === "lobby" ? this.lastStart + 1 : Infinity, ...this.away.values());
  }

  private advanceCup(now: number, connected?: RelayConnected) {
    const cup = this.cup!;
    const { state } = this;
    if (state.result) state.result.reopen = false;
    if (cup.pending) {
      if (now > this.lastStart) cup.cancel();
      else {
        if (!state.round) {
          this.pack = preset(this.pack.id, cup.revealedAt!);
          cup.open(this.pack, this.expiresAt);
        }
        if (state.round?.kind === "lobby") cup.advance(state.round, now, connected);
      }
    }
    return now < this.closeDeadline;
  }

  private advanceSeries(now: number, connected?: RelayConnected) {
    const series = this.series!;
    if (this.state.result) this.state.result.reopen = false;
    series.advance(now, this.lastStart, connected);
    if (series.pending && !this.state.round) {
      this.pack = preset(this.pack.id, series.revealedAt!);
      openLobby(this.state, this.pack, series.revealedAt!, { expiresAt: this.expiresAt });
    }
    return now < this.closeDeadline;
  }

  // False means the invite is dead. Its caller must release all connections
  // and drop this object, including the standings and the guest identities.
  advance(now: number, connected?: RelayConnected, scoreArrivedAt = now) {
    const { state } = this;
    if (now >= this.closeDeadline) return false;
    if (this.fixed) {
      if (this.fixed.match.advance(now)) state.version++;
      return true;
    }
    if (this.relay) {
      const finished = this.relay.advance(now, connected);
      if (finished) this.meter?.reveal(finished, RELAY_LEAD);
      return now < this.hostDeadline;
    }
    if (this.cup?.started && state.round?.kind !== "game") return this.advanceCup(now, connected);
    if (this.series && state.round?.kind !== "game") return this.advanceSeries(now, connected);
    const before = state.round?.kind === "lobby" ? state.round.seats : undefined;
    // Never seal a game while processing a score that arrived in time.
    // Publication, the next lobby and host absence use the processing clock.
    advance(state, state.round?.kind === "game" ? scoreArrivedAt : now, (result, game) => {
      this.notices.clear();
      this.meter?.reveal(game);
      // Count subsequent replies and breaks from actual publication.
      if (this.cup || this.series) result.revealedAt = now;
      if (this.exchange) {
        const records = this.exchange.reveal(result, this.closesAt);
        this.series?.reveal(game, records, now);
      }
      if (this.cup) {
        this.cup.remember(game);
        this.cup.reveal(result, this.closesAt);
      }
      this.history.push(finishedRound(result));
      for (const { memberId, score } of result.players) {
        const previous = this.best.get(memberId);
        this.best.set(memberId, score ? Math.max(score.score, previous ?? 0) : previous);
      }
    });
    if (this.cup?.started) return this.advanceCup(now, connected);
    if (this.series) return this.advanceSeries(now, connected);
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
    // This score can still fix an earlier reveal if reading it took time.
    if (lobby.kind === "game" && !lobby.revealAt && !this.closedForEntry &&
        (now >= this.lastStart || scoreArrivedAt + AFTER_COLLECTION >= this.lastStart)) {
      this.readOnly = true;
      state.version++;
    }
    if (lobby.kind === "lobby") {
      if (before && before.length > lobby.seats.length) {
        for (const seat of before) if (!lobby.seats.includes(seat)) {
          this.notices.set(seat.memberId, "expired");
          this.exchange?.setTeam(seat.memberId);
          this.cup?.membership(seat.memberId, false);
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
          this.cup?.membership(lobby.seats[i].memberId, false);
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
    this.fixed?.prepare(viewer, "away");
    if (viewer.owner && viewer.member) {
      if (!this.director?.online || this.director.tab !== viewer.tab) this.state.version++;
      this.director = { id: viewer.member.id, tab: viewer.tab, online: true, lastSeen: now, activeUntil };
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
        if ((this.cup?.pending || this.series?.pending) && viewer.owner && seat.memberId === viewer.member?.id && !here &&
            seat.unreadySince === null) {
          seat.unreadySince = now;
          this.state.version++;
        }
      }
    }
    disconnected(this.state, viewer, now, false);
    this.ping(viewer, now, activeUntil);
  }

  ping(viewer: Viewer, now: number, activeUntil = Infinity) {
    if (this.hostingElsewhere(viewer)) return;
    if (this.director && this.isDirector(viewer)) {
      this.director.activeUntil = activeUntil;
      this.director.lastSeen = now;
    }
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
    this.fixed?.prepare(viewer, "away");
    if (viewer.owner && this.director?.online && this.director.tab === viewer.tab) {
      this.director.online = false;
      this.director.activeUntil = Math.min(this.director.activeUntil, now);
      this.state.version++;
    }
    if (this.hostingElsewhere(viewer)) return;
    const lobby = this.state.round;
    if (lobby?.kind === "lobby" && !this.cup?.pending && !this.series?.pending) {
      const seat = lobby.seats.find(s => s.tab === viewer.tab && s.memberId === viewer.member?.id);
      if (seat) this.away.set(seat.seatVersion, now + 10_000);
    }
    disconnected(this.state, viewer, now, false);
  }

  isDirector(viewer: Viewer) {
    return viewer.owner && !!this.director?.online && this.director.tab === viewer.tab && this.director.id === viewer.member?.id;
  }

  hostingElsewhere(viewer: Viewer) {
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
    if (this.fixedDraw && (op === "ready" || op === "away") && (!prior || seatVersion !== prior)) {
      return "自分の席が変わりました。最新の待機状況を確認してください。";
    }
    if (op === "leave" && seat && round?.id === id && prior === seatVersion &&
        this.cup?.pending && !this.cup.acceptsReply(now)) return "この回の参加受付は終了しました。";
    // Leaving and rejoining the same recruitment creates a different seat.
    if (op === "transfer" && (!prior || prior !== seatVersion)) return "自分の席が変わりました。最新の待機状況を確認してください。";
    const problem = action(this.state, id, viewer, op, now, seatVersion);
    if (!problem && seat && (op === "transfer" || (op === "leave" && seatVersion === prior))) {
      if (op === "leave") {
        if (!this.series) this.exchange?.setTeam(seat.memberId);
        this.cup?.membership(seat.memberId, false);
      }
      this.away.delete(prior as number);
      this.notices.delete(seat.memberId);
    }
    return problem;
  }

  join(viewer: Viewer, id: string, nickname: string | undefined, now: number, team?: ExchangeTeam, leg?: number) {
    if (this.hostingElsewhere(viewer)) return "別のタブで進行中です。";
    const member = viewer.member!;
    if (this.isExchange && (this.state.round?.kind !== "lobby" || this.state.round.id !== id)) {
      return this.cup ? "この回の参加受付は終了しました。" : "この交流戦の募集は終了しました。";
    }
    if (this.cup) {
      if (team || leg !== undefined) return "打鍵杯にチームと打順はありません。";
      const problem = this.cup.checkJoin(member.id, now);
      if (problem) return problem;
    }
    const entry = this.series?.entry(member.id);
    if (this.series) {
      if (!entry || !this.series.pending || now > this.lastStart) return "初戦の選手だけが次の試合に参加できます。";
      if (team && team !== entry.team) return "3戦マッチの途中で所属は変えられません。";
      team = entry.team;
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
    const candidate = { ...viewer, member: { ...member, nickname: entry?.name ?? this.cup?.name(member.id) ?? name } };
    const problem = action(this.state, id, candidate, "join", now);
    if (problem) return problem;
    this.exchange?.setTeam(member.id, team, leg);
    this.cup?.membership(member.id, true);
    if (!viewer.owner && !this.names.has(member.id)) this.meter?.invited(now);
    member.nickname = name;
    this.names.set(member.id, name);
    this.notices.delete(member.id);
  }

  confirm(viewer: Viewer, id: string, revision: number) {
    const lobby = this.state.round;
    const match = this.exchange ?? this.cup;
    if (!match || lobby?.kind !== "lobby" || lobby.id !== id || this.cupStarted || this.seriesStarted) {
      return this.cup ? "この打鍵杯の募集は終了しました。" : "この交流戦の募集は終了しました。";
    }
    if (this.hostingElsewhere(viewer) || (viewer.owner && !this.isDirector(viewer))) return "進行中のタブで確認してください。";
    const confirmed = match.confirm(lobby, viewer, revision);
    if (confirmed !== true) return confirmed;
    this.state.version++;
  }

  decline(viewer: Viewer, id: string, revision: number, now: number, seatVersion?: number) {
    const lobby = this.state.round;
    if (!this.cup?.pending || lobby?.kind !== "lobby" || lobby.id !== id || now > this.lastStart) {
      return "この回の参加受付は終了しました。";
    }
    if (this.hostingElsewhere(viewer) || (viewer.owner && !this.isDirector(viewer))) return "進行中のタブで操作してください。";
    return this.cup.decline(lobby, viewer, revision, now, seatVersion);
  }

  // This cancels recruitment, not a match in progress. Everyone opts into
  // the fresh practice separately. Previously issued actions keep the old ID.
  practice(id: string, revision: number) {
    if (this.fixedDraw) return "固定題数リレーの方式は変更できません。";
    const lobby = this.state.round;
    const match = this.exchange ?? this.cup;
    if (!match || match.revision !== revision || this.cupStarted || this.seriesStarted || lobby?.kind !== "lobby" || lobby.id !== id) {
      return "募集の状況が変わりました。もう一度確認してください。";
    }
    if (match.filled) return this.cup ? "すでに出場選手がそろっています。" : "すでに全チームの人数がそろっています。";
    this.exchange = undefined;
    this.cup = undefined;
    this.state.round = { ...lobby, id: crypto.randomUUID(), seats: [] };
    this.away.clear();
    this.notices.clear();
    this.state.version++;
  }

  start(id: string, now: number, revision?: number, connection: FixedConnection = () => 0) {
    if (now > this.lastStart) return "スタートの受付を終了しました。";
    if ((this.fixedDraw || this.cup || this.isSeries) && !this.director?.online) return "主催者の接続を確認してください。";
    if (this.directorSeatElsewhere()) {
      return this.cupStarted ? "自分の席をこのタブに移してからスタートしてください。" : LOBBY_BLOCKERS.elsewhere;
    }
    const lobby = this.state.round;
    if (lobby?.kind === "lobby" && lobby.id === id) {
      if (this.series && !this.series.canResume(now)) return "5分間の休憩が終わるまでお待ちください。";
      const rejected = (this.exchange ?? this.cup)?.startError(lobby, revision);
      if (rejected) return rejected;
      if (this.fixedDraw && this.exchange) {
        const fixed = TemporaryFixed.start(this.fixedDraw, this.exchange, lobby, this.state, now, connection);
        if (!fixed) return "スタートの受付を終了しました。";
        this.fixed = fixed;
        this.closesAt = fixed.match.race.closesAt;
        this.readOnly = true;
        this.away.clear();
        this.notices.clear();
        delete this.state.round;
        this.state.version++;
        return;
      }
      if (this.cup?.pending) {
        this.cup.select(lobby);
        if (!lobby.seats.length) {
          // Byes still require an explicit signal. There is no game, order,
          // score table or countdown to deliver when no pair can type.
          this.closesAt = Math.max(this.closesAt, now + TEMP_FINISH_WINDOW);
          this.cup.reveal({ ...lobby, players: [], revealedAt: now }, this.closesAt);
          delete this.state.round;
          delete this.state.result;
          this.state.version++;
          this.advanceCup(now);
          return;
        }
      }
      if (lobby.seats.some(s => s.owner && s.unreadySince !== null)) return LOBBY_BLOCKERS.preparing;
      if (lobby.seats.filter(s => s.unreadySince === null).length < 2) return LOBBY_BLOCKERS.tooFew;
    }
    const problem = startRound(this.state, id, this.pack, now, this.isRelay ? RELAY_LEAD : undefined);
    if (!problem) {
      if (lobby?.kind === "lobby") {
        for (const s of lobby.seats) if (s.unreadySince !== null) this.notices.set(s.memberId, "unready");
      }
      this.meter?.start(this.state, now);
      if (this.exchange) this.readOnly = true;
      if (this.cup && !this.cup.started) this.cup.begin(this.state.round as Game);
      if (this.exchange?.config.mode === "series") {
        if (this.series) this.series.resume();
        else this.series = new SeriesMatch(this.exchange.entries((this.state.round as Game).players), this.state);
      }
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
    if (this.cup) return "打鍵杯の問題集は変更できません。";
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
    if (this.cupStarted) return "打鍵杯の開始後は選手を外せません。";
    if (this.seriesStarted) return "3戦マッチの開始後は選手を外せません。";
    const lobby = this.state.round;
    if (lobby?.kind !== "lobby" || lobby.id !== id) return "募集が終了しました。";
    const i = lobby.seats.findIndex(s => s.seatVersion === seatVersion && !s.owner);
    if (i < 0) return "待機状況が変わりました。";
    const memberId = lobby.seats[i].memberId;
    this.exchange?.setTeam(memberId);
    this.cup?.membership(memberId, false);
    this.notices.set(memberId, this.director?.id === memberId ? "released" : "removed");
    lobby.seats.splice(i, 1);
    this.away.delete(seatVersion);
    this.state.version++;
  }

  view(viewer: Viewer, now = Date.now()): LiveView {
    const view = viewFor(this.state, viewer, this.progress.total);
    const lobby = this.state.round;
    if (view.round?.kind === "lobby") {
      view.round.expiresAt = this.lastStart;
      if (lobby?.kind === "lobby" && view.round.seat === "elsewhere") {
        view.round.seatVersion = lobby.seats.find(s => s.memberId === viewer.member?.id)?.seatVersion;
      }
    }
    if (viewer.owner && lobby?.kind === "lobby" && view.round?.kind === "lobby") {
      view.round.roster?.forEach((row, i) => { row.seatVersion = lobby.seats[i].seatVersion; });
    }
    if (this.exchange) {
      if (lobby?.kind === "lobby" && view.round?.kind === "lobby") {
        this.exchange.lobbyView(lobby, view.round);
        if (this.isSeries) view.round.canStart &&= this.isDirector(viewer);
      }
      if (lobby?.kind === "game" && view.round?.kind === "game") this.exchange.gameView(lobby, view.round, viewer);
      // A one-round match stays visible until close, including after the
      // ordinary ten-minute live result expires. Apply the same visibility.
      if (this.exchange.result && lobby?.kind !== "game") {
        view.result ??= standings(this.history.at(-1)!, viewer);
        if (view.result) view.result.exchange = this.exchange.resultFor(viewer, view.result.id);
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
    if (this.fixed) {
      view.fixedRelay = this.fixed.project(viewer, this.isDirector(viewer), now);
      view.temporary.hasHistory = !!this.fixed.history(viewer, this.isDirector(viewer));
    }
    this.relay?.project(viewer, view);
    this.cup?.project(viewer, view, this.isDirector(viewer));
    this.series?.project(viewer, view);
    // Later cup rounds can otherwise override this after replies close.
    if (view.round?.kind === "lobby" && this.directorSeatElsewhere()) view.round.canStart = false;
    return view;
  }

  read(viewer: Viewer): LiveHistory {
    if (this.fixed) return { results: [], fixedRelay: this.fixed.history(viewer, this.isDirector(viewer)) };
    if (this.relay) return this.relay.read(viewer);
    const results = this.history.flatMap(result => {
      const visible = standings(result, viewer);
      if (visible && this.exchange?.result) visible.exchange = this.exchange.resultFor(viewer, result.id);
      return visible ? [visible] : [];
    });
    return { results: results.reverse() };
  }
}
