import { active, deadline, scope, tables } from "./conditions";
import type { Authorization, HeldControl, TournamentRecords } from "./ports";
import { heldControl } from "./room-state";
import { approved, NOW, statement } from "./sql";

// One primary read per outgoing frame, including the current room clock.
// A guest here is a guest seat, never a substitute for an authenticated seat.
// Seat proofs and socket freshness are checked separately by the room.
export async function authorize(db: D1Database, request: Authorization): ReturnType<TournamentRecords["authorize"]> {
  try {
    // Arrival checks can only adjudicate a pinned player input. Delivery,
    // presence and all director checks always use current D1 time.
    const arrival = request.arrivalAt !== undefined && request.targets.length === 1 &&
      request.targets[0].role === "player";
    const selection = arrival ? "min(l.expires_at,c.expires_at)" : "json_group_array(json_extract(j.value,'$.id'))";
    // Logout removes connections. Its notification may already have been
    // consumed, but the original key and expiry remain until pruning.
    const retired = arrival ? `EXISTS (
      SELECT 1 FROM room_live_logins l
      WHERE l.login_key=json_extract(:targets,'$[0].session.key')
        AND l.expires_at=json_extract(:targets,'$[0].session.expires') AND l.user_id IS NULL
        AND EXISTS (SELECT 1 FROM users WHERE id=json_extract(:targets,'$[0].userId'))
        AND NOT EXISTS (SELECT 1 FROM tournament_connections c WHERE c.tournament_id=r.tournament_id
          AND c.generation=r.generation AND c.login_key=l.login_key)
    )` : "0";
    const row = await statement(db, `SELECT ${NOW} AS now, ${deadline}-${NOW} AS remainingMs, ${heldControl},
      ${retired} AS retired, (SELECT ${selection} FROM json_each(:targets) j
        LEFT JOIN room_live_logins l ON l.login_key=json_extract(j.value,'$.session.key')
          AND l.user_id=json_extract(j.value,'$.userId') AND l.expires_at=json_extract(j.value,'$.session.expires')
          ${arrival ? "" : `AND l.expires_at>${NOW}`}
        LEFT JOIN tournament_connections c ON c.tournament_id=r.tournament_id AND c.generation=r.generation
          AND c.login_key=l.login_key ${arrival ? "" : `AND c.expires_at>${NOW}`}
        WHERE CASE json_extract(j.value,'$.role')
          WHEN 'guest' THEN t.login_required=0
          WHEN 'player' THEN c.login_key IS NOT NULL AND (t.login_required=1 OR l.user_id=t.owner_id)
          WHEN 'director' THEN c.login_key IS NOT NULL AND l.user_id=t.owner_id AND ${approved("t.owner_id")}
            AND r.login_key=c.login_key AND r.login_expires=l.expires_at
            AND r.proof_hash=json_extract(j.value,'$.proofHash')
            AND r.control_generation=json_extract(j.value,'$.controlGeneration')
          ELSE 0 END) AS evidence
      ${tables} WHERE ${scope} AND ${active}`, request).first<HeldControl & { now: number; remainingMs: number; retired: number; evidence: string | number | null }>();
    if (!row) return { status: "denied" };
    // Only an otherwise eligible player has an expiry. Preserve that evidence
    // after expiry without granting any current delivery rights.
    const expiry = typeof row.evidence === "number" ? row.evidence : null;
    const allowed = arrival
      ? expiry !== null && row.now < expiry ? [request.targets[0].id] : []
      : JSON.parse(row.evidence as string) as string[];
    return { status: "ok", sequence: request.sequence, now: row.now, remainingMs: row.remainingMs,
      controlGeneration: row.controlGeneration, controlVacant: row.controlVacant,
      heldControlGeneration: row.heldControlGeneration, allowed,
      ...(row.retired === 1 && { retired: true as const }),
      ...(arrival && expiry !== null && row.now >= expiry && { expiredAt: expiry }) };
  } catch {
    return { status: "unknown" };
  }
}
