import { PRESET_PACKS } from "../../shared/presets";
import { TEMP_FINISH_WINDOW, type LiveHistory, type LiveView } from "../../shared/room-live";
import type { LiveMeter } from "./metrics";
import { freezePack } from "./pack";
import { Progress } from "./progress";
import {
  action, advance, disconnected, finishedRound, heartbeat, nextDeadline, openLobby, standings,
  startRound, viewFor, type FinishedRound, type RoomState, type Viewer,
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
  readonly lastStart: number;
  pack: ReturnType<typeof preset>;
  progress = new Progress();
  private history: FinishedRound[] = [];
  // A key means the guest was in a revealed round. Even a player
  // without an accepted score can read that round's standings.
  private best = new Map<string, number | undefined>();
  private names = new Map<string, string>();
  private away = new Map<number, number>();
  private openedAt: number;
  private closesAt: number;
  private readOnly = false;

  constructor(packId: string, now: number, expiresAt: number, private meter?: LiveMeter) {
    this.expiresAt = expiresAt;
    this.lastStart = expiresAt - TEMP_FINISH_WINDOW;
    this.closesAt = this.lastStart;
    this.openedAt = now;
    this.pack = preset(packId, now);
    openLobby(this.state, this.pack, now, { expiresAt });
    this.meter?.open(this.state, now);
  }

  get inviteDeadline() {
    const round = this.state.round;
    // Keep credentials usable across a last-second start, even for a
    // disconnected player. Once the final game is known, tighten the limit.
    return this.readOnly || (round?.kind === "game" && round.endsAt >= this.lastStart)
      ? this.closesAt : this.expiresAt;
  }

  get deadline() {
    const { state } = this;
    // The server accepts a start at the exact cutoff millisecond.
    return Math.min(Math.max(this.closesAt, this.lastStart + 1), nextDeadline(state),
      state.round?.kind === "lobby" ? this.lastStart + 1 : Infinity, ...this.away.values());
  }

  // False means the invite is dead. Its caller must release all connections
  // and drop this object, including the standings and the guest identities.
  advance(now: number) {
    if (now > this.lastStart && now >= this.closesAt) return false;
    const { state } = this;
    advance(state, now, (result, game) => {
      this.meter?.reveal(game);
      this.history.push(finishedRound(result));
      for (const { memberId, score } of result.players) {
        const previous = this.best.get(memberId);
        this.best.set(memberId, score ? Math.max(score.score, previous ?? 0) : previous);
      }
    });
    const result = state.result;
    if (result?.reopen) {
      this.progress = new Progress();
      this.openedAt = result.revealedAt;
      this.pack = preset(result.packId, result.revealedAt);
      openLobby(state, this.pack, result.revealedAt, { expiresAt: this.expiresAt });
      advance(state, now);
    }
    const lobby = state.round;
    if (!lobby) return this.readOnly;
    if (lobby.kind === "lobby") {
      for (const [version, at] of this.away) {
        if (now < at) continue;
        this.away.delete(version);
        const i = lobby.seats.findIndex(s => s.seatVersion === version);
        if (i !== -1) {
          lobby.seats.splice(i, 1);
          state.version++;
        }
      }
      if (now > this.lastStart) {
        // Only a completed late start can leave time for history here.
        // Two minutes from reveal is always later than two from acceptance.
        this.readOnly = true;
        delete state.round;
        state.version++;
        this.away.clear();
      }
    }
    return true;
  }

  viewer(guest: string, tab: string, owner: boolean): Viewer {
    return { member: { id: guest, nickname: this.names.get(guest) ?? "" }, tab, owner };
  }

  connect(viewer: Viewer, now: number) {
    // A duplicated tab may take over hosting without taking the playing
    // seat. Only the page that currently hosts can block its own start.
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
    this.ping(viewer, now);
  }

  ping(viewer: Viewer, now: number) {
    heartbeat(this.state, viewer, now);
    const lobby = this.state.round;
    if (lobby?.kind === "lobby") {
      const seat = lobby.seats.find(s => s.tab === viewer.tab && s.memberId === viewer.member?.id);
      if (seat) this.away.delete(seat.seatVersion);
    }
  }

  disconnect(viewer: Viewer, now: number) {
    const lobby = this.state.round;
    if (lobby?.kind === "lobby") {
      const seat = lobby.seats.find(s => s.tab === viewer.tab && s.memberId === viewer.member?.id);
      if (seat) this.away.set(seat.seatVersion, now + 10_000);
    }
    disconnected(this.state, viewer, now, false);
  }

  join(viewer: Viewer, id: string, nickname: string | undefined, now: number) {
    const member = viewer.member!;
    const name = this.names.get(member.id) ?? nickname;
    if (!name) return "ニックネームを入力してください。";
    if (nickname && name !== nickname) return "このルームではすでに名前が決まっています。表示された名前で参加してください。";
    const candidate = { ...viewer, member: { ...member, nickname: name } };
    const problem = action(this.state, id, candidate, "join", now);
    if (problem) return problem;
    if (!viewer.owner && !this.names.has(member.id)) this.meter?.invited(now);
    member.nickname = name;
    this.names.set(member.id, name);
  }

  start(id: string, now: number) {
    if (now > this.lastStart) return "スタートの受付を終了しました。";
    const problem = startRound(this.state, id, this.pack, now);
    if (!problem) {
      this.meter?.start(this.state, now);
      // Only an accepted start can extend closing. It cannot move lastStart.
      this.closesAt = Math.max(this.closesAt, now + TEMP_FINISH_WINDOW);
      this.away.clear();
    }
    return problem;
  }

  changePack(id: string, packId: string) {
    const lobby = this.state.round;
    if (lobby?.kind !== "lobby" || lobby.id !== id || lobby.seats.length) {
      return "待機している人がいないときに問題集を変更できます。";
    }
    if (lobby.packId === packId) return;
    this.pack = preset(packId, this.openedAt);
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
    lobby.seats.splice(i, 1);
    this.away.delete(seatVersion);
    this.state.version++;
  }

  view(viewer: Viewer): LiveView {
    const view = viewFor(this.state, viewer, this.progress.total);
    const lobby = this.state.round;
    if (view.round?.kind === "lobby") view.round.expiresAt = this.lastStart;
    if (viewer.owner && lobby?.kind === "lobby" && view.round?.kind === "lobby") {
      view.round.roster?.forEach((row, i) => { row.seatVersion = lobby.seats[i].seatVersion; });
    }
    const me = viewer.member?.id;
    // A tab opened before the first join can share a guest identity with
    // another connected tab. Always project the name registered in this room.
    view.nickname = me ? this.names.get(me) : undefined;
    view.temporary = {
      expiresAt: this.inviteDeadline,
      closesAt: this.closesAt,
      hasHistory: viewer.owner ? this.history.length > 0 : !!me && this.best.has(me),
      best: me ? this.best.get(me) : undefined,
    };
    return view;
  }

  read(viewer: Viewer): LiveHistory {
    const results = this.history.flatMap(result => {
      const visible = standings(result, viewer);
      return visible ? [visible] : [];
    });
    return { results: results.reverse() };
  }
}
