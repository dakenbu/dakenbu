import { authorize } from "./authorization";
import { close } from "./closing";
import { cancel, confirm, fenceOpening, fenceTakeover, register, reserve, takeover } from "./opening";
import type { TournamentRecords } from "./ports";
import { collecting, disconnected, fail, fence, fixedDeadline, heartbeat, intermission, resume, retry, start } from "./progress";
import { publish } from "./result";
import { readState } from "./room-state";

export function tournamentRecords(db: D1Database): TournamentRecords {
  return {
    reserve: request => reserve(db, request),
    fenceOpening: request => fenceOpening(db, request),
    confirm: request => confirm(db, request),
    cancel: request => cancel(db, request),
    inspect: request => readState(db, request),
    register: request => register(db, request),
    authorize: request => authorize(db, request),
    takeover: request => takeover(db, request),
    fenceTakeover: request => fenceTakeover(db, request),
    disconnected: request => disconnected(db, request),
    heartbeat: request => heartbeat(db, request),
    fence: request => fence(db, request),
    start: request => start(db, request),
    fixedDeadline: request => fixedDeadline(db, request),
    intermission: request => intermission(db, request),
    resume: request => resume(db, request),
    collecting: request => collecting(db, request),
    publish: request => publish(db, request),
    fail: request => fail(db, request),
    retry: request => retry(db, request),
    close: request => close(db, request),
  };
}
