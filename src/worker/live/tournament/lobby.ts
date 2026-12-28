import { cupDraw, cupRosterKey } from "../../../shared/cup-rules";
import { exchangeTeams, type ExchangePair, type ExchangeTeam } from "../../../shared/exchange";
import { exchangeRules } from "../../../shared/exchange-rules";
import { permutation } from "../exchange-match";
import { LIVE_HEARTBEAT, TEMP_LIFETIME } from "../../../shared/room-live";
import { ERASE_WITHIN, TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import type { Control, LiveReply, RoomInfo, Seat, TournamentView } from "../../../shared/tournament/live";
import type { Director, Identity, Recipient, Scope, Snapshot } from "../../tournament/ports";
import { labels } from "../round";
import { deny, ok, pending, type Command } from "./protocol";

export const RECONNECT_MS = LIVE_HEARTBEAT * 2;
const FIRST_CONNECTION_MS = 30_000;
// Unknown return proofs can arrive without a valid seat. Bound the room's
// memory, but never evict a refusal while an older request could arrive.
const MAX_MISSING_PROOFS = 4096;

type Connection = {
  ticket?: { token: string; until: number };
  socket?: WebSocket;
  seenUntil: number;
  confirmed: boolean;
};
export type Holder = Connection & Director & {
  kind: "director";
  operationId: string;
  source: "open" | "takeover";
  opening?: { tournamentVersion: number; matchVersion: number; verifier?: string };
  pingSequence: number;
};
export type Player = Connection & {
  kind: "player";
  login: Identity | null;
  number: number;
  version: number;
  name: string;
  team: ExchangeTeam;
  leg?: number;
  connectedAt?: number;
  preparedAt?: number;
  affiliation?: string;
  screenProof: string;
  returnProof: string;
  inputProof?: string;
  releaseAt?: number;
  cancelledReturns?: Set<string>;
  restored?: { operationId: string; previous: string };
};
export type Actor = Holder | Player;
export type Apply = Extract<Command, { action: "apply" }>;
export type Restore = Extract<Command, { action: "return" | "return-status" }>;

export function loginOf(actor: Actor): Identity | null {
  if (actor.kind === "player") return actor.login;
  return { userId: actor.userId, session: actor.session };
}

export function directorOf(holder: Holder): Director {
  const { userId, session, controlGeneration, proofHash } = holder;
  return { userId, session, controlGeneration, proofHash };
}

export function recipient(identity: Identity | null, id: string): Recipient {
  if (!identity) return { id, role: "guest" };
  return { id, role: "player", userId: identity.userId, session: identity.session };
}

export function target(actor: Actor): Recipient {
  if (actor.kind === "director") return { role: "director", id: "director", ...directorOf(actor) };
  return recipient(actor.login, String(actor.number));
}

export function loginError(expected: Identity | null, actual: Identity | null, sameKey = true) {
  if (!expected) return;
  if (!actual) return deny("login-required");
  if (expected.userId !== actual.userId) return deny("wrong-user");
  if (sameKey && expected.session.key !== actual.session.key) return deny("login-required");
}

export function connected(actor: Actor) {
  return !!actor.socket && actor.seenUntil > Date.now();
}

export function sameScope(scope: Scope, request: Scope) {
  return scope.tournamentId === request.tournamentId && scope.matchId === request.matchId &&
    scope.generation === request.generation;
}

// All roster mutations are local and synchronous. A seat number is never
// reused in a room. The stored result will assign match-local numbers.
export class Lobby {
  readonly info: RoomInfo;
  readonly expiresAt: number;
  readonly players: Player[] = [];
  readonly invite: string;
  private readonly missingProofs = new Set<string>();
  private nextNumber = 1;
  private readonly draws = new Map<string, ExchangePair[]>();
  private readonly entrants = new Map<string, string>();
  private readonly cupDraws = new Map<string, string[]>();
  slots?: string[];
  pairs?: ExchangePair[];
  revision = 1;
  connectionVersion = 1;

  constructor(readonly scope: Scope, readonly ownerId: string, public holder: Holder, snapshot: Snapshot, invite: string) {
    this.info = { ...scope, tournament: snapshot.tournament, match: snapshot.match,
      noticeVersion: TOURNAMENT_NOTICE_VERSION, startBy: snapshot.startDeadline!,
      viewUntil: snapshot.expiresAt, eraseBy: snapshot.expiresAt + ERASE_WITHIN };
    this.expiresAt = snapshot.openedAt! + TEMP_LIFETIME;
    this.invite = invite;
  }

  actors(): Actor[] { return [this.holder, ...this.players]; }

  accepts(actor: Actor) {
    return actor.kind === "director" ? this.holder === actor : this.players.includes(actor);
  }

  // Check the socket only after verifying the login and current control.
  // A disconnected director can still return with the same proof.
  directorUnavailable(holder: Holder) {
    if (holder !== this.holder) return deny("replaced");
    if (!connected(holder)) return pending();
  }

  resolve(command: Control | Seat): Actor | undefined {
    if (command.role === "director") {
      return this.holder.controlGeneration === command.controlGeneration &&
        this.holder.proofHash === command.controlProof ? this.holder : undefined;
    }
    return this.players.find(player => player.number === command.seatNumber && player.version === command.seatVersion &&
      player.returnProof === command.returnProof && player.screenProof === command.screenProof);
  }

  private get teamSize() {
    const config = this.info.match.config;
    return config.mode !== "cup" ? config.teamSize : 0;
  }

  get teams() {
    const { config } = this.info.match;
    return exchangeTeams(config.mode === "relay" ? config.teamCount : 2);
  }

  get full() {
    const { config } = this.info.match;
    return this.players.length === (config.mode === "cup" ? config.size : this.teams.length * this.teamSize);
  }

  get ready() {
    return this.full && this.actors().every(actor => connected(actor) && actor.confirmed &&
      (actor.kind === "director" || !!actor.inputProof));
  }

  // A room-local random ID keeps the draw independent of seating order and
  // account IDs. A returning guest can only be identified by their label.
  private draw() {
    const names = labels(this.players);
    const entries = this.players.map(({ login, team }, i) => {
      const key = login ? "account:" + login.userId : "guest:" + names[i];
      const memberId = this.entrants.get(key) ?? crypto.randomUUID();
      this.entrants.set(key, memberId);
      return { name: names[i], memberId, team };
    });
    if (this.info.match.config.mode === "cup") {
      const ids = entries.map(p => p.memberId);
      const key = cupRosterKey(ids);
      const draw = this.cupDraws.get(key) ?? cupDraw(ids, permutation(ids.length));
      this.cupDraws.set(key, draw);
      this.slots = draw.map(id => names[ids.indexOf(id)]);
      return;
    }
    const key = exchangeRules.rosterKey(entries);
    const draw = this.draws.get(key) ?? exchangeRules.draw(entries, permutation(this.teamSize));
    this.draws.set(key, draw);
    this.pairs = exchangeRules.displayPairs(entries, draw);
  }

  private changed() {
    this.pairs = undefined;
    this.slots = undefined;
    this.revision++;
    for (const actor of this.actors()) {
      actor.confirmed = false;
      if (actor.kind === "player") actor.inputProof = undefined;
    }
  }

  add(cmd: Apply, login: Identity | null): Player | LiveReply {
    if (this.missingProofs.has(cmd.returnProof)) return deny();
    if (this.players.some(player => (login && player.login?.userId === login.userId) ||
      player.returnProof === cmd.returnProof || player.screenProof === cmd.screenProof)) return deny("conflict");
    const cup = this.info.match.config.mode === "cup";
    if (cup ? cmd.team !== undefined : !cmd.team || !this.teams.includes(cmd.team)) return deny();
    if (this.info.match.config.mode === "relay") {
      if (!cmd.leg || !Number.isInteger(cmd.leg) || cmd.leg < 1 || cmd.leg > this.teamSize) return deny();
      if (this.players.some(p => p.team === cmd.team && p.leg === cmd.leg)) return deny("occupied");
    } else if (cmd.leg !== undefined) return deny();
    if (cup ? this.full : this.players.filter(player => player.team === cmd.team).length >= this.teamSize) return deny("full");
    const player: Player = {
      kind: "player", login, number: this.nextNumber++, version: 1, seenUntil: 0, confirmed: false,
      name: cmd.name, affiliation: cmd.affiliation, team: cmd.team ?? "blue", leg: cmd.leg,
      screenProof: cmd.screenProof, returnProof: cmd.returnProof, releaseAt: Date.now() + FIRST_CONNECTION_MS,
    };
    this.players.push(player);
    this.changed();
    return player;
  }

  remove(player: Player) {
    const i = this.players.indexOf(player);
    if (i < 0) return deny("changed");
    this.players.splice(i, 1);
    this.changed();
    return ok;
  }

  confirm(actor: Actor, cmd: Extract<Command, { action: "confirm" }>) {
    if (!this.full || this.revision !== cmd.revision) return deny("changed");
    if (actor.kind === "player" && cmd.role === "player") {
      if (actor.confirmed && actor.inputProof !== cmd.inputProof) return deny("changed");
      if (!actor.confirmed) actor.preparedAt = Date.now();
      actor.inputProof = cmd.inputProof;
    }
    actor.confirmed = true;
    const {mode} = this.info.match.config;
    if (this.ready && ((mode === "wins" && !this.pairs) || (mode === "cup" && !this.slots))) this.draw();
    return ok;
  }

  seated(player: Player): LiveReply {
    return { status: "seated", ...this.scope, seatNumber: player.number, seatVersion: player.version,
      loginRequired: !!player.login, expiresAt: this.expiresAt };
  }

  // A new document knows only the staged proof, not the operation that
  // will issue it. If its lookup gets here first, a negative answer must
  // prevent both a late application and a late rotation to that proof.
  recovery(cmd: Restore): Player | LiveReply {
    const player = this.players.find(player => player.returnProof === cmd.returnProof ||
      (player.restored?.operationId === cmd.operationId && player.restored.previous === cmd.returnProof &&
        player.screenProof === cmd.screenProof && player.returnProof === cmd.nextReturnProof));
    if (player) return player;
    if (!this.missingProofs.has(cmd.returnProof)) {
      if (this.missingProofs.size >= MAX_MISSING_PROOFS) return deny("throttled");
      this.missingProofs.add(cmd.returnProof);
    }
    return deny();
  }

  restore(player: Player, cmd: Restore, identity: Identity | null, beforeStart: boolean) {
    const original = player.returnProof === cmd.returnProof;
    if (!original) return loginError(player.login, identity) ?? this.seated(player);
    if (player.restored?.operationId === cmd.operationId) return deny("conflict");
    if (player.cancelledReturns?.has(cmd.operationId) || this.missingProofs.has(cmd.nextReturnProof)) {
      return deny("uncommitted");
    }
    if (connected(player)) return pending(Math.max(200, player.seenUntil - Date.now()));
    if (cmd.action === "return-status") {
      // Preserve the original return proof. Only a fresh operation may
      // rotate this version after a negative status response.
      (player.cancelledReturns ??= new Set()).add(cmd.operationId);
      return deny("uncommitted");
    }
    if (this.players.some(other => other.returnProof === cmd.nextReturnProof)) return deny();
    if (beforeStart || player.screenProof !== cmd.screenProof || player.inputProof !== cmd.inputProof) {
      player.inputProof = undefined;
    }
    player.version++;
    player.cancelledReturns = undefined;
    player.restored = { operationId: cmd.operationId, previous: player.returnProof };
    player.screenProof = cmd.screenProof;
    player.returnProof = cmd.nextReturnProof;
    player.ticket = undefined;
    if (player.login) player.login = identity;
    if (!player.inputProof) player.confirmed = false;
    return this.seated(player);
  }

  view(actor: Actor, closesAt: number): TournamentView {
    const names = labels(this.players);
    const director = actor.kind === "director";
    return {
      ...this.info, role: actor.kind, phase: "lobby", revision: this.revision, closesAt,
      hostConfirmed: this.holder.confirmed, canStart: director && this.ready,
      ...(director && { invite: this.invite }),
      ...(this.pairs && this.ready && { pairs: this.pairs }),
      roster: this.players.map((player, i) => ({
        seatNumber: player.number, name: names[i], ...(this.info.match.config.mode !== "cup" && {team:player.team}), ...(player.leg && {leg:player.leg}), connected: connected(player),
        confirmed: player.confirmed, self: player === actor, organizer: player.login?.userId === this.ownerId,
        ...(director && player.affiliation && { affiliation: player.affiliation }),
      })),
    };
  }
}
