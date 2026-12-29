import { active, deadline, scope, tables } from "./conditions";
import type { Authorization, HeldControl, TournamentRecords } from "./ports";
import { heldControl } from "./room-state";
import { approved, NOW, statement } from "./sql";

// One primary read per outgoing frame, including the current room clock.
// A guest here is a guest seat, never a substitute for an authenticated seat.
// Seat proofs and socket freshness are checked separately by the room.
export async function authorize(db: D1Database, request: Authorization): ReturnType<TournamentRecords["authorize"]> {
  try {
    const row = await statement(db, `SELECT ${NOW} AS now, ${deadline}-${NOW} AS remainingMs, ${heldControl},
      (SELECT json_group_array(json_extract(j.value,'$.id')) FROM json_each(:targets) j
        LEFT JOIN room_live_logins l ON l.login_key=json_extract(j.value,'$.session.key')
          AND l.user_id=json_extract(j.value,'$.userId') AND l.expires_at=json_extract(j.value,'$.session.expires')
          AND l.expires_at>${NOW}
        LEFT JOIN tournament_connections c ON c.tournament_id=r.tournament_id AND c.generation=r.generation
          AND c.login_key=l.login_key AND c.expires_at>${NOW}
        WHERE CASE json_extract(j.value,'$.role')
          WHEN 'guest' THEN t.login_required=0
          WHEN 'player' THEN c.login_key IS NOT NULL AND (t.login_required=1 OR l.user_id=t.owner_id)
          WHEN 'director' THEN c.login_key IS NOT NULL AND l.user_id=t.owner_id AND ${approved("t.owner_id")}
            AND r.login_key=c.login_key AND r.login_expires=l.expires_at
            AND r.proof_hash=json_extract(j.value,'$.proofHash')
            AND r.control_generation=json_extract(j.value,'$.controlGeneration')
          ELSE 0 END) AS allowed
      ${tables} WHERE ${scope} AND ${active}`, request).first<HeldControl & { now: number; remainingMs: number; allowed: string }>();
    if (!row) return { status: "denied" };
    return { status: "ok", sequence: request.sequence, now: row.now, remainingMs: row.remainingMs,
      controlGeneration: row.controlGeneration, controlVacant: row.controlVacant,
      heldControlGeneration: row.heldControlGeneration, allowed: JSON.parse(row.allowed) as string[] };
  } catch {
    return { status: "unknown" };
  }
}
