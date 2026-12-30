import { FREE_MAX_ROOMS, ROOM_CREATE_RECOVERY_MS } from "../../shared/room-limits";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import { generateRandomSlug, sha256Base64Url } from "../lib/crypto";
import { type AccountLogin, loginBatch } from "../lib/auth";

export async function pruneRoomCreationRequests(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM room_creation_requests WHERE created_at < ?1").bind(now - ROOM_CREATE_RECOVERY_MS).run();
}

// Check quota and reserve a fresh room in the same statement. Keep only a
// digest of the request ID, never a second representation of the passcode.
export async function createRoomOnce(db: D1Database, owner: string, free: boolean,
  name: string, passcodeHash: string | null, request?: string, login?: AccountLogin,
) {
  const key = request ? await sha256Base64Url(request) : null;
  const cap = free ? FREE_MAX_ROOMS : null;
  const id = crypto.randomUUID();
  const now = Date.now();
  const full = "(?3 IS NOT NULL AND (SELECT COUNT(*) FROM rooms WHERE owner_id = ?1) >= ?3)";
  const receipt = "(SELECT room_id FROM room_creation_requests WHERE owner_id = ?1 AND request_hash = ?2)";
  for (let attempt = 0; attempt < 3; attempt++) {
    const [created, , state] = await loginBatch(db, [
      db.prepare(`INSERT INTO rooms (owner_id, id, slug, name, passcode_hash, notify_config_json, created_at)
        SELECT ?1, ?4, ?5, ?6, ?7, ?8, ?9
        WHERE NOT ${full} AND NOT EXISTS ${receipt}
        ON CONFLICT(slug) DO NOTHING RETURNING id`)
        .bind(owner, key, cap, id, generateRandomSlug(10), name, passcodeHash, JSON.stringify(DEFAULT_NOTIFY_CONFIG), now),
      db.prepare(`INSERT INTO room_creation_requests (owner_id, request_hash, room_id, created_at)
        SELECT owner_id, ?1, id, created_at FROM rooms WHERE id = ?2 AND ?1 IS NOT NULL`)
        .bind(key, id),
      db.prepare(`SELECT EXISTS ${receipt} AS known, ${receipt} AS room_id, ${full} AS full`)
        .bind(owner, key, cap),
    ], login);
    if (created.results.length) return { id, created: true };
    const row = state.results[0] as { known: number; room_id: string | null; full: number };
    if (row.known) return { id: row.room_id, created: false };
    if (row.full) return null;
    // Only a slug collision remains. Keep the same operation and room IDs.
  }
  throw new Error("room slug unavailable");
}
