import type { CupAnswer, CupConfig, CupRound, CupSlots, CupView } from "../../shared/cup";
import { cupAnnouncement, cupDraw, cupRosterKey, cupTies, scoreCup } from "../../shared/cup-rules";
import type { ExchangeRecord } from "../../shared/exchange";
import { LIVE_HEARTBEAT, type LiveLobby, type LivePack, type LiveReceipt, type LiveView } from "../../shared/room-live";
import { permutation } from "./exchange-match";
import type { RelayConnected } from "./relay-match";
import { openLobby, type FinishedRound, type Game, type RoomState, type Viewer } from "./round";

type Lobby = Extract<RoomState["round"], { kind: "lobby" }>;
type Waiting = { until: number; expired: boolean; declined: Set<string> };
const changed = "名簿が変わりました。もう一度確認してください。";
const ended = "この回の参加受付は終了しました。";
const wrongTab = "参加したタブで操作してください。";

// The initial draw uses guest IDs. Only its disambiguated names, and never
// the guest IDs or the individual records used to score a match, go on the board.
export class CupMatch {
  private entries = new Set<string>();
  private confirmations = new Set<string>();
  private hostConfirmed = false;
  private draws = new Map<string, string[]>();
  private names = new Map<string, string>();
  private slots?: CupSlots;
  private rounds: CupRound[] = [];
  private ranks?: string[][];
  private cancelled?: true;
  private notice?: CupView["notice"];
  private waiting?: Waiting;
  private receipts = new Map<string, { memberId: string; tab: string; receipt: LiveReceipt }[]>();
  revision = 1;
  revealedAt?: number;

  constructor(readonly config: CupConfig, private state: RoomState) {}

  get filled() { return this.entries.size === this.config.size; }
  get started() { return !!this.names.size; }
  get pending() { return !!this.waiting; }
  get ended() { return !!this.ranks || !!this.cancelled; }

  name(id: string) { return this.names.get(id); }

  acceptsReply(now: number) { return !!this.waiting && now < this.waiting.until; }

  receipt(viewer: Viewer, id: string) {
    const row = this.receipts.get(id)?.find(r => r.memberId === viewer.member?.id && r.tab === viewer.tab);
    return row && { receipt: row.receipt };
  }

  checkJoin(memberId: string, now: number) {
    if (!this.started) return this.filled && !this.entries.has(memberId) ? "打鍵杯は満員です。" : undefined;
    if (!this.waiting || !this.acceptsReply(now) || !this.slots?.includes(memberId) ||
        this.waiting.declined.has(memberId)) return ended;
  }

  membership(id: string, joined: boolean) {
    if (this.started) {
      if (!joined) this.waiting?.declined.add(id);
      return;
    }
    if (this.entries.has(id) === joined) return;
    if (joined) this.entries.add(id);
    else this.entries.delete(id);
    this.revision++;
    this.confirmations.clear();
    this.hostConfirmed = false;
    this.slots = undefined;
  }

  confirm(lobby: Lobby, viewer: Viewer, revision: number) {
    if (this.started || !this.filled || revision !== this.revision) return changed;
    const me = viewer.member?.id;
    const seat = lobby.seats.find(s => s.memberId === me);
    if (!me || (!seat && !viewer.owner) || (seat && seat.tab !== viewer.tab)) return wrongTab;
    if ((!seat || this.confirmations.has(me)) && (!viewer.owner || this.hostConfirmed)) return;
    if (seat) this.confirmations.add(me);
    if (viewer.owner) this.hostConfirmed = true;
    if (this.hostConfirmed && this.confirmations.size === this.config.size) {
      const ids = [...this.entries];
      const key = cupRosterKey(ids);
      const order = this.draws.get(key) ?? cupDraw(ids, permutation(ids.length));
      this.draws.set(key, order);
      this.slots = order;
    }
    return true;
  }

  begin(game: Game) {
    for (const p of game.players) this.names.set(p.memberId, p.name);
    this.draws.clear();
    this.confirmations.clear();
  }

