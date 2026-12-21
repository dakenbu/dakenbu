import type { Viewer } from "./round";

type Login = NonNullable<Viewer["session"]>;
export type RevokedLogin = Login & { roomId: string };

export async function isLiveLoginRevoked(db: D1Database, login: Login) {
  return !!await db.prepare("SELECT 1 FROM room_live_logins WHERE login_key=?1 AND user_id IS NULL")
    .bind(login.key).first();
}

// The same D1 batch both registers a login and records where to close it.
// INSERT OR IGNORE must never reactivate a login invalidated in a racing logout.
export async function checkLiveLogin(db: D1Database, userId: string, roomId: string, login: Login, ticket: boolean) {
  if (!ticket) return await isLiveLoginRevoked(db, login) ? "signed-out" : "ok";
  const [, , result] = await db.batch<{ allowed: number }>([
    db.prepare(`INSERT OR IGNORE INTO room_live_logins(login_key, user_id, expires_at)
      SELECT ?1, id, ?3 FROM users WHERE id=?2`).bind(login.key, userId, login.expires),
    db.prepare(`INSERT OR IGNORE INTO room_live_connections(login_key, room_id)
      SELECT l.login_key, r.id FROM room_live_logins l JOIN rooms r ON r.id=?2
      WHERE l.login_key=?1 AND l.user_id=?3`).bind(login.key, roomId, userId),
    // A deleted room and a revoked login both leave no association.
    // Distinguish them in this transaction, before another change can race us.
    db.prepare(`SELECT EXISTS (SELECT 1 FROM room_live_logins l JOIN room_live_connections c USING(login_key)
      WHERE login_key=?1 AND room_id=?2 AND user_id=?3) AS allowed FROM rooms WHERE id=?2`).bind(login.key, roomId, userId),
  ]);
  const room = result.results[0];
  if (!room) return "missing";
  return room.allowed ? "ok" : "signed-out";
}

export const LOGIN_CHECK_TIMEOUT = 3000;

// A late result must not supersede a newer check on the same socket.
// D1 cannot cancel the read, so only use the first outcome.
export async function isLiveLoginActive(db: D1Database, key: string): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = db.prepare("SELECT 1 FROM room_live_logins WHERE login_key=?1 AND user_id IS NOT NULL AND expires_at>?2")
      .bind(key, Date.now()).first().then(Boolean);
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LOGIN_CHECK_TIMEOUT); });
    return await Promise.race([read, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Only rooms actually opened with this cookie need a message. Retain the
// invalidated key until expiry but discard its account and room associations.
export async function retireLiveLogin(db: D1Database, login: Login) {
  const [, affected] = await db.batch<{ roomId: string }>([
    db.prepare(`INSERT INTO room_live_logins(login_key, user_id, expires_at) VALUES(?1, NULL, ?2)
      ON CONFLICT(login_key) DO UPDATE SET user_id=NULL`).bind(login.key, login.expires),
    db.prepare("DELETE FROM room_live_connections WHERE login_key=?1 RETURNING room_id AS roomId").bind(login.key),
  ]);
  return affected.results.map(({ roomId }) => ({ roomId, ...login }));
}

// The read and both deletes must commit together. A rolled-back deletion
// invalidates neither a room nor a login in somebody else's room.
export async function deleteAccountAndRooms(db: D1Database, userId: string, pausedRooms: string[]) {
  // A new room may have been created while the Worker waited for the pauses.
  // Check inside the same transaction as every mutation, so the whole batch
  // becomes a no-op if any owned room was not paused by this operation.
  const rooms = JSON.stringify(pausedRooms);
  const guard = `AND NOT EXISTS (SELECT 1 FROM rooms WHERE owner_id=?1
    AND id NOT IN (SELECT value FROM json_each(?2)))`;
  const [affected, , , , removed] = await db.batch<RevokedLogin>([
    db.prepare(`SELECT l.login_key AS key, l.expires_at AS expires, c.room_id AS roomId
      FROM room_live_logins l JOIN room_live_connections c USING(login_key)
      JOIN rooms r ON r.id=c.room_id WHERE l.user_id=?1 AND r.owner_id<>?1`).bind(userId),
    db.prepare(`DELETE FROM room_live_connections WHERE login_key IN
      (SELECT login_key FROM room_live_logins WHERE user_id=?1) ${guard}`).bind(userId, rooms),
    db.prepare(`UPDATE room_live_logins SET user_id=NULL WHERE user_id=?1 ${guard}`).bind(userId, rooms),
    db.prepare(`DELETE FROM rooms WHERE owner_id=?1 ${guard}`).bind(userId, rooms),
    db.prepare(`DELETE FROM users WHERE id=?1 ${guard} RETURNING id`).bind(userId, rooms),
  ]);
  return removed.results.length ? affected.results : null;
}

export async function pruneLiveLogins(db: D1Database) {
  await db.prepare("DELETE FROM room_live_logins WHERE expires_at<=?1").bind(Date.now()).run();
}
