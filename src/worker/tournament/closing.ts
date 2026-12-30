import { active, deadline, director, scope, startDeadline } from "./conditions";
import { forgetClosedOperations, unusedOperation } from "./operations";
import type { Close } from "./ports";
import { readState } from "./room-state";
import { organizer, NOW } from "./sql";

// An elapsed signup deadline wins only if it was the first effective cutoff.
// If the director disappeared earlier, delayed maintenance still records that
// cancellation. A published verdict is immutable under every closing cause.
const expired = `r.started_at IS NULL AND ${deadline}=${startDeadline}+1 AND ${NOW}>${startDeadline}`;
const reason = `CASE
  WHEN ${expired} THEN 'signup'
  WHEN ${NOW}>=${deadline} AND ${deadline}=r.absent_at THEN 'absence'
  WHEN ${NOW}>=${deadline} THEN 'timeout'
  ELSE :reason END`;

export function close(db: D1Database, request: Close) {
  const manual = "session" in request;
  const fields = manual ? { choice: null, phase: null, ...request, ...request.session } : { ...request, operationId: null };
  const guard = manual
    ? `${active} AND ${director} AND r.progress_seq+1=:sequence AND ${unusedOperation} AND
        ((:reason='manual' AND r.phase=:phase AND r.phase IN ('lobby','playing','break','published'))
          OR (:reason='abort' AND r.phase='failed' AND r.choice=:choice))`
    : "(:reason IN ('lost','quota') OR " + NOW + ">=" + deadline + ")";
  const update = `UPDATE tournament_matches AS m SET
      outcome=coalesce(m.outcome,CASE WHEN ${expired} THEN 'expired' ELSE 'cancelled' END),
      reason=CASE WHEN m.outcome IS NULL THEN ${reason} ELSE m.reason END,
      start_deadline=${startDeadline},
      closed_at=min(${NOW},${deadline}),close_operation=:operationId
      FROM tournaments t JOIN tournament_rooms r ON r.tournament_id=t.id AND r.generation=t.generation
      WHERE ${scope} AND m.id=r.match_id AND m.tournament_id=t.id AND m.generation=r.generation
        AND r.phase<>'opening' AND m.closed_at IS NULL AND t.expires_at>${NOW} AND ${guard}`;
  return readState(db, fields, [
    manual ? { commit: update, replay: organizer } : update,
    `DELETE FROM tournament_rooms AS r WHERE ${scope} AND EXISTS (
      SELECT 1 FROM tournament_matches m WHERE m.id=r.match_id AND m.generation=r.generation AND m.closed_at IS NOT NULL)`,
    forgetClosedOperations,
  ], manual
    ? `m.closed_at IS NOT NULL AND m.close_operation=:operationId AND t.owner_id=:userId
        AND ((:reason='manual' AND :phase='published' AND m.published_at IS NOT NULL)
          OR (:reason='manual' AND :phase IN ('lobby','playing','break') AND m.reason='manual')
          OR (:reason='abort' AND m.reason='abort'))`
    : "m.closed_at IS NOT NULL");
}
