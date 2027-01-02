import { PRESET_PACKS } from "../../../shared/presets";
import { temporaryDraw } from "../temporary-fixed";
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

type Guest = { identity: bigint; name: string; team: ExchangeTeam };
type GuestSlot = Guest & { memberId: string };

// Match a confirmed roster before using the literal name of an unrecognised
// guest. A known change of side cannot be hidden by a same-name replacement.
function matchGuests(guests: Guest[], previous: GuestSlot[]) {
  const vacant = new Set(previous);
  const ids = new Map<Guest, string>();
  let renamed = false;
  for (const guest of guests) {
    const slot = previous.find(p => p.identity === guest.identity);
    if (!slot) continue;
    if (slot.team !== guest.team || !vacant.delete(slot)) return;
    if (guest.name !== slot.name) renamed = true;
    ids.set(guest, slot.memberId);
  }
  const matches = ids.size;
  for (const guest of guests) {
    if (ids.has(guest)) continue;
    const slot = previous.find(p => vacant.has(p) && p.name === guest.name && p.team === guest.team);
    if (!slot) return;
    vacant.delete(slot);
    ids.set(guest, slot.memberId);
  }
  return { ids, matches, renamed };
}

// All roster mutations are local and synchronous. A seat number is never
// reused in a room. The stored result will assign match-local numbers.
export class Lobby {
  readonly info: RoomInfo;
  readonly fixedDraw?: ReturnType<typeof temporaryDraw>;
  readonly expiresAt: number;
  readonly players: Player[] = [];
  readonly invite: string;
  private readonly missingProofs = new Set<string>();
  private nextNumber = 1;
  private readonly draws = new Map<string, ExchangePair[]>();
  private readonly accounts = new Map<string, string>();
  readonly #guestRosters = new Map<string, GuestSlot[][]>();
  readonly #drawAliases = new Map<bigint, bigint>();
  private readonly seatedGuests = new WeakMap<Player, bigint>();
  readonly #drawSeed = BigInt("0x" + crypto.randomUUID().replaceAll("-", ""));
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
    const { config, packId } = snapshot.match;
    if (config.mode === "relay" && config.wordsPerLeg !== undefined) {
      const pack = PRESET_PACKS.find(p => p.id === packId)!;
      this.fixedDraw = temporaryDraw(config, { id: packId, title: pack.title,
        words: pack.words.map((word, i) => ({ ...word, id: packId + "-w-" + (i + 1) })),
      }, snapshot.openedAt!);
      if (!this.fixedDraw || this.fixedDraw.startBy !== snapshot.startDeadline) throw new Error("Invalid fixed relay draw");
    }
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

  private accountId({ userId }: Identity) {
    const id = this.accounts.get(userId) ?? crypto.randomUUID();
    this.accounts.set(userId, id);
    return id;
  }

  // Synchronous room-local fingerprint of the two application UUIDs. Only
  // used for draw matching, never as a seat, login or input credential.
  private guestFingerprint(player: Player) {
    let fingerprint = 0n;
    for (const char of player.screenProof + ":" + player.returnProof) {
      fingerprint = (fingerprint * this.#drawSeed + BigInt(char.charCodeAt(0))) % ((1n << 127n) - 1n);
    }
    return fingerprint;
  }

  private assignGuestSlots(accounts: string, guests: Guest[]) {
    const history = this.#guestRosters.get(accounts) ?? [];
    let best: ReturnType<typeof matchGuests>;
    // Prefer the most exact matches, then the most recent roster. Retain
    // older assignments when a substitute temporarily fills a namesake's slot.
    for (const [index, previous] of history.entries()) {
      const candidate = matchGuests(guests, previous);
      if (!candidate) continue;
      if (!best || candidate.matches > best.matches) best = candidate;
      if (candidate.matches === guests.length && !candidate.renamed) {
        if (index) {
          history.splice(index, 1);
          history.unshift(previous);
        }
        return guests.map(guest => candidate.ids.get(guest)!);
      }
    }
    const slots = guests.map(guest => ({ ...guest, memberId: best?.ids.get(guest) ?? crypto.randomUUID() }));
    history.unshift(slots);
    this.#guestRosters.set(accounts, history);
    return slots.map(slot => slot.memberId);
  }

  private draw() {
    const names = labels(this.players);
    const guests: Guest[] = [];
    const entries = this.players.map((player, i) => {
      if (!player.login) guests.push({ identity: this.seatedGuests.get(player)!, name: player.name, team: player.team });
      return { name: names[i], team: player.team, memberId: player.login ? this.accountId(player.login) : "" };
    });
    if (guests.length) {
      // Fixed capacity: identical account sides also imply identical guest counts.
      const accounts = exchangeRules.rosterKey(entries.filter(p => p.memberId));
      const slots = this.assignGuestSlots(accounts, guests);
      let index = 0;
      for (const entry of entries) if (!entry.memberId) entry.memberId = slots[index++];
    }
    const cup = this.info.match.config.mode === "cup";
    const key = cup ? cupRosterKey(entries.map(p => p.memberId)) : exchangeRules.rosterKey(entries);
    if (cup) {
      const ids = entries.map(p => p.memberId);
      const draw = this.cupDraws.get(key) ?? cupDraw(ids, permutation(ids.length));
      this.cupDraws.set(key, draw);
      this.slots = draw.map(id => names[ids.indexOf(id)]);
      return;
    }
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
    // Bind the application before a reconnect can rotate the seat proofs.
    if (!login && (cup || this.info.match.config.mode === "wins")) {
      const fingerprint = this.guestFingerprint(player);
      let identity = this.#drawAliases.get(fingerprint) ?? fingerprint;
      // A rotated pair may be presented while its original seat is still
      // occupied. Keep that seat distinct without granting any authority.
      if (this.players.some(p => this.seatedGuests.get(p) === identity)) {
        identity = -BigInt(player.number);
        this.#drawAliases.set(fingerprint, identity);
      }
      this.seatedGuests.set(player, identity);
    }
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
    this.drawIfReady();
    return ok;
  }

  drawIfReady() {
    const {mode} = this.info.match.config;
    if (this.ready && ((mode === "wins" && !this.pairs) || (mode === "cup" && !this.slots))) this.draw();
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

  restore(player: Player, cmd: Restore, identity: Identity | null, beforeStart: boolean, inLobby = beforeStart,
    beforeRotation?: () => void) {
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
    // Retire the old transport with its original proofs only once rotation is certain.
    beforeRotation?.();
    if (beforeStart || player.screenProof !== cmd.screenProof || player.inputProof !== cmd.inputProof) {
      player.inputProof = undefined;
    }
    player.version++;
    player.cancelledReturns = undefined;
    player.restored = { operationId: cmd.operationId, previous: player.returnProof };
    player.screenProof = cmd.screenProof;
    player.returnProof = cmd.nextReturnProof;
    // Only a committed rotation links the new pair to this seat's draw ID.
    // Keep older pairs until a distinct occupied seat claims one of them.
    const drawId = this.seatedGuests.get(player);
    if (inLobby && drawId !== undefined) this.#drawAliases.set(this.guestFingerprint(player), drawId);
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
        confirmed: player.confirmed && (!player.leg || connected(player)), self: player === actor, organizer: player.login?.userId === this.ownerId,
        ...(director && player.affiliation && { affiliation: player.affiliation }),
      })),
    };
  }
}
