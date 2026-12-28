import { mapTeams, type ExchangeRecord, type ExchangeTeam, type TeamMap } from "../../shared/exchange";
import type { RelayLegResult, RelayNotice, RelayView } from "../../shared/relay";
import {
  newRelayProgress, relayBoard, relayClose, relayLegResult, relayProgress, relaySchedule,
  type RelayFrame, type RelayProgress,
} from "../../shared/relay-rules";
import type { LiveAction, LiveClientMessage, LivePack, LiveView } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import type { ExchangeMatch } from "./exchange-match";
import { scorePage } from "./protocol";
import {
  action, advance, finishedRound, nextDeadline, standings, submit, type FinishedRound, type Game,
  type RoomState, type Viewer,
} from "./round";
import { drawOrder } from "./scoring";

type Seat = { team: ExchangeTeam; leg: number; player: Game["players"][number]; ready: boolean; invalid?: boolean };
type Leg = {
  seats: TeamMap<Seat>;
  progress: RelayProgress;
  game?: Game;
  reviewing: Map<string, { last: Promise<void>; waiting: Set<() => void> }>;
  verifiedAt?: number;
  result?: RelayLegResult;
  history?: FinishedRound;
};
export type RelayConnected = (memberId: string, tab: string, at: number) => boolean;
type Sample = Extract<LiveClientMessage, { type: "relay-progress" }>;

function record({ player, invalid }: Seat): ExchangeRecord | { status: "invalid" } {
  if (player.score) return { status: "accepted", score: player.score.score };
  if (player.receipt === "withdrawn" || player.receipt === "empty") return { status: player.receipt };
  return { status: invalid ? "invalid" : "missing" };
}

// The public clock points to the batting leg. Each leg keeps its own Game
// so a previous player's four-second submission window can overlap the
// next player's turn without changing that turn's schedule or word order.
export class RelayMatch {
  private readonly teams: readonly ExchangeTeam[];
  private readonly seats = new Map<string, Seat>();
  private readonly legs: Leg[];
  private readonly lineup: RelayView["lineup"];
  private current!: Leg & { game: Game };
  private frame!: RelayFrame;
  private notice?: RelayNotice;
  private pendingPause?: { at: number; before: RelayFrame };
  private watchChange = -1;
  private watchOnlySince = -1;
  private directorTeam: ExchangeTeam;
  private directorChange = -1;
  readonly closesAt: number;
  revealedAt?: number;

  constructor(private state: RoomState, private match: Game, private pack: LivePack, exchange: ExchangeMatch,
    now: number, createdAt: number) {
    // startRound has already checked readiness and made the displayed
    // nicknames unique using the entire roster, not just the next leg.
    const order = exchange.relayLineup(match.players)!;
    this.teams = exchange.sides;
    this.directorTeam = this.teams[0];
    this.lineup = mapTeams(this.teams, team => order.map(p => p[team].name));
    const schedule = relaySchedule(now, order.length);
    this.closesAt = relayClose(createdAt, schedule.at(-1)!.startsAt);
    this.legs = schedule.map((timing, i) => {
      const seat = (team: ExchangeTeam): Seat => {
        const player = match.players.find(p => p.memberId === order[i][team].memberId)!;
        const entry = { team, leg: timing.leg, player, ready: true };
        this.seats.set(player.memberId, entry);
        return entry;
      };
      return { seats: mapTeams(this.teams, seat), progress: newRelayProgress(timing, this.teams.length), reviewing: new Map() };
    });
    this.begin(this.legs[0]);
    this.refresh(now);
  }

  get id() { return this.match.id; }

  get deadline() {
    let at = this.frame.nextAt;
    if (this.pendingPause) at = Math.min(at, this.pendingPause.at + 1);
    for (const { game, progress, result, reviewing } of this.legs) {
      if (!game) return Math.min(at, progress.timing.countdownAt);
      if (!result && !reviewing.size) at = Math.min(at, nextDeadline({ version: 0, round: game }));
    }
    return at;
  }

