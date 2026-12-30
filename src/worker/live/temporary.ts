import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { validCupConfig } from "../../shared/cup-rules";
import { validTemporaryExchange } from "../../shared/exchange-rules";
import { PHRASE_INTERVAL, roomPhrase, validPhrase, type PhraseReply, type RevealPhrase } from "../../shared/temporary-entry";
import { LIVE_BUSY, LIVE_CAPACITY, LIVE_HEARTBEAT } from "../../shared/room-live";
import type { AppBindings } from "../lib/env";
import { connectionLimit, samePage, send, sendPack, temporarySocketInput, type Connection, type Ticket } from "./connections";
import { constantTimeEqual } from "../lib/crypto";
import {
  directoryRequest, quotaRequest, SCORE_PAGE, scorePage, statusOnly, TEMP_LEASE_TTL, temporaryWithdrawal, temporarySecret,
  type NumberedEntry, type TempAdmit, type TempWithdrawal,
  type TempCancel, type TempCommand, type TempConfirmed, type TempCreate, type TempRecover,
} from "./protocol";
import { LiveMeter } from "./metrics";
import { FULL, submit, type Viewer } from "./round";
import { TemporaryPractice } from "./temporary-practice";
import { FixedRelayLatency } from "./fixed-relay-latency";

interface HostTicket extends Ticket {
  host?: string;
  nextHost?: string;
}

const problem = (error: string, status = 409, code?: string) => Response.json({ error, code }, { status });
const ended = (missed = false) => problem("この一時ルームは終了しました。", 410, missed ? "missed-start" : undefined);
const creationFailed = () => problem("一時ルームを作れませんでした。少し待ってからもう一度お試しください。", 503);
const busy = () => problem("接続が混み合っています。", 429, "busy");
const RENEW_AFTER = 2 * 60_000;
const RENEW_RETRY = 15_000;
const encoder = new TextEncoder();
const revealInput = z.strictObject({ type: z.literal("revealPhrase"), id: z.uuid(), requestId: temporarySecret });

async function leaseDeadline(response: Response) {
  if (!response.ok) {
    await statusOnly(response);
    return;
  }
  const grant = await response.json<{ ok: boolean; validUntil: number }>();
  if (grant?.ok === true && Number.isSafeInteger(grant.validUntil)) return grant.validUntil;
}

