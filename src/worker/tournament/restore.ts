// Offline only. Never mount this module on the Worker or any HTTP route.
// Read an immutable backup in isolation. The destination must have a fresh
// tournament schema and independently verified current users. A null result
// means no data may be published, including on an ambiguous D1 response.
import { recoverySnapshot, verifyRecovery, type RecoverySnapshot } from "./recovery";
import { NOW } from "./sql";

const tournamentColumns = [
  "id", "owner_id", "recovery_key", "name", "organizer_name", "scheduled_at", "login_required",
  "version", "list_version", "generation", "created_at", "opened_at", "ended_at", "expires_at",
];
const matchColumns = [
  "id", "tournament_id", "position", "settings_json", "signup_ms", "player_count", "version", "generation",
  "opened_at", "start_deadline", "published_at", "closed_at", "outcome", "reason", "result_json",
];

function copyRows(
  db: D1Database, table: "tournaments" | "tournament_matches", columns: string[],
  rows: Record<string, unknown>[], expectedPreviousChanges: number,
) {
  const fields = columns.map(column => `json_extract(value,'$.${column}')`);
  return db.prepare(`INSERT INTO ${table}(${columns.join(",")})
    SELECT ${fields.join(",")} FROM json_each(?1) WHERE changes()=?2`)
    .bind(JSON.stringify(rows), expectedPreviousChanges);
}

export async function restoreClosedTournaments(
  backup: D1Database, destination: D1Database, snapshot: RecoverySnapshot,
  ledger: Parameters<typeof verifyRecovery>[1], stoppedAtSeq: number | null,
) {
  try {
    const source = await recoverySnapshot(backup, snapshot.backupId);
    if (source.seq !== snapshot.seq) return null;
    const [time, users] = await destination.batch<Record<string, unknown>>([
      destination.prepare(`SELECT ${NOW} AS now`),
      destination.prepare("SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?1))")
        .bind(JSON.stringify([...new Set(snapshot.tournaments.map(t => t.ownerId))])),
    ]);
    const owners = new Set(users.results.map(user => String(user.id)));
    const decision = await verifyRecovery(snapshot, ledger, stoppedAtSeq, owners, Number(time.results[0].now));
    if (!decision) return null;
    const original = new Map(snapshot.tournaments.map(t => [t.id, t]));
    const restored = new Map(source.tournaments.map(t => [t.id, t]));
    for (const id of decision.ids) {
      const before = original.get(id);
      const after = restored.get(id);
      if (!before || !after || !after.settled || before.ownerId !== after.ownerId ||
          before.recoveryKey !== after.recoveryKey || before.openedAt !== after.openedAt ||
          before.endedAt !== after.endedAt || before.expiresAt !== after.expiresAt) return null;
    }
    const ids = JSON.stringify(decision.ids);
    const [tournaments, matches] = await backup.batch<Record<string, unknown>>([
      backup.prepare(`SELECT ${tournamentColumns.join(",")} FROM tournaments
        WHERE id IN (SELECT value FROM json_each(?1))`).bind(ids),
      backup.prepare(`SELECT ${matchColumns.join(",")} FROM tournament_matches
        WHERE tournament_id IN (SELECT value FROM json_each(?1))`).bind(ids),
    ]);
    if (tournaments.results.length !== decision.ids.length) return null;

    // The cursor and both sets of rows are committed atomically. A target
    // in use cannot advance the cursor or receive any rows. Authentication
    // records, room controls, old operation IDs and outboxes stay behind.
    const [cursor] = await destination.batch<Record<string, unknown>>([
      destination.prepare(`UPDATE tournament_recovery_cursor SET seq=?1
        WHERE id=1 AND seq=0 AND NOT EXISTS (SELECT 1 FROM tournaments)
          AND NOT EXISTS (SELECT 1 FROM tournament_open_operations)
          AND NOT EXISTS (SELECT 1 FROM tournament_erasures)
          AND NOT EXISTS (SELECT 1 FROM tournament_recovery_outbox)
          AND NOT EXISTS (SELECT 1 FROM json_each(?2) WHERE json_extract(value,'$.expires_at')<=${NOW})
        RETURNING seq`).bind(decision.sequenceFloor, JSON.stringify(tournaments.results)),
      copyRows(destination, "tournaments", tournamentColumns, tournaments.results, 1),
      copyRows(destination, "tournament_matches", matchColumns, matches.results, tournaments.results.length),
    ]);
    return cursor.results.length === 1 ? decision : null;
  } catch {
    return null;
  }
}
