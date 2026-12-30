import { logoutStatements, withdrawalApproved, withdrawalStatements } from "../tournament/lifecycle";
import { currentLogin, NOW, statement } from "../tournament/sql";
import type { AccountLogin } from "../lib/auth";
import type { Viewer } from "./round";

type Login = NonNullable<Viewer["session"]>;
export type RevokedLogin = Login & { roomId: string };

// The same D1 batch both registers a login and records where to close it.
// INSERT OR IGNORE must never reactivate a login invalidated in a racing logout.
export async function checkLiveLogin(db: D1Database, roomId: string, login: AccountLogin) {
  const sql = (query: string) => statement(db, query, { ...login, roomId });
  const [, , result] = await db.batch<{ allowed: number }>([
    sql(`INSERT OR IGNORE INTO room_live_logins(login_key, user_id, expires_at)
      SELECT :key,:userId,:expires WHERE :generation=0 AND ${currentLogin}`),
    sql(`INSERT OR IGNORE INTO room_live_connections(login_key, room_id)
      SELECT :key,id FROM rooms WHERE id=:roomId AND ${currentLogin}`),
    // A deleted room and a revoked login both leave no association.
    // Distinguish them in this transaction, before another change can race us.
    sql(`SELECT ${currentLogin} AND EXISTS (SELECT 1 FROM room_live_connections
      WHERE login_key=:key AND room_id=:roomId) AS allowed FROM rooms WHERE id=:roomId`),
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
    const read = db.prepare(`SELECT 1 FROM room_live_logins
      WHERE login_key=?1 AND user_id IS NOT NULL AND expires_at>?2 AND expires_at>${NOW}`)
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
  const results = await db.batch<{ roomId: string }>([
    ...logoutStatements(db, login.key),
    db.prepare(`INSERT INTO room_live_logins(login_key, user_id, expires_at) VALUES(?1, NULL, ?2)
      ON CONFLICT(login_key) DO UPDATE SET user_id=NULL`).bind(login.key, login.expires),
    db.prepare("DELETE FROM room_live_connections WHERE login_key=?1 RETURNING room_id AS roomId").bind(login.key),
  ]);
  return results.at(-1)!.results.map(({ roomId }) => ({ roomId, ...login }));
}

// Evaluate the entire guard at one D1 instant after the ordinary rooms
// have paused. Testing the clock in each DELETE could commit half a
// withdrawal if the cookie expired between two statements. The guard is
// removed by the users FK on success, or by rollback on any failure.
export async function deleteAccountAndRooms(db: D1Database, userId: string, pausedRooms: string[], caller: Login & { generation?: number }) {
  const operation = crypto.randomUUID();
  const fields = { userId, pausedRooms, operation, generation: caller.generation ?? 0, key: caller.key, expires: caller.expires };
  const sql = (query: string) => statement(db, query, fields);
  const results = await db.batch<RevokedLogin>([
    sql(`INSERT INTO account_withdrawal_guard(user_id,operation_id)
      SELECT id,:operation FROM users WHERE id=:userId AND ${currentLogin}
        AND NOT EXISTS (SELECT 1 FROM rooms WHERE owner_id=:userId
          AND id NOT IN (SELECT value FROM json_each(:pausedRooms)))`),
    sql(`SELECT l.login_key AS key, l.expires_at AS expires, c.room_id AS roomId
      FROM room_live_logins l JOIN room_live_connections c USING(login_key)
      JOIN rooms r ON r.id=c.room_id WHERE l.user_id=:userId AND r.owner_id<>:userId AND ${withdrawalApproved}`),
    sql(`DELETE FROM room_live_connections WHERE login_key IN
      (SELECT login_key FROM room_live_logins WHERE user_id=:userId) AND ${withdrawalApproved}`),
    ...withdrawalStatements(db, fields),
    sql(`DELETE FROM rooms WHERE owner_id=:userId AND ${withdrawalApproved}`),
    // The FK also revokes the account's live logins by setting user_id to NULL.
    sql(`DELETE FROM users WHERE id=:userId AND ${withdrawalApproved} RETURNING id`),
  ]);
  return results.at(-1)!.results.length ? results[1].results : null;
}

export async function pruneLiveLogins(db: D1Database) {
  // Keep revocations while either the Worker or D1 could still accept the login.
  await db.prepare(`DELETE FROM room_live_logins WHERE expires_at<=?1 AND expires_at<=${NOW}`).bind(Date.now()).run();
}
