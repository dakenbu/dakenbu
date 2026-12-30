import { Hono, type Context } from "hono";
import { z } from "zod";
import { generateOpaqueToken, hashPassword, sha256Base64Url } from "../lib/crypto";
import { passwordResetMail, sendPasswordResetMail } from "../lib/email";
import { type AppBindings, getWebhookEncryptionKey } from "../lib/env";
import { checkSharedRateLimit, getClientIp } from "../lib/rate-limit";
import { queueTournamentNotices } from "../lib/tournament-maintenance";
import type { RevokedLogin } from "../live/logins";
import { revokeStatements } from "../tournament/lifecycle";
import { NOW, statement } from "../tournament/sql";
import { notifyRevoked } from "./live";

type Bindings = { Bindings: AppBindings };
type Mail = NonNullable<ReturnType<typeof passwordResetMail>>;
export const passwordResetRoutes = new Hono<Bindings>();
const lifetime = 30 * 60_000;
const requestBody = z.object({ email: z.string().trim().email().toLowerCase() });
const confirmBody = requestBody.extend({
  token: z.string().regex(/^[\w-]{43}$/),
  password: z.string().min(8).max(100),
});
const eligible = `email=:email AND email_verified_at IS NOT NULL
  AND password_hash IS NOT NULL AND password_hash<>'' AND google_sub IS NULL`;
const tokenDigest = (token: string) => sha256Base64Url("password-reset/link/" + token);

function invalid(c: Context<Bindings>) {
  return c.json({ code: "reset_invalid", error: "入力内容とメールのリンクを確認してください。" }, 400);
}

function retry(c: Context<Bindings>) {
  return c.json({ code: "reset_retry", error: "処理を完了できませんでした。少し待ってからお試しください。" }, 503);
}

// Delivery is outside the transaction. Neither a provider error nor a failed
// waitUntil registration can change the HTTP result or disclose the recipient.
function schedule(c: Context<Bindings>, task: Promise<unknown>) {
  const handled = task.catch(() => {});
  try { c.executionCtx.waitUntil(handled); } catch { /* Already committed. */ }
}

async function handle(c: Context<Bindings>, confirm: boolean) {
  const mail = passwordResetMail(c.env);
  if (!mail) return c.json({ code: "reset_disabled", error: "パスワード再設定は利用できません。" }, 503);
  try {
    const ip = await sha256Base64Url(`password-reset/${confirm ? "confirm" : "request"}/${getClientIp(c)}`);
    const rate = await checkSharedRateLimit(c.env.DB, {
      key: ip, limit: confirm ? 20 : 10, windowMs: 10 * 60_000,
    });
    if (!rate.allowed) {
      c.header("Retry-After", String(rate.retryAfterSec));
      return c.json({ code: "reset_limited", error: `${rate.retryAfterSec}秒後にもう一度お試しください。` }, 429);
    }
  } catch {
    return retry(c);
  }
  return confirm ? confirmReset(c, mail) : requestReset(c, mail);
}

passwordResetRoutes.post("/request", c => handle(c, false));
passwordResetRoutes.post("/confirm", c => handle(c, true));

async function resetBatch(db: D1Database, statements: D1PreparedStatement[]) {
  const results = await db.batch(statements);
  if (results.length !== statements.length || results.some(r => !r.success || !Array.isArray(r.results))) {
    throw new Error("unconfirmed");
  }
  return results;
}

async function requestReset(c: Context<Bindings>, mail: Mail) {
  const parsed = requestBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return invalid(c);
  const { email } = parsed.data;
  const token = generateOpaqueToken(32);
  const fields = {
    email, requestId: crypto.randomUUID(), tokenHash: await tokenDigest(token),
    address: await sha256Base64Url("password-reset/address/" + email),
  };
  const db = c.env.DB;
  // Every admitted request does the same write. A row with no user cannot
  // match validLink, even if the address is registered or verified later.
  const writes = [
    statement(db, `INSERT INTO password_reset_requests(request_id,address_hash,created_at)
      SELECT :requestId,:address,${NOW}
      FROM (SELECT count(*) AS n,max(created_at) AS latest FROM password_reset_requests
        WHERE address_hash=:address AND created_at>${NOW}-${lifetime})
      WHERE n<3 AND (latest IS NULL OR latest<=${NOW}-60000)
      RETURNING request_id`, fields),
    statement(db, `INSERT INTO password_reset_links(token_hash,user_id,generation,created_at,expires_at)
      SELECT :tokenHash,users.id,coalesce(login_generation,0),r.created_at,r.created_at+${lifetime}
      FROM password_reset_requests r LEFT JOIN users ON ${eligible}
      WHERE r.request_id=:requestId
      RETURNING expires_at AS expires,(SELECT email FROM users WHERE id=user_id) AS email`, fields),
    // Roll back the receipt as well if a mandatory link write was ignored.
    statement(db, `INSERT INTO password_reset_requests(request_id) SELECT NULL
      WHERE EXISTS (SELECT 1 FROM password_reset_requests WHERE request_id=:requestId)
      AND NOT EXISTS (SELECT 1 FROM password_reset_links WHERE token_hash=:tokenHash)`, fields),
  ];
  let recipient: { email: string | null; expires: number } | undefined;
  try {
    const [receipt, issued] = await resetBatch(db, writes);
    if (receipt.results.length !== issued.results.length) throw new Error("unconfirmed");
    recipient = issued.results[0] as typeof recipient;
  } catch (error) {
    // A SQLite failure rolls back the batch. Lost acknowledgements can follow
    // a commit, so keep those on the unknown-result path.
    if (error instanceof Error && (("code" in error && error.code === "ERR_SQLITE_ERROR")
      || /\bSQLITE_[A-Z_]+\b/.test(error.message))) return retry(c);
    throw error;
  }
  if (recipient?.email) schedule(c, sendPasswordResetMail(mail, recipient.email, recipient.expires, token));
  return c.json({ accepted: true }, 202);
}

