import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { exchangeTeams } from "../../../shared/exchange";
import { matchStartDeadline } from "../../../shared/tournament/settings";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { LIVE_DURATION, LIVE_LEAD } from "../../../shared/room-live";
import { matchExample, scopeExample as scope, tournamentExample } from "../../../shared/tournament/examples";
import type { Control, Seat } from "../../../shared/tournament/live";
import { tournamentRecords } from "../../tournament";
import type { Identity, Snapshot, TournamentRecords } from "../../tournament/ports";
import { NOW } from "../../tournament/sql";
import type { Lease } from "./lease";
import { type Actor, type Holder } from "./lobby";
import { arrivalOf, type Command, type Submission } from "./protocol";
import { Room } from "./room";

export const time = Date.UTC(2026, 11, 27, 1);
export const offset = 90_000;
export const relayKeysClose = 10_000 + LIVE_DURATION;
export const keysClose = LIVE_LEAD + LIVE_DURATION;
export const id = () => crypto.randomUUID();
export const advance = (duration: number) => vi.advanceTimersByTimeAsync(duration);
export let database: DatabaseSync;

// Use the production D1 statements with an in-memory SQLite clock 90s ahead
// of the room. Only the binding adapter and the two clocks are simulated.
function localDB() {
  database = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle")
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    database.exec(readFileSync("drizzle/" + file, "utf8"));
  }
  let d1Elapsed = 0;
  database.function("test_now", () => Date.now() + offset + d1Elapsed);
  database.function("advance_one_ms", () => ++d1Elapsed);
  const db = {
    prepare(text: string) {
      const statement = database.prepare(text.replaceAll(NOW, "test_now()"));
      let values: (string | number | null)[] = [];
      return {
        bind(...args: typeof values) {
          values = args;
          return this;
        },
        query: () => statement.all(...values),
        first: async () => statement.get(...values),
      };
    },
    async batch(queries: Array<{ query(): unknown[] }>) {
      database.exec("BEGIN");
      try {
        const results = queries.map((item) => ({ results: item.query() }));
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return db;
}

beforeEach(() => {
  vi.useFakeTimers({ now: time });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  database.close();
});

export async function setup(dual = true, required = true, ownerLifetime = 7_200_000, match = matchExample, openingDelay = 0, savedSignupMs?: number) {
  const db = localDB();
  const records = tournamentRecords(db);
  const account = (userId: string): Identity => ({
    userId,
    session: { key: id(), expires: time + offset + 7_200_000 },
  });
  const owner = account("owner");
  owner.session.expires = time + offset + ownerLifetime;
  const config = match.config;
  const teams = exchangeTeams(config.mode === "cup" ? 2 : config.teamCount);
  const size = config.mode === "cup" ? config.size : config.teamSize * teams.length;
  const logins = [
    dual ? owner : account("first"),
    account("second"),
    account("third"),
    account("fourth"),
    ...Array.from({ length: size - 4 }, (_, i) => account("additional" + i)),
  ];
  for (const user of [owner, ...logins]) {
    database
      .prepare("INSERT OR IGNORE INTO users(id,email,name,created_at) VALUES(?,?,?,?)")
      .run(user.userId, user.userId + "@example.invalid", user.userId, time + offset);
  }
  database
    .prepare(
      `INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
    VALUES(?,?,'approved',0,0)`,
    )
    .run(owner.userId, id());
  database
    .prepare(
      "INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
    )
    .run(
      scope.tournamentId,
      owner.userId,
      id(),
      tournamentExample.name,
      tournamentExample.organizerName,
      Number(required),
      time + offset,
      time + offset + 86400000,
    );
  database
    .prepare(
      "INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count) VALUES(?,?,1,?,?,?)",
    )
    .run(scope.matchId, scope.tournamentId, JSON.stringify(match), savedSignupMs ?? matchStartDeadline(0, config), size);
  const command = { ...scope, ...owner, proofHash: id(), operationId: id() };
  expect((await records.reserve({ ...command, previousGeneration: 0, version: 1, matchVersion: 1 })).status).toBe(
    "ok",
  );
  const info = await records.confirm({ ...command, quotaConfirmed: true });
  if (info.status !== "ok") throw new Error("opening not confirmed");
  const holder: Holder = {
    ...owner,
    kind: "director",
    source: "open",
    proofHash: command.proofHash,
    controlGeneration: 1,
    operationId: command.operationId,
    pingSequence: 0,
    confirmed: true,
    seenUntil: 0,
  };
  const control: Control = { ...scope, controlProof: holder.proofHash, controlGeneration: 1, role: "director" };
  const finish = vi.fn();
  const lease = { available: true, expired: false, check: async () => {} };
  if (openingDelay) await advance(openingDelay);
  const room = new Room(scope, records, lease as unknown as Lease, info, holder, "invite", undefined, finish);
  const connected = (actor: Actor) => {
    actor.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    if (actor.kind === "player") {
      actor.releaseAt = undefined;
      actor.connectedAt = actor.preparedAt = Date.now();
    }
    actor.seenUntil = time + 200_000;
    actor.confirmed = true;
  };
  const seats: Seat[] = [];
  for (const [i, login] of logins.entries()) {
    const known = required || login === owner;
    if (known) expect(await room.register(login)).toBeUndefined();
    const entry = room.lobby.add(
      {
        ...scope,
        action: "apply",
        name: "参加者" + i,
        ...(config.mode !== "cup" && {
          team: config.mode === "relay" ? teams[i % teams.length] : i < size / 2 ? "blue" : "white",
        }),
        ...(config.mode === "relay" && { leg: Math.floor(i / teams.length) + 1 }),
        affiliation: "private",
        accepted: true,
        operationId: id(),
        screenProof: id(),
        returnProof: id(),
        noticeVersion: TOURNAMENT_NOTICE_VERSION,
        receipt: id(),
      },
      known ? login : null,
    );
    if ("status" in entry) throw new Error("seating failed");
    seats.push({
      ...scope,
      role: "player",
      screenProof: entry.screenProof,
      seatNumber: entry.number,
      seatVersion: entry.version,
      returnProof: entry.returnProof,
      inputProof: id(),
    });
  }
  connected(holder);
  room.lobby.players.forEach((player, i) => {
    connected(player);
    player.inputProof = seats[i].inputProof;
  });
  const direct = (command: Command) => room.run({ command, identity: owner });
  const start = { ...control, action: "start" as const, revision: room.lobby.revision, operationId: id() };
  const view = (index = -1) => room.view(index < 0 ? holder : room.lobby.players[index], time + 3600000);
  const state = () => records.inspect(scope) as Promise<Snapshot>;
  const result = () => database.prepare("SELECT outcome,reason,result_json FROM tournament_matches").get()!;
  const make = (index: number, keys = 3, missKeys = 0): Extract<Submission, { action: "scores" }> => {
    const game = view(index).game!;
    return {
      ...seats[index],
      action: "scores",
      inputProof: seats[index].inputProof!,
      roundId: game.roundId,
      operationId: id(),
      wordLogs:
        !keys && !missKeys
          ? []
          : [
              {
                wordId: game.words![game.order![0]].id,
                correctKeys: keys,
                missKeys,
                completedAtMs: LIVE_DURATION,
                completed: false,
              },
            ],
    };
  };
  const submit = (cmd: Submission, login: Identity | null = logins[cmd.seatNumber - 1]) => {
    const round = room.progress.inputRound(cmd.roundId)!;
    const now = Date.now();
    return round.submit(cmd, login, now, round.pin(arrivalOf(cmd), now));
  };
  return {
    db,
    room,
    records,
    lease,
    owner,
    logins,
    finish,
    control,
    direct,
    start,
    view,
    seats,
    submit,
    make,
    state,
    result,
    connected,
  };
}

export function delayAnnouncement(records: TournamentRecords, delay: "before" | "after" | "lost") {
  const intermission = records.intermission, fence = records.fence;
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1000));
  records.intermission = vi.fn(async (request) => {
    if (delay === "before") await wait();
    const result = await intermission(request);
    if (delay === "after") await wait();
    return delay === "lost" ? { status: "unknown" as const } : result;
  });
  records.fence = async (request) => {
    await wait();
    return fence(request);
  };
}