// Standard sockets and an in-memory deadline timer keep the invite alive.
// Deliberately never use storage, socket attachments or hibernation. A new
// instance cannot reconstruct a lost room, even when given an old ticket.
export class TemporaryLive extends DurableObject<AppBindings> {
  private room?: TemporaryPractice;
  private readonly meter?: LiveMeter;

  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    if (env.observeLive) this.meter = new LiveMeter("temporary", ctx, env.observeLive);
  }

  private lease?: string;
  private leaseSentAt = 0;
  private validUntil = 0;
  private renewAt = Infinity;
  private host?: string;
  private creator?: string;
  private entry?: NumberedEntry;
  // The capability survives the cutoff. The bytes and rate limit belong to this room alone.
  private supportsPhraseReveal = false;
  #phrase?: Uint8Array;
  private lastReveal = -Infinity;
  // Numbered rooms issue their own guest credentials after verifying the
  // phrase. A client-supplied guest ID alone cannot open a protected room.
  private admitted = new Set<string>();
  private recovered = false;
  private claimed = false;
  private confirmed = false;
  private tickets: HostTicket[] = [];
  private peers = new Map<WebSocket, Connection>();
  private latencies = new WeakMap<Connection, FixedRelayLatency>();
  private timer?: ReturnType<typeof setTimeout>;
  private scheduled?: number;
  private published = -1;
  private missedUntil = 0;

  // The Worker sends this small, validated command as a single RPC. Apply
  // it in arrival order with socket messages, before another event can
  // freeze a leg or expire a cup reply. There is no request stream to wait for.
  withdraw(input: TempWithdrawal): Response {
    const now = Date.now();
    const command = temporaryWithdrawal.safeParse(input);
    if (!command.success) return problem("送信内容を確認してください。", 400);
    return this.event(now, room => this.command(room, command.data, now));
  }

  async fetch(request: Request): Promise<Response> {
    const arrivedAt = Date.now();
    this.expirePhrase(arrivedAt);
    if (request.headers.get("Upgrade") === "websocket") {
      return this.event(arrivedAt, () => this.open(), false);
    }
    const score = request.headers.get(SCORE_PAGE);
    if (score && this.room?.relay) return this.relayScore(request, score, arrivedAt);
    // Include recruitment: start is accepted only after reading the
    // command and checking every connection at that actual instant.
    const relayRoom = this.room?.isRelay ? this.room : undefined;
    const receive = async () => {
      const command = await request.json<TempCreate | TempCancel | TempConfirmed | TempCommand | TempAdmit | TempRecover>();
      // A delayed request body must not backdate publication or the host's
      // signal. Keep the arrival timestamp for submissions.
      const multiRound = this.room?.isCup || this.room?.isSeries;
      const now = Date.now();
      this.expirePhrase(now);
      if (relayRoom && relayRoom !== this.room) return ended(now < this.missedUntil);
      if (command.op === "decline" || (relayRoom && command.op === "scores") ||
          ((relayRoom || multiRound) && command.op === "leave")) {
        // The public route sends withdrawals through withdraw() synchronously.
        // Do not let a delayed JSON body issue a second, backdated withdrawal.
        // Relay scores likewise require the reservation in relayScore().
        return problem("送信内容を確認してください。", 400);
      }
      if (command.op === "confirmed") {
        if (!this.room || command.lease !== this.lease) return ended();
        this.confirmed = true;
        this.meter?.confirm(this.room.state, command.openedAt);
        return Response.json({ ok: true });
      }
      if (command.op === "cancel") {
        // Only the creating Worker knows the lease. It releases the slot
        // after cancellation, including when the original response was lost.
        if (this.room && (this.lease !== command.lease || this.recovered || this.claimed)) return problem("作成結果は確定済みです。");
        if (this.room) this.finish(false, true);
        return Response.json({ ok: true });
      }
      if (command.op === "create") return this.create(command);
      if (command.op === "recover") return this.event(now, () => {
        if (command.lease !== this.lease) return ended();
        if (this.claimed) return problem("すでに別の画面で進行しています。", 409, "claimed");
        this.recovered = true;
        return Response.json({ host: this.host, guest: this.creator, code: this.entry?.code, startBy: this.room?.fixedDraw?.startBy });
      }, false);
      if (command.op === "admit") return this.event(now, room => this.admit(room, command, now), false);
      return this.event(now, room => this.command(room, command, now, arrivedAt), true,
        command.op === "scores" ? arrivedAt : now);
    };
    // Keep creation and the existing non-relay protocol serialized. A
    // relay's timer, sockets and next order never wait for a command body.
    return relayRoom ? receive() : this.ctx.blockConcurrencyWhile(receive);
  }

  private async relayScore(request: Request, page: string, arrivedAt: number) {
    // Pin this leg's publication, keeping the room free to change batters
    // and receive their progress while an earlier submission is being read.
    const pending = this.event(arrivedAt, room => room.relay!.reserveSubmission(page, arrivedAt), false);
    if (pending instanceof Response) return pending;
    const command = await request.json<TempCommand>().catch(() => undefined);
    await pending?.previous;
    try {
      if (command?.op !== "scores" || scorePage(command) !== page) return problem("送信内容を確認してください。", 400);
      return this.event(Date.now(), room => this.command(room, command, arrivedAt));
    } finally {
      if (pending?.finish) {
        const verifiedAt = Date.now();
        pending.finish(verifiedAt);
        this.event(verifiedAt, () => {}, false);
      }
    }
  }

  private async create({ packId, lease, expiresAt, entry, guest, displayPhrase, exchange, cup }: TempCreate) {
    if (cup !== undefined && (exchange !== undefined || !validCupConfig(cup) || "wordsPerLeg" in cup)) return creationFailed();
    if (exchange !== undefined && !validTemporaryExchange(exchange)) return creationFailed();
    if (displayPhrase !== undefined &&
        (!entry || typeof displayPhrase !== "string" || !validPhrase(displayPhrase) || roomPhrase(displayPhrase) !== displayPhrase)) {
      return creationFailed();
    }
    const sentAt = Date.now();
    if (this.room || expiresAt <= sentAt) return ended();
    // Leave the object empty until the reservation is confirmed. If the
    // request and the Worker's later cancellation are both lost, there is
    // no room or timer that can outlive the 30-second reservation.
    let validUntil: number | undefined;
    try {
      const response = await quotaRequest(this.ctx.exports, lease, { confirm: true });
      validUntil = await leaseDeadline(response);
    } catch { return creationFailed(); }
    const now = Date.now();
    if (validUntil === undefined || now >= Math.min(expiresAt, validUntil, sentAt + TEMP_LEASE_TTL)) return creationFailed();
    try {
      this.room = new TemporaryPractice(packId, now, expiresAt, this.meter, entry?.code, exchange, cup);
    } catch { return creationFailed(); }
    this.missedUntil = 0;
    this.entry = entry;
    this.supportsPhraseReveal = displayPhrase !== undefined;
    this.lastReveal = -Infinity;
    if (displayPhrase !== undefined && now < this.room.lastStart) this.#phrase = encoder.encode(displayPhrase);
    this.creator = guest;
    this.admitted.add(guest);
    this.claimed = this.recovered = false;
    this.confirmed = false;
    this.lease = lease;
    this.extendLease(sentAt, validUntil);
    this.host = crypto.randomUUID();
    this.schedule();
    return Response.json({ host: this.host, startBy: this.room.fixedDraw?.startBy });
  }

  private admit(room: TemporaryPractice, cmd: TempAdmit, now: number) {
    if (!this.entry || (cmd.assignment && cmd.assignment !== this.entry.assignment) ||
        !constantTimeEqual(encoder.encode(this.entry.verifier), encoder.encode(cmd.verifier))) {
      return problem("合言葉を確認してください。", 401);
    }
    // A correct phrase may identify a closed recruitment, but cannot
    // mint access. An existing participant can use their original proof.
    const round = room.state.round;
    if (room.closedForEntry || !round) return Response.json({ availability: "closed" });
    const availability = round.kind === "game" ? "playing" : room.exchangeFull || round.seats.length >= LIVE_CAPACITY ? "full" : "open";
    const guest = this.admitted.has(cmd.guest) ? cmd.guest : crypto.randomUUID().replaceAll("-", "");
    this.admitted.add(guest);
    return Response.json({ guest, now, expiresAt: room.inviteDeadline, availability });
  }

  private command(room: TemporaryPractice, cmd: TempCommand, now: number, received = now) {
    if (this.entry && !this.admitted.has(cmd.guest)) return problem("合言葉を入力してください。", 401, "passcode");
    const proof = this.creator === cmd.guest && !!this.host && (cmd.host === this.host || cmd.pending === this.host);
    const owner = [...this.peers].find(([ws, peer]) => ws.readyState === WebSocket.OPEN && peer.viewer?.owner)?.[1].viewer;
    const ownPage = proof && owner?.tab === cmd.tab && owner.member?.id === cmd.guest;
    if (cmd.op === "ticket" && proof && owner && !ownPage) {
      this.meter?.count("tabs", now);
      return problem("別のタブで進行中です。", 429, "tabs");
    }
    const viewer = room.viewer(cmd.guest, cmd.tab, cmd.op === "ticket" ? proof : ownPage);
    const snapshot = () => Response.json({ view: room.view(viewer, now), now });
    if (cmd.op === "ticket") {
      const others = this.tickets.filter(t => !samePage(t.viewer, viewer));
      const limit = connectionLimit(room.state, viewer, others.map(t => t.viewer), 100, room.fixed?.hasSeat(viewer) || room.relay?.hasSeat(viewer) || room.hasCupSeat(viewer) || room.hasSeriesSeat(viewer));
      if (limit) this.meter?.count(limit === "tabs" ? "tabs" : "ticket", now);
      if (limit === "tabs") return problem("タブの上限に達しました。", 429, "tabs");
      if (limit) return busy();
      const ticket = crypto.randomUUID();
      const nextHost = proof ? crypto.randomUUID() : undefined;
      this.tickets = [...others, { key: ticket, viewer, expires: now + 15_000, host: proof ? this.host : undefined, nextHost }];
      // Rotation commits only after the client has received this response and
      // presented its single-use ticket over the new socket.
      return Response.json({ ticket, nextHost, usedPending: proof && cmd.pending === this.host, expiresAt: room.inviteDeadline, now });
    }
    if (room.fixed && (cmd.op === "status" || cmd.op === "history") &&
        !this.connected(cmd.guest, cmd.tab, now)) return problem("参加中の画面で確認してください。", 403);
    if (cmd.op === "status") return snapshot();
    if (cmd.op === "history") {
      // A host can request history before learning that the socket
      // expired. Never present a guest's partial list as the host's.
      if ((cmd.host || cmd.pending) && !viewer.owner) return problem("主催者の接続を確認してください。", 403, "host-recheck");
      return Response.json(room.read(viewer));
    }
    if (cmd.op === "scores") {
      if (room.fixedDraw) return problem("提出方法を確認してください。", 400);
      const result = room.relay ? room.relay.submit(viewer, cmd.id, cmd.wordLogs, now)
        : room.cupReceipt(viewer, cmd.id) ?? room.seriesReceipt(viewer, cmd.id) ??
          submit(room.state, cmd.id, viewer, room.pack, cmd.wordLogs, received);
      return "error" in result ? problem(result.error, result.status) : Response.json(result);
    }
    if (cmd.op === "leave") {
      const error = room.act(viewer, cmd.id, "leave", now, cmd.seatVersion, cmd.missed);
      return error ? problem(error) : snapshot();
    }
    // A socket can already be closed while its close event is still queued.
    // Only a currently connected page may confirm a roster or direct an
    // exchange. Score retries and withdrawals above keep their own deadlines.
    if (room.isExchange) {
      const connected: Viewer[] = [];
      for (const [ws, peer] of this.peers) {
        if (ws.readyState === WebSocket.OPEN && peer.viewer) connected.push(peer.viewer);
      }
      if (!connected.some(page => samePage(page, viewer))) return problem("参加中の画面で操作してください。", 403);
      if (cmd.op !== "confirm" && cmd.op !== "decline" && !room.isDirector(viewer)) return problem("主催者の画面で操作してください。", 403);
      // A ready seat can outlive its socket. A second tab for the same
      // guest cannot receive the typing order on the original page's behalf.
      const lobby = room.state.round;
      // For later cup rounds the draw stays fixed. A missing player can
      // leave a vacant place instead of blocking everyone at the deadline.
      if (cmd.op === "start" && !room.cupStarted && lobby?.kind === "lobby" && lobby.id === cmd.id &&
          lobby.seats.some(seat => !connected.some(page =>
            page.member?.id === seat.memberId && page.tab === seat.tab && page.owner === seat.owner))) {
        return problem("接続が切れた選手がいます。全員が準備できるまでお待ちください。");
      }
    }
    if (cmd.op === "confirm" || cmd.op === "decline") {
      const error = cmd.op === "decline" ? room.decline(viewer, cmd.id, cmd.revision, now, cmd.seatVersion)
        : room.confirm(viewer, cmd.id, cmd.revision);
      return error ? problem(error) : snapshot();
    }
    if (!viewer.owner) return problem("主催者だけが操作できます。", 403);
    if (cmd.op === "close") {
      const { round } = room.state;
      if (room.fixed ? cmd.id !== room.fixed.match.id : round?.kind === "game" || round?.id !== cmd.id) return problem("練習の状況が変わりました。");
      this.finish();
      return Response.json({ closed: true });
    }
    const error = cmd.op === "pack" ? room.changePack(cmd.id, cmd.packId) :
      cmd.op === "remove" ? room.remove(cmd.id, cmd.seatVersion) :
      cmd.op === "practice" ? room.practice(cmd.id, cmd.revision) :
      cmd.op === "start" ? room.start(cmd.id, now, cmd.revision, this.fixedConnection) : "操作が見つかりません。";
    return error ? problem(error) : snapshot();
  }

  private open() {
    const waiting = [...this.peers].filter(([, data]) => !data.viewer);
    if (waiting.length >= 32) this.drop(waiting[0][0], LIVE_BUSY, "busy");
    const { 0: client, 1: ws } = new WebSocketPair();
    const now = Date.now();
    ws.accept();
    this.peers.set(ws, { since: now, expires: now + 8000, messages: 0, pings: 0 });
    ws.addEventListener("message", e => {
      const arrivedAt = Date.now();
      this.event(arrivedAt, room => this.message(room, ws, e.data, arrivedAt), () => !!this.peers.get(ws)?.viewer);
    });
    const close = (lost: boolean) => {
      const now = Date.now();
      // A replaced socket can deliver the first event after the cutoff.
      this.expirePhrase(now);
      const data = this.peers.get(ws);
      if (!data) return;
      this.event(now, () => {
        if (!this.peers.has(ws)) return; // Already expired in this event.
        if (lost && data.viewer) this.meter?.cut(ws, data.viewer, now, data.expires);
        this.drop(ws, 1000, "closed");
      }, !!data.viewer);
    };
    ws.addEventListener("error", () => close(true));
    // event() also handles the case where the heartbeat deadline won the race.
    ws.addEventListener("close", e => close(!e.wasClean || ![1000, 1001, 1005].includes(e.code)));
    return new Response(null, { status: 101, webSocket: client });
  }

  private authorize(room: TemporaryPractice, ws: WebSocket, data: Connection, key: string, now: number) {
    const index = this.tickets.findIndex(t => t.key === key);
    if (index < 0) return this.drop(ws, 4001, "expired");
    const [ticket] = this.tickets.splice(index, 1);
    const { viewer } = ticket;
    if (viewer.owner && (!ticket.nextHost || ticket.host !== this.host)) return this.drop(ws, 4001, "expired");
    const others: Viewer[] = [];
    const replaced: WebSocket[] = [];
    for (const [peer, info] of this.peers) {
      const old = info.viewer;
      if (!old) continue;
      if (samePage(old, viewer)) replaced.push(peer);
      else if (viewer.owner && old.owner) return this.drop(ws, LIVE_BUSY, "tabs");
      else others.push(old);
    }
    // Replacing the transport of this exact page does not take another spot.
    // Keep the old socket until all checks on the replacement have succeeded.
    const limit = !replaced.length && connectionLimit(room.state, viewer, others, 80, room.fixed?.hasSeat(viewer) || room.relay?.hasSeat(viewer) || room.hasCupSeat(viewer) || room.hasSeriesSeat(viewer));
    if (limit) return this.drop(ws, LIVE_BUSY, limit);
    for (const peer of replaced) this.drop(peer, 4002, "reconnected", true);
    if (viewer.owner) {
      this.host = ticket.nextHost;
      this.claimed = true;
      // A valid host also proves that the create response was delivered
      // even if its internal acknowledgement was lost.
      this.confirmed = true;
    }
    data.viewer = viewer;
    this.meter?.connected(viewer, now);
    data.expires = now + LIVE_HEARTBEAT * 2;
    room.connect(viewer, now, data.expires);
    this.push(room, ws, data, now);
  }

  private message(room: TemporaryPractice, ws: WebSocket, raw: unknown, now = Date.now()) {
    const data = this.peers.get(ws);
    if (!data || ws.readyState !== WebSocket.OPEN) return;
    const invalid = () => this.drop(ws, 1008, "invalid");
    if (now - data.since >= 1000) {
      data.since = now;
      data.messages = 0;
    }
    if (++data.messages > 15 || typeof raw !== "string" || raw.length > 512) return invalid();
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return invalid(); }
    if (input && typeof input === "object" && "type" in input && input.type === "revealPhrase") {
      const request = revealInput.safeParse(input);
      if (!request.success || !data.viewer) return invalid();
      return this.reveal(room, ws, data.viewer, request.data);
    }
    const parsed = temporarySocketInput.safeParse(input);
    if (!parsed.success) return invalid();
    const msg = parsed.data;
    const viewer = data.viewer;
    if (!viewer) return msg.type === "auth" ? this.authorize(room, ws, data, msg.ticket, now) : invalid();
    if (msg.type === "auth") return invalid();
    if (msg.type === "ping") {
      data.pings++;
      data.expires = now + LIVE_HEARTBEAT * 2;
      room.ping(viewer, now, data.expires);
      let fixedProbe: string | undefined;
      if (room.fixedDraw && (!room.fixed || room.fixed.waiting(viewer))) {
        const latency = this.latencies.get(data) ?? new FixedRelayLatency();
        this.latencies.set(data, latency);
        fixedProbe = latency.probe(Date.now());
      }
      send(ws, { type: "pong", now, sent: msg.sent, fixedProbe });
      // A slow HTTP check after a tab switch can use this authenticated
      // socket instead. Echo the marker only to the requesting viewer.
      if (msg.check) this.push(room, ws, data, now, msg.check);
      return;
    }
    const { state } = room;
    const { round, version } = state;
    if (msg.type === "fixed-echo") {
      if (!room.fixedDraw) return invalid();
      this.latencies.get(data)?.echo(msg.probe, now);
      return;
    }
    if (msg.type === "fixed-start" || msg.type === "fixed-submit" || msg.type === "fixed-receipt" ||
        msg.type === "fixed-progress" || msg.type === "fixed-withdraw") {
      if (!room.fixedDraw) return invalid();
      const reply = room.fixed?.receive(viewer, msg, now, this.fixedConnection);
      if (reply) send(ws, reply);
      else if (msg.type !== "fixed-progress" && msg.type !== "fixed-start") this.push(room, ws, data, now);
      return;
    }
    if (msg.type === "relay-progress") {
      room.relay?.sample(viewer, msg, now);
      return;
    }
    if (msg.type === "relay-focus") {
      if (room.isDirector(viewer)) room.relay?.focus(viewer, msg.id, msg.team);
      // A stale request or an unauthorised page only gets its current view.
      if (state.version === version) this.push(room, ws, data, now);
      return;
    }
    if (msg.type === "progress") {
      if (!room.isExchange && round?.kind === "game" && round.id === msg.id &&
          room.progress.update(round, viewer, msg.seq, msg.correctKeys, now)) {
        for (const [peer, { viewer: who }] of this.peers) {
          if (who && (who.owner || round.players.some(p => p.memberId === who.member?.id))) {
            send(peer, { type: "total", id: round.id, total: room.progress.total, at: now });
          }
        }
      }
      return;
    }
    if (room.fixed) {
      if (msg.id === room.fixed.match.id && msg.seatVersion !== undefined && (msg.type === "transfer" || msg.type === "ready" || msg.type === "away") &&
          (msg.type !== "transfer" || !room.hostingElsewhere(viewer)) &&
          (msg.type !== "ready" || data.pings >= 3)) {
        room.fixed.prepare(viewer, msg.type, msg.seatVersion);
      }
      if (state.version === version) this.push(room, ws, data, now);
      return;
    }
    const preparing = room.relay && msg.id === room.relay.id &&
      (msg.type === "transfer" || msg.type === "ready" || msg.type === "away");
    if (!round || (!preparing && (round.id !== msg.id || (round.kind !== "lobby" && msg.type !== "leave")))) {
      this.push(room, ws, data, now);
      // A pack change replaces the lobby id. Scope this notice to the
      // current lobby so the client can offer a retry on the new pack.
      if (msg.type === "join" && round?.kind === "lobby" && !round.seats.some(s => s.memberId === viewer.member?.id)) {
        send(ws, { type: "error", id: round.id, requestedId: msg.id, phase: "lobby", version, op: "join",
          message: "募集内容が変わりました。回と問題集を確認してお申し込みください。" });
      }
      return;
    }
    const error = msg.type === "ready" && ((!room.fixedDraw && data.pack !== msg.id) || data.pings < 3)
      ? "お題を読み込んで時計を合わせてください。"
      : msg.type === "join" ? room.join(viewer, msg.id, msg.nickname, now, msg.team, msg.leg)
      : room.act(viewer, msg.id, msg.type, now, msg.seatVersion, msg.type === "leave" ? msg.missed : undefined);
    if (error === FULL) this.meter?.count("full", now);
    if (error) send(ws, { type: "error", message: error, id: msg.id, phase: round.kind, op: msg.type, version });
    if (state.version === version) this.push(room, ws, data, now);
  }

  private discardPhrase() {
    this.#phrase?.fill(0);
    this.#phrase = undefined;
  }

  private expirePhrase(now: number) {
    if (!this.#phrase) return;
    const room = this.room;
    const round = room?.state.round;
    if (!room || !round || room.closedForEntry || now >= room.lastStart || now >= this.validUntil ||
        (round.kind === "lobby" && now >= Math.min(round.expiresAt, round.ownerUntil))) {
      this.discardPhrase();
    }
  }

  private reveal(room: TemporaryPractice, ws: WebSocket, viewer: Viewer, { id, requestId }: RevealPhrase) {
    // Re-read the authenticated endpoint at dispatch. Do not refresh presence,
    // include the reply in push(), or pass plaintext to the shared sender.
    const now = Date.now();
    this.expirePhrase(now);
    const peer = this.peers.get(ws);
    if (peer?.viewer !== viewer || ws.readyState !== WebSocket.OPEN || peer.expires <= now) return;
    const round = room.state.round;
    let reply: PhraseReply = { type: "phraseUnavailable", id, requestId };
    if (this.room === room && this.entry && this.supportsPhraseReveal && this.#phrase &&
        this.creator === viewer.member?.id && room.isDirector(viewer) &&
        round?.kind === "lobby" && round.id === id && now - this.lastReveal >= PHRASE_INTERVAL) {
      const remainingMs = Math.min(room.lastStart, round.expiresAt, round.ownerUntil, this.validUntil, peer.expires) - now;
      if (remainingMs > 0) {
        reply = { type: "phraseRevealed", id, requestId, phrase: new TextDecoder().decode(this.#phrase), remainingMs };
      }
    }
    try {
      ws.send(JSON.stringify(reply));
      if (reply.type === "phraseRevealed") this.lastReveal = now;
    } catch { /* No retry or logging for a closed endpoint. */ }
  }

  private push(room: TemporaryPractice, ws: WebSocket, data: Connection, now: number, check?: string) {
    if (!data.viewer) return;
    const view = room.view(data.viewer, now);
    if (!room.fixedDraw) sendPack(ws, data, view, room.state, room.pack);
    const supportsPhraseReveal = this.supportsPhraseReveal && room.isDirector(data.viewer) ? true : undefined;
    send(ws, { type: "state", view, now, check, supportsPhraseReveal });
  }

  private drop(ws: WebSocket, code: number, reason: string, replacing = false) {
    const viewer = this.peers.get(ws)?.viewer;
    if (code === LIVE_BUSY) this.meter?.count(reason === "tabs" ? "tabs" : "socket", Date.now());
    this.peers.delete(ws);
    if (viewer && !replacing) this.room?.disconnect(viewer, Date.now());
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  private finish(release = true, cancelled = false) {
    this.discardPhrase();
    this.supportsPhraseReveal = false;
    const now = Date.now();
    const missedStart = !this.room?.cupStarted && !this.room?.seriesStarted &&
      this.room?.state.round?.kind === "lobby" && now > this.room.lastStart;
    // HTTP status and the socket's final message can cross, even when
    // the timer closed the room first. Keep just the reason briefly.
    this.missedUntil = missedStart ? now + 3 * LIVE_HEARTBEAT : 0;
    if (this.room && this.confirmed && !cancelled) this.meter?.close(this.room.state, now);
    const aborted = !this.room?.fixed?.match.result ? this.room?.fixed : undefined;
    const id = this.lease;
    const assignment = this.entry?.assignment;
    this.room = this.host = this.lease = this.creator = this.entry = undefined;
    this.admitted.clear();
    this.tickets.length = 0;
    clearTimeout(this.timer);
    this.scheduled = undefined;
    for (const [ws, data] of this.peers) {
      if (data.viewer) {
        const notify = aborted && (data.viewer.owner || aborted.isPlayer(data.viewer));
        send(ws, notify ? { type: "deleted", cancelled: true } :
          missedStart ? { type: "deleted", missedStart: true } : { type: "deleted" });
      }
      this.drop(ws, 4004, "closed");
    }
    if (!cancelled) this.meter?.flush(now, true);
    if (assignment) this.ctx.waitUntil(directoryRequest(this.ctx.exports, { op: "release", assignment })
      .then(statusOnly).catch(() => undefined));
    if (id && release) this.ctx.waitUntil(quotaRequest(this.ctx.exports, id).then(statusOnly).catch(() => undefined));
  }

  private extendLease(sentAt: number, limit: number) {
    // A repeated confirmation returns the original deadline. Renewals run
    // from receipt, so counting from the start of the request is conservative.
    this.leaseSentAt = sentAt;
    this.validUntil = Math.min(sentAt + TEMP_LEASE_TTL, limit);
    this.renewAt = this.validUntil < this.room!.expiresAt ? sentAt + RENEW_AFTER : Infinity;
  }

  private renew(now: number) {
    const lease = this.lease!;
    this.renewAt = now + RENEW_RETRY;
    this.ctx.waitUntil(quotaRequest(this.ctx.exports, lease, { renew: true }).then(async response => {
      this.expirePhrase(Date.now());
      const limit = await leaseDeadline(response);
      this.expirePhrase(Date.now());
      if (this.lease !== lease) return;
      if (response.status === 409) return this.finish(false);
      // A slow reply may arrive after a later retry. Never let it replace
      // that grant, or reopen a room whose previous deadline already passed.
      if (now <= this.leaseSentAt || limit === undefined) return;
      if (Date.now() >= Math.min(this.validUntil, limit)) return this.finish();
      this.extendLease(now, limit);
      this.schedule();
    }).catch(() => { this.expirePhrase(Date.now()); }));
  }

  private connection(member: string, tab: string, at: number) {
    for (const [ws, data] of this.peers) {
      const { expires, viewer } = data;
      if (expires > at && ws.readyState === WebSocket.OPEN && viewer?.member?.id === member && viewer.tab === tab) return data;
    }
  }

  private readonly connected = (member: string, tab: string, at: number) => !!this.connection(member, tab, at);

  private readonly fixedConnection = (member: string, tab: string, at: number) => {
    const data = this.connection(member, tab, at);
    return data && (this.latencies.get(data)?.limitMs ?? 0);
  };

  private event<T>(now: number, apply: (room: TemporaryPractice) => T, sample: boolean | (() => boolean) = true,
    scoreArrivedAt = now): T | Response {
    const room = this.room;
    if (!room) return ended(now < this.missedUntil);
    this.expirePhrase(now);
    if (now >= this.validUntil || !room.advance(now, this.connected, scoreArrivedAt)) {
      this.finish();
      return ended(now < this.missedUntil);
    }
    this.expirePhrase(now);
    room.checkReady(now);
    for (const [ws, data] of this.peers) if (data.expires <= now) {
      if (data.viewer) this.meter?.cut(ws, data.viewer, now, data.expires);
      this.drop(ws, 4001, "expired");
    }
    this.tickets = this.tickets.filter(t => t.expires > now);
    const response = apply(room);
    this.expirePhrase(Date.now());
    if (this.room && now >= this.renewAt) this.renew(now);
    if (this.room && this.published !== room.state.version) {
      const previous = this.published;
      this.published = room.state.version;
      for (const [ws, data] of this.peers) {
        if (room.relay && data.viewer && !room.relay.shouldPush(data.viewer, previous)) continue;
        this.push(room, ws, data, now);
      }
    }
    this.schedule();
    if (this.room && this.meter) {
      room.checkReady(now);
      if (this.confirmed && (typeof sample === "function" ? sample() : sample) &&
          !(response instanceof Response && response.status === 403)) {
        this.meter.sample(room.state, now);
      }
      this.meter.flush(now);
    }
    return response;
  }

  private schedule() {
    if (!this.room) return;
    const at = Math.min(this.room.deadline, this.#phrase ? this.room.lastStart : Infinity,
      this.validUntil, this.renewAt, ...this.tickets.map(t => t.expires),
      ...[...this.peers.values()].map(data => data.expires));
    if (this.scheduled === at) return;
    clearTimeout(this.timer);
    this.scheduled = at;
    this.timer = setTimeout(() => {
      this.scheduled = undefined;
      this.event(Date.now(), () => {});
    }, Math.max(1, at - Date.now()));
  }
}