  private seat(viewer: Viewer) {
    return viewer.member && this.seats.get(viewer.member.id);
  }

  hasSeat(viewer: Viewer) { return this.seat(viewer)?.player.tab === viewer.tab; }

  private begin(leg: Leg, connected?: RelayConnected) {
    const { leg: number, startsAt, endsAt, countdownAt } = leg.progress.timing;
    const players: Game["players"] = [];
    for (const team of this.teams) {
      const seat = leg.seats[team];
      const { player } = seat;
      // A delayed close event must not leave a stale socket eligible.
      if (seat.ready && (!connected || connected(player.memberId, player.tab, countdownAt))) players.push(player);
      else {
        seat.ready = false;
        leg.progress = relayProgress(leg.progress, countdownAt, { team, status: "absent" });
      }
    }
    const game: Game = {
      kind: "game", id: number === 1 ? this.id : crypto.randomUUID(), number,
      packId: this.pack.id, title: this.pack.title, players, startsAt, endsAt, collecting: false,
      order: number === 1 ? this.match.order : drawOrder(this.pack),
    };
    this.current = Object.assign(leg, { game });
    this.state.round = game;
    this.state.version++;
    return game;
  }

  private refresh(now: number) {
    const before = this.frame;
    // The clock and the completing sample can arrive in either order in
    // the same millisecond. Hide the gap immediately, but let that instant
    // finish before announcing a pause. A same-instant comparison uses
    // the last live frame, so it can announce a real change of leader.
    const pending = this.pendingPause;
    const previousCue = pending ? undefined : before?.cues[0];
    const sameTick = pending?.at === now;
    const { staleSince } = this.current.progress;
    // Recover the comparison, never a cue cancelled when the gap disappeared.
    const previous = sameTick && staleSince === undefined ? { ...pending.before, cues: [] } : before;
    const frame = this.frame = relayBoard(this.legs, now, previous);
    // A later leg can finish review first, but its two public views
    // cannot predate publication of the preceding leg.
    for (let i = Math.max(1, before?.confirmed ?? 0); i < frame.confirmed; i++) {
      const { result, history } = this.legs[i];
      const at = Math.max(this.legs[i - 1].result!.revealedAt, result!.revealedAt);
      result!.revealedAt = at;
      history!.revealedAt = at;
    }
    this.pendingPause = frame.cues[0]?.kind === "pause" && staleSince === now
      ? sameTick ? pending : { at: now, before } : undefined;
    const cue = this.pendingPause ? undefined : frame.cues[0];
    if (frame.board === before?.board && frame.focus === before?.focus && cue === previousCue) return;
    this.watchChanged();
    if (cue !== previousCue) {
      this.notice = cue && {
        ...cue, id: this.id + "." + this.watchChange, version: this.watchChange, output: "common",
      };
    }
  }

  private watchChanged() {
    if (this.watchChange !== this.state.version) this.watchOnlySince = this.state.version;
    this.watchChange = ++this.state.version;
  }

  // Only the authenticated directing page can choose a different focus.
  // Keep the selection with the match, including across a socket replacement.
  focus(viewer: Viewer, id: string, team: ExchangeTeam) {
    if (!viewer.owner || this.seat(viewer) || id !== this.id || this.teams.length < 3 ||
        !this.teams.includes(team) || this.directorTeam === team) return;
    this.directorTeam = team;
    this.watchChanged();
    this.directorChange = this.watchChange;
  }

  // Structural changes (including attendance, handoff and publication)
  // must reach every page. A scoreboard-only update is for spectators.
  shouldPush(viewer: Viewer, previousVersion: number) {
    if (this.directorChange === this.state.version && previousVersion === this.directorChange - 1) return viewer.owner;
    return this.watchChange !== this.state.version || this.watchOnlySince > previousVersion || this.canWatch(viewer);
  }