  // The reply is tied to this round, not to the arrival order of the other
  // replies. Declining is final, even when the player later changes tabs.
  decline(lobby: Lobby, viewer: Viewer, revision: number, now: number, seatVersion?: number) {
    const me = viewer.member?.id;
    if (!me || !this.waiting || !this.slots?.includes(me) || revision !== this.revision) return ended;
    // Acknowledge retries of explicit declines, even after the cutoff.
    if (this.waiting.declined.has(me)) return;
    if (!this.acceptsReply(now)) return ended;
    const index = lobby.seats.findIndex(s => s.memberId === me);
    const seat = lobby.seats[index];
    if (seat && seat.tab !== viewer.tab && !viewer.owner) return wrongTab;
    // An earlier decline sent while unseated cannot revoke a later join.
    if (seat?.seatVersion !== seatVersion) return "自分の席が変わりました。最新の待機状況を確認してください。";
    if (seat) lobby.seats.splice(index, 1);
    this.waiting.declined.add(me);
    this.state.version++;
  }

  private answers(lobby: Lobby): (CupAnswer | null)[] {
    return this.slots!.map(id => {
      if (id === null) return null;
      if (this.waiting!.declined.has(id)) return "declined";
      const seat = lobby.seats.find(s => s.memberId === id);
      if (!seat) return this.waiting!.expired ? "declined" : "pending";
      return seat.unreadySince === null ? "ready" : "preparing";
    });
  }

  get deadline() {
    const lobby = this.state.round;
    if (!this.waiting || lobby?.kind !== "lobby") return Infinity;
    return Math.min(this.waiting.expired ? Infinity : this.waiting.until,
      ...lobby.seats.map(seat => seat.unreadySince === null ? seat.lastSeen + 2 * LIVE_HEARTBEAT : Infinity));
  }

  // Later rounds keep the seats of responding players, including a disconnected
  // page. They can transfer and prepare again. Only the two cuts below decide
  // eligibility: once at the reply deadline, then at the host's signal.
  advance(lobby: Lobby, now: number, connected?: RelayConnected) {
    const wait = this.waiting!;
    const check = (at: number) => {
      for (const seat of lobby.seats) {
        if (seat.unreadySince !== null) continue;
        // A late timer knows past heartbeats and observed disconnects. The
        // socket's current readyState cannot be backdated to that cutoff.
        if (seat.lastSeen + 2 * LIVE_HEARTBEAT <= at ||
            (at === now && connected && !connected(seat.memberId, seat.tab, at))) {
          seat.unreadySince = at;
          this.state.version++;
        }
      }
    };
    if (!wait.expired && now >= wait.until) {
      check(wait.until);
      wait.expired = true;
      // A timeout has the same bracket outcome as a decline, but is not
      // an earlier request that a late first decline can acknowledge.
      lobby.seats = lobby.seats.filter(s => s.unreadySince === null);
      this.state.version++;
    }
    check(now);
  }

  startError(lobby: Lobby, revision?: number) {
    if (revision !== this.revision) return changed;
    if (!this.started) {
      if (!this.filled || !this.slots || lobby.seats.length !== this.config.size) return "全員の名簿確認を待ってください。";
      if (lobby.seats.some(s => s.unreadySince !== null)) return "全員の準備が整うまでお待ちください。";
    } else {
      if (!this.waiting) return ended;
      if (!this.waiting.expired && this.answers(lobby).some(a => a === "pending" || a === "preparing")) {
        return "参加の返答と準備がそろうまでお待ちください。";
      }
    }
  }

  // Keep byes in the bracket, but out of the typing game. Neither the order
  // nor the private score table is for somebody who advances without playing.
  select(lobby: Lobby) {
    const ready = new Set(lobby.seats.filter(s => s.unreadySince === null).map(s => s.memberId));
    const slots = this.slots!.map(id => id !== null && ready.has(id) ? id : null);
    this.slots = slots;
    lobby.seats = lobby.seats.filter(s => {
      const i = slots.indexOf(s.memberId);
      return i !== -1 && slots[i ^ 1] !== null;
    });
    this.waiting = this.notice = undefined;
  }

