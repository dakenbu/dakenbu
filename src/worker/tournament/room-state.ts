import { deadline, startDeadline } from "./conditions";
import type { RegistrationReply, Snapshot, Scope } from "./ports";
import { approved, NOW, statement } from "./sql";

export const heldControl = `coalesce(r.control_generation,0) AS controlGeneration,
  (r.login_key IS NULL OR r.login_expires IS NULL OR r.login_expires<=${NOW}) AS controlVacant,
  CASE WHEN r.login_key IS NOT NULL AND r.login_expires>${NOW} AND ${approved("t.owner_id")}
  THEN r.control_generation END AS heldControlGeneration`;

type RawSnapshot = Omit<Snapshot, "tournament" | "match"> & {
  loginAllowed?: number; loginInvalid?: number; loginInvalidAt?: number | null;
  replayAllowed?: number; committed?: number;
  name: string; organizerName: string; scheduledAt: number | null; loginRequired: number; settings: string;
};

// The guarded mutation authorizes this batch at its own SQLite instant.
// On a later replay it returns no rows and current authority is mandatory.
// A private acknowledgement never authorizes delivery to a browser.
type Decision = { commit: string; replay: string; heartbeat?: true };

// Keep the state read and any transition in one primary batch. An empty
// result proves a rejected condition only after a successful batch. A lost
// response is never a reason to release a reservation or infer a failed save.
export async function readState(
  db: D1Database,
  request: Omit<Scope, "matchId"> & { matchId?: string },
  writes: (string | Decision)[] = [],
  evidence = "1",
  login?: { allowed: string; invalid: string },
): Promise<RegistrationReply> {
  const fields = { matchId: null, ...request };
  const decision = writes.find(write => typeof write !== "string");
  const query = `SELECT t.id AS tournamentId,m.id AS matchId,coalesce(r.generation,m.generation) AS generation,
    ${login ? `(${login.allowed}) AS loginAllowed,` : ""}
    ${decision ? `(${decision.replay}) AS replayAllowed,` : ""}
    t.owner_id AS ownerId,t.name,t.organizer_name AS organizerName,t.scheduled_at AS scheduledAt,
    t.login_required AS loginRequired,t.expires_at AS expiresAt,m.settings_json AS settings,
    ${NOW} AS now, max(0,CASE WHEN r.phase='opening' THEN r.reserved_until
      WHEN r.match_id IS NULL THEN 0 ELSE ${deadline} END - ${NOW}) AS remainingMs,
    coalesce(r.phase,'closed') AS phase,coalesce(r.reserved_until,0) AS reservedUntil,
    m.opened_at AS openedAt,${startDeadline} AS startDeadline,r.started_at AS startedAt,
    r.absent_at AS absentAt,r.room_deadline AS roomDeadline,
    ${heldControl},coalesce(r.presence_seq,0) AS presenceSeq,coalesce(r.progress_seq,0) AS progressSeq,
    coalesce(r.progress_operation,m.close_operation) AS progressOperation,coalesce(r.attempt,0) AS attempt,
    coalesce(r.round_number,1) AS roundNumber,r.break_at AS breakAt,
    r.check_at AS checkAt,coalesce(r.choice,0) AS choice,m.published_at AS publishedAt,m.outcome
    FROM tournaments t JOIN tournament_matches m ON m.tournament_id=t.id
    LEFT JOIN tournament_rooms r ON r.match_id=m.id AND r.tournament_id=t.id
    WHERE t.id=:tournamentId AND (:matchId IS NULL OR m.id=:matchId)
      AND coalesce(r.generation,m.generation)=:generation AND t.expires_at>${NOW}
      AND (r.match_id IS NOT NULL OR m.closed_at IS NOT NULL) AND (${evidence})`;
  // Keep the login check at the same SQLite instant even when no active
  // room matches. The null side of the join can never grant registration.
  // Only this room can supply a clock sample. After closure the match
  // retains its generation even though the active room row is gone.
  const read = login ? `SELECT scoped.*, auth.loginInvalid,
    CASE WHEN auth.loginInvalid AND EXISTS (
      SELECT 1 FROM tournament_matches m
      LEFT JOIN tournament_rooms r ON r.match_id=m.id AND r.tournament_id=m.tournament_id
      WHERE m.tournament_id=:tournamentId AND m.id=:matchId
        AND coalesce(r.generation,m.generation)=:generation
    ) THEN ${NOW} END AS loginInvalidAt
    FROM (SELECT (${login.invalid}) AS loginInvalid) AS auth LEFT JOIN (${query}) AS scoped ON 1` : query;
  try {
    const result = await db.batch<RawSnapshot>([...writes, read].map(write =>
      statement(db, typeof write === "string" ? write : write.commit + " RETURNING 1 AS committed", fields)));
    const row = result.at(-1)!.results[0];
    if (!row) return { status: "denied" };
    const { loginAllowed, loginInvalid, loginInvalidAt, replayAllowed,
      name, organizerName, scheduledAt, loginRequired, settings, ...rest } = row;
    if (loginInvalid) {
      if (loginInvalidAt == null) return { status: "denied" };
      return row.matchId == null ? { status: "denied", loginInvalidAt, roomUnavailable: true }
        : { status: "denied", loginInvalidAt };
    }
    if (login && row.matchId == null) return { status: "denied", roomUnavailable: true };
    if (login && !loginAllowed) return { status: "denied" };
    const committed = decision && result[writes.indexOf(decision)].results[0]?.committed === 1;
    if (decision && !replayAllowed && !committed) return { status: "denied" };
    return { status: "ok", ...rest,
      ...(decision?.heartbeat && committed ? { heartbeatUpdated: true as const } : {}),
      tournament: { name, organizerName, scheduledAt, loginRequired: !!loginRequired },
      match: JSON.parse(settings),
    };
  } catch {
    return { status: "unknown" };
  }
}