  advance(now: number, connected?: RelayConnected) {
    for (const leg of this.legs) {
      if (leg.result || leg.reviewing.size) continue;
      if (now < leg.progress.timing.countdownAt) break;
      const game = leg.game ?? this.begin(leg, connected);
      if (!game.collecting) leg.progress = relayProgress(leg.progress, Math.min(now, game.endsAt));
      const local: RoomState = { version: 0, round: game };
      advance(local, now, result => {
        result.revealedAt = Math.max(result.revealedAt, leg.verifiedAt ?? 0);
        leg.history = finishedRound(result);
        leg.result = relayLegResult(leg.progress, result.revealedAt, mapTeams(this.teams, team => record(leg.seats[team])));
      });
      if (local.version) this.state.version++;
    }
    this.refresh(now);
    if (this.revealedAt === undefined && this.frame.confirmed === this.legs.length) {
      this.revealedAt = this.legs.at(-1)!.result!.revealedAt;
      delete this.state.round;
      this.state.version++;
      return this.match;
    }
  }

  // Reconnecting or losing the transport requires a fresh readiness
  // acknowledgement for a future seat. It never changes a locked turn.
  unready(viewer: Viewer) {
    const seat = this.seat(viewer);
    if (seat && seat.leg > this.current.game.number && seat.player.tab === viewer.tab && seat.ready) {
      seat.ready = false;
      this.state.version++;
    }
  }

  act(viewer: Viewer, id: string, op: Exclude<LiveAction, "join">, now: number, version?: number, missed?: true) {
    const seat = this.seat(viewer);
    if (!seat || seat.player.seatVersion !== version) return "自分の席が変わりました。最新の打順を確認してください。";
    if (op === "leave") {
      if (seat.leg !== this.current.game.number || !seat.ready) return "この区間の打者だけが棄権できます。";
      const before = this.state.version;
      const problem = action(this.state, id, viewer, op, now, version);
      if (!problem && before !== this.state.version) {
        // Even an unpaired first sample proves this page started.
        const started = this.current.progress.samples[seat.team].length > 0;
        this.current.progress = relayProgress(this.current.progress, now, {
          team: seat.team, status: missed && !started ? "failed" : "withdrawn",
        });
        this.refresh(now);
      }
      return problem;
    }
    if (id !== this.id || seat.leg <= this.current.game.number) return "この区間の出欠はすでに決まりました。";
    if (op === "transfer") {
      if (seat.player.tab !== viewer.tab) {
        seat.player.tab = viewer.tab;
        seat.player.seatVersion = ++this.state.version;
        seat.ready = false;
      }
      return;
    }
    if (seat.player.tab !== viewer.tab) return "参加したタブに戻ってください。";
    const ready = op === "ready";
    if (ready !== seat.ready) {
      seat.ready = ready;
      this.state.version++;
    }
  }

  sample(viewer: Viewer, msg: Sample, now: number) {
    const { game, progress } = this.current;
    const seat = this.seat(viewer);
    if (game.id !== msg.id || game.collecting || !seat || seat.leg !== game.number ||
        !seat.ready || seat.player.tab !== viewer.tab || seat.player.receipt) return;
    const { second, correctKeys, missKeys } = msg;
    const next = relayProgress(progress, now, { team: seat.team, second, correctKeys, missKeys });
    if (next === progress) return;
    this.current.progress = next;
    this.refresh(now);
  }

