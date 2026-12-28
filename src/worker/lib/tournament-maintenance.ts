import type { Context } from "hono";
import { acknowledgeTournamentNotice, pendingTournamentNotices } from "../tournament/lifecycle";
import { sweepTournaments } from "../tournament/maintenance";
import type { Scope, TournamentNotice } from "../tournament/ports";
import { transferRecovery } from "../tournament/recovery";
import type { AppBindings } from "./env";

export const TOURNAMENT_CRON = "* * * * *";
const warningWindow = 60 * 60_000;

function send(bindings: Cloudflare.Exports, route: "status" | "notice", data: Scope | TournamentNotice) {
  return bindings.TournamentLive.getByName(data.tournamentId).fetch("https://tournament.internal/" + route, {
    method: "POST", body: JSON.stringify(data), signal: AbortSignal.timeout(3000),
  });
}

export async function probeTournament(bindings: Cloudflare.Exports, scope: Scope) {
  try {
    const res = await send(bindings, "status", scope);
    if (res.ok) {
      const { state } = await res.json<{ state: unknown }>();
      if (state === "active" || state === "missing" || state === "quota") return state;
    }
  } catch { /* An unavailable object is not evidence that its room is gone. */ }
  return "unknown" as const;
}

// D1 denies new use before we notify anyone. Leave unconfirmed notices in
// the same outbox on timeout, failure or a lost acknowledgement. Limit
// simultaneous requests and don't let one unreachable room hold up others.
export async function flushTournamentNotices(db: D1Database, bindings: Cloudflare.Exports) {
  const queued = await pendingTournamentNotices(db);
  let pending = 0;
  let urgent = 0;
  let index = 0;
  const drain = async () => {
    while (index < queued.length) {
      const notice = queued[index++];
      try {
        const response = await send(bindings, "notice", notice);
        if (response.status === 204) {
          await acknowledgeTournamentNotice(db, notice);
          continue;
        }
      } catch { /* Try again at the next sweep. */ }
      pending++;
      if (notice.kind === "erase" && notice.eraseBy - Date.now() <= warningWindow) urgent++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queued.length) }, drain));
  if (urgent) console.error("tournament_erasure_due", urgent);
  if (pending) console.warn("tournament_notice_pending", pending);
  return { pending, urgent };
}

export function queueTournamentNotices(c: Context<{ Bindings: AppBindings }>) {
  // A request without an execution context (isolated HTTP tests) still
  // commits the durable notices. The scheduled job will pick them up.
  let ctx: Context["executionCtx"];
  try { ctx = c.executionCtx; } catch { return; }
  if (!ctx.exports?.TournamentLive) return;
  ctx.waitUntil(flushTournamentNotices(c.env.DB, ctx.exports)
    .catch(() => console.error("tournament_notice_failed")));
}

export async function maintainTournaments(db: D1Database, bindings: Cloudflare.Exports) {
  try {
    const { unknown } = await sweepTournaments(db, scope => probeTournament(bindings, scope));
    if (unknown) console.warn("tournament_probe_unconfirmed", unknown);
  } catch {
    console.error("tournament_sweep_failed");
  }
  await Promise.all([
    flushTournamentNotices(db, bindings).catch(() => console.error("tournament_notice_failed")),
    transferRecovery(db, bindings.TournamentLedger.getByName("recovery-v1"))
      .catch(() => console.error("tournament_recovery_failed")),
  ]);
}