  private labels(slots: CupSlots) {
    return slots.map(id => id === null ? null : this.names.get(id)!);
  }

  // Called once by the room, after collection and before making a new lobby.
  // Draw picks become the stored outcome. No projection ever rolls the dice.
  reveal(result: FinishedRound, closesAt: number) {
    const { id, number, revealedAt, players } = result;
    const slots = this.slots!;
    const records = new Map<string, ExchangeRecord>();
    for (const p of players) {
      if (p.score) records.set(p.memberId, { status: "accepted", score: p.score.score });
      else records.set(p.memberId, { status: p.receipt === "withdrawn" || p.receipt === "empty" ? p.receipt : "missing" });
    }
    const picks = new Map<number, 0 | 1>();
    for (const pair of cupTies(number, slots, records)) {
      picks.set(pair, crypto.getRandomValues(new Uint8Array(1))[0] < 128 ? 0 : 1);
    }
    const { outcomes, next, ranks } = scoreCup(number, slots, records, picks);
    this.rounds.push({ number, slots: this.labels(slots), outcomes });
    this.revealedAt = revealedAt;
    this.notice = {
      id: id + ".cup", at: revealedAt, expiresAt: closesAt, output: "common",
      text: cupAnnouncement(number, this.config.size, !!ranks),
    };
    this.slots = next;
    this.ranks = ranks?.map(group => group.map(id => this.names.get(id)!));
    if (next) {
      this.revision++;
      this.waiting = { until: revealedAt + this.config.replySeconds * 1000, expired: false, declined: new Set() };
    }
  }

  remember(game: Game) {
    this.receipts.set(game.id, game.players.flatMap(({ memberId, tab, receipt }) => receipt ? [{ memberId, tab, receipt }] : []));
  }

  open(pack: LivePack, expiresAt: number) {
    openLobby(this.state, pack, this.revealedAt!, { expiresAt });
    // The preceding round may have had only byes and no score table.
    if (this.state.round?.kind === "lobby") this.state.round.number = this.rounds.length + 1;
  }

  cancel() {
    this.waiting = this.slots = this.notice = undefined;
    this.cancelled = true;
    delete this.state.round;
    this.state.version++;
  }

  private lobbyView(lobby: Lobby, view: LiveLobby, directing: boolean) {
    // Later rounds may start with zero typing pairs, still only from the
    // live directing page. A disconnected owner's snapshot is insufficient.
    view.canStart = directing && (this.started || view.canStart) && !this.startError(lobby, this.revision);
    view.cup = { ...this.config, revision: this.revision, hostConfirmed: !!view.roster && this.hostConfirmed };
    if (this.started || !view.roster) return;
    const names = new Map<string, string>();
    for (const [i, row] of view.roster.entries()) {
      const id = lobby.seats[i].memberId;
      row.confirmed = this.confirmations.has(id);
      names.set(id, row.name);
    }
    if (this.slots) view.cup.slots = this.slots.map(id => id === null ? null : names.get(id)!);
  }

  project(viewer: Viewer, view: LiveView, directing: boolean) {
    const round = this.state.round;
    const me = viewer.member && this.name(viewer.member.id);
    if (this.started && !me && !viewer.owner) {
      view.round = null;
      return;
    }
    if (round?.kind === "lobby" && view.round?.kind === "lobby") this.lobbyView(round, view.round, directing);
    if (!this.started) return;
    if (round?.kind === "game" && view.round?.kind === "game") {
      delete view.round.total;
      delete view.round.received;
      view.round.cup = { ...this.config, ...(round.collecting && { collecting: true }) };
    }
    view.cup = {
      ...this.config, me, rounds: this.rounds.slice(), ranks: this.ranks, cancelled: this.cancelled, notice: this.notice,
      current: round && this.slots ? {
        number: round.number, slots: this.labels(this.slots),
        ...(round.kind === "lobby" && { answers: this.answers(round), replyBy: this.waiting!.until,
          replyClosed: this.waiting!.expired || undefined }),
      } : undefined,
    };
  }
}