  // Reading the internal HTTP request must not hold the next countdown.
  // Serialize concurrent retries in arrival order only within this leg.
  reserveSubmission(page: string, arrivedAt: number) {
    const needsRecord = (game: Game) => game.players.some(p => !p.receipt && scorePage({ id: game.id, tab: p.tab }) === page);
    const leg = this.legs.find(({ game }) => game?.collecting && needsRecord(game));
    if (!leg) return;
    const { reviewing } = leg;
    if (arrivedAt >= leg.progress.timing.deadline) {
      // A late retry can read its own eventual receipt. It cannot reserve
      // a new place in the queue, postpone publication or change the score.
      const previous = reviewing.get(page)?.last;
      return previous && { previous, finish: undefined };
    }
    // Wait for earlier arrivals in this leg. Once a page has a receipt,
    // all its remaining retries can return it without blocking the others.
    const previous = Promise.all(Array.from(reviewing.values(), queue => queue.last));
    const waiting = reviewing.get(page)?.waiting ?? new Set<() => void>();
    let release!: () => void;
    const last = new Promise<void>(resolve => { release = resolve; });
    waiting.add(release);
    reviewing.set(page, { last, waiting });
    return {
      previous: Promise.race([previous, last]),
      finish(verifiedAt: number) {
        if (!waiting.delete(release)) return;
        release();
        if (!needsRecord(leg.game!)) {
          for (const unblock of waiting) unblock();
          waiting.clear();
        }
        if (!waiting.size) reviewing.delete(page);
        if (!reviewing.size) leg.verifiedAt = verifiedAt;
      },
    };
  }

  submit(viewer: Viewer, id: string, logs: WordPlayLog[], now: number) {
    const game = this.legs.find(leg => leg.game?.id === id)?.game;
    const local: RoomState = { version: 0, round: game };
    const reply = submit(local, id, viewer, this.pack, logs, now);
    // Only authenticated, in-window attempts can fail score validation.
    // A later valid submission (including an empty one) takes precedence.
    if ("status" in reply && reply.status === 400) this.seat(viewer)!.invalid = true;
    if (local.version) this.state.version++;
    return reply;
  }

  private canWatch(viewer: Viewer) {
    const seat = this.seat(viewer);
    if (!seat) return viewer.owner;
    // Check identity across all tabs, even for a playing director and
    // after a withdrawal. Only a confirmed absence allows early viewing.
    return this.current.game.collecting || seat.leg !== this.current.game.number || !seat.ready;
  }

  hasHistory(viewer: Viewer) {
    if (!this.canWatch(viewer)) return false;
    const seat = this.seat(viewer);
    return viewer.owner ? this.frame.confirmed > 0 : !!seat?.ready && seat.leg <= this.frame.confirmed;
  }

  read(viewer: Viewer) {
    if (!this.hasHistory(viewer)) return { results: [] };
    const results = this.legs.slice(0, this.frame.confirmed).flatMap(leg => standings(leg.history!, viewer) ?? []);
    return { results: results.reverse() };
  }

  project(viewer: Viewer, view: LiveView) {
    const seat = this.seat(viewer);
    if (view.round?.kind === "game") {
      const game = view.round;
      // Do not expose attendance or partial collection to waiting pages.
      game.count = this.teams.length;
      delete game.revealAt;
      delete game.received;
      delete game.total;
      if (this.current.game.collecting) game.canPlay = false;
    }
    if (!seat && !viewer.owner) return;
    const leg = this.current.game.number;
    const relay: RelayView = {
      id: this.id, leg, firstStartsAt: this.match.startsAt, teamSize: this.legs.length, lineup: this.lineup,
      ...(this.teams.length > 2 && { teamCount: this.teams.length }),
    };
    if (seat) relay.me = {
      team: seat.team, leg: seat.leg, seat: seat.player.tab === viewer.tab ? "here" : "elsewhere",
      seatVersion: seat.player.seatVersion, ready: seat.ready, absent: seat.leg <= leg && !seat.ready ? true : undefined,
    };
    if (this.canWatch(viewer)) {
      // A playing host follows their own team. Only one projection ever
      // leaves the room. Common commentary never receives these comparisons.
      const { board, focus } = this.frame;
      relay.watch = {
        board: focus ? { ...board, focus: focus[seat?.team ?? this.directorTeam] } : board,
        results: this.legs.slice(0, this.frame.confirmed).map(({ result }) => {
          const { leg, revealedAt, status, recalculated } = result!;
          return { leg, revealedAt, status, recalculated };
        }),
        notice: this.notice,
      };
    }
    view.relay = relay;
  }
}