async function confirmReset(c: Context<Bindings>, mail: Mail) {
  const parsed = confirmBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return invalid(c);
  const { email, password, token } = parsed.data;
  const tokenHash = await tokenDigest(token);
  const db = c.env.DB;
  const validLink = `token_hash=:tokenHash AND expires_at>${NOW} AND operation_id IS NULL
    AND EXISTS (SELECT 1 FROM users WHERE id=user_id AND login_generation=generation AND ${eligible})`;
  let candidate: { userId: string; generation: number } | null;
  let passwordHash: string;
  try {
    candidate = await statement(db, `SELECT user_id AS userId,generation FROM password_reset_links
      WHERE ${validLink}`, { tokenHash, email }).first<typeof candidate>();
    if (!candidate) return invalid(c);
    passwordHash = await hashPassword(password, getWebhookEncryptionKey(c.env));
  } catch {
    return retry(c);
  }
  const fields = { ...candidate, tokenHash, email, operation: crypto.randomUUID(), passwordHash };
  const sql = (query: string) => statement(db, query, fields);
  // A zero-row claim is normal for a losing request. Every subsequent
  // statement is scoped to this operation, including the logout outbox.
  const claimed = `EXISTS (SELECT 1 FROM password_reset_links
    WHERE token_hash=:tokenHash AND user_id=:userId AND operation_id=:operation)`;
  const keys = `SELECT login_key FROM room_live_logins WHERE user_id=:userId AND ${claimed}`;
  const writes = [
    sql(`UPDATE password_reset_links SET operation_id=:operation
      WHERE user_id=:userId AND generation=:generation AND ${validLink} RETURNING ${NOW} AS at`),
    sql(`UPDATE users SET password_hash=:passwordHash,login_generation=login_generation+1
      WHERE id=:userId AND login_generation=:generation AND ${claimed}`),
    // An ignored mandatory write must abort the batch, not consume the link.
    sql(`INSERT INTO password_reset_links(token_hash) SELECT NULL WHERE ${claimed}
      AND NOT EXISTS (SELECT 1 FROM users WHERE id=:userId
        AND login_generation=:generation+1 AND password_hash=:passwordHash)`),
    sql(`SELECT l.login_key AS key,l.expires_at AS expires,c.room_id AS roomId
      FROM room_live_logins l JOIN room_live_connections c USING(login_key)
      WHERE l.user_id=:userId AND ${claimed}`),
    ...revokeStatements(db, keys, fields),
    sql(`DELETE FROM room_live_connections WHERE login_key IN (${keys})`),
    sql(`UPDATE room_live_logins SET user_id=NULL WHERE user_id=:userId AND ${claimed}`),
    sql(`DELETE FROM teams_link_codes WHERE user_id=:userId AND consumed_at IS NULL AND ${claimed}`),
    sql(`DELETE FROM password_reset_links WHERE user_id=:userId AND ${claimed}`),
  ];
  let results: D1Result[];
  try {
    results = await resetBatch(db, writes);
  } catch (error) {
    // A constraint aborts the transaction. A lost acknowledgement does
    // not tell us whether it committed, so never suggest retrying that POST.
    if (error instanceof Error && /SQLITE_CONSTRAINT|NOT NULL constraint failed: password_reset_links\.token_hash/.test(error.message)) {
      return retry(c);
    }
    throw error;
  }
  const [claim, , , rooms] = results;
  const changed = claim.results[0] as { at: number } | undefined;
  if (!changed) return invalid(c);
  schedule(c, notifyRevoked(c, rooms.results as RevokedLogin[]));
  try { queueTournamentNotices(c); } catch { /* The outbox is durable. */ }
  schedule(c, sendPasswordResetMail(mail, email, changed.at));
  return c.json({ ok: true });
}

export async function prunePasswordResets(db: D1Database) {
  await db.batch([
    db.prepare(`DELETE FROM password_reset_links WHERE expires_at<=${NOW}`),
    db.prepare(`DELETE FROM password_reset_requests WHERE created_at<=${NOW}-${lifetime}`),
  ]);
}
