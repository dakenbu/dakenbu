import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AuthUser } from "../../shared/types";
import * as schema from "../db/schema";
import { retireLiveLogin } from "../live/logins";
import { currentLogin, NOW, statement } from "../tournament/sql";
import { sha256Base64Url, signSessionToken, verifySessionToken } from "./crypto";
import { type AppBindings, getSessionSecret } from "./env";
import { queueTournamentNotices } from "./tournament-maintenance";

const SESSION_COOKIE_NAME = "dakenbu_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

interface SessionPayload extends Record<string, unknown> {
  uid: string;
  exp: number;
  generation?: number;
}

export async function createAdminSessionCookie(
  c: Context<{ Bindings: AppBindings }>,
  userId: string,
  generation = 0,
): Promise<boolean> {
  const expires = Date.now() + SESSION_TTL_MS;
  const token = await signSessionToken(
    { uid: userId, exp: expires, sid: crypto.randomUUID(), generation },
    getSessionSecret(c.env),
  );
  const key = await sha256Base64Url(token.split(".")[0]);
  // Never upgrade the generation of an in-flight password verification.
  const source = `FROM users WHERE id=:userId AND login_generation=:generation AND :expires>${NOW}`;
  const issued = await statement(c.env.DB, generation === 0
    ? `SELECT id ${source}`
    : `INSERT INTO room_live_logins(login_key,user_id,expires_at) SELECT :key,id,:expires ${source} RETURNING login_key`,
  { userId, generation, key, expires }).first();
  if (!issued) return false;
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return true;
}

export function clearAdminSessionCookie(c: Context<{ Bindings: AppBindings }>): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
}

// verifySessionToken enforces Worker time. D1 can still admit an in-flight
// read at that boundary, so verify the signed bytes here for revocation only.
// Never return an identity or grant access based on this check.
export async function retireLogoutCookie(c: Context<{ Bindings: AppBindings }>) {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) return [];
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return [];

  const decode = (part: string) => Uint8Array.from(
    atob(part.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0),
  );
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(getSessionSecret(c.env)),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let signatureBytes;
  try {
    signatureBytes = decode(signature);
  } catch {
    return [];
  }
  if (!await crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(body))) return [];
  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(decode(body)));
  } catch {
    return [];
  }
  if (typeof payload?.uid !== "string" || !payload.uid || !Number.isFinite(payload.exp)) return [];
  const db = drizzle(c.env.DB, { schema });
  const user = await db.query.users.findFirst({
    columns: { id: true }, where: eq(schema.users.id, payload.uid),
  });
  if (!user) return [];
  return retireLiveLogin(c.env.DB, { key: await sha256Base64Url(body), expires: payload.exp })
    .finally(() => queueTournamentNotices(c));
}

export async function getAuthenticatedUser(
  c: Context<{ Bindings: AppBindings }>,
) {
  const auth = await getAuthenticatedSession(c);
  return auth && { ...auth.user, login: auth.login };
}

export interface AccountLogin {
  userId: string;
  generation: number;
  key: string;
  expires: number;
}

export async function getSignedLogin(c: Context<{ Bindings: AppBindings }>): Promise<AccountLogin | null> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) return null;

  const payload = await verifySessionToken<SessionPayload>(token, getSessionSecret(c.env));
  if (!payload?.uid || !Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;

  // Keep the same key for cookies issued before the session ID was added.
  const generation = payload.generation ?? 0;
  if (!Number.isSafeInteger(generation) || generation < 0) return null;
  return { userId: payload.uid, generation, key: await sha256Base64Url(token.split(".")[0]), expires: payload.exp };
}

// Signature only. Capture arrival at the room before waiting on D1.
// This identity must never authorize a score, room change or delivery on
// its own. The room checks the user and login in D1 before admitting it.
export async function getSignedSession(c: Context<{ Bindings: AppBindings }>) {
  const signed = await getSignedLogin(c);
  return signed && { userId: signed.userId, session: { key: signed.key, expires: signed.expires } };
}

export async function getAuthenticatedSession(c: Context<{ Bindings: AppBindings }>) {
  const login = await getSignedLogin(c);
  if (!login) return null;
  const user = await statement(c.env.DB, `SELECT id,email,name,
      CASE WHEN plan='pro' THEN 'pro' ELSE 'free' END AS plan
    FROM users WHERE id=:userId AND ${currentLogin}`, login).first<AuthUser>();
  return user && { user, login };
}

export class LoginEnded extends Error {}

export async function loginActive(db: D1Database, login: AccountLogin) {
  return !!await statement(db, `SELECT 1 WHERE ${currentLogin}`, login).first();
}

// Abort the whole D1 batch on denial, including multi-statement writes.
// An allowed guard selects no rows and never registers a live login.
export async function loginBatch(db: D1Database, writes: D1PreparedStatement[], login?: AccountLogin) {
  if (!login) return db.batch(writes);
  const guard = statement(db, `INSERT INTO room_live_logins(login_key,expires_at)
    SELECT NULL,0 WHERE NOT ${currentLogin}`, login);
  try {
    const [, ...results] = await db.batch([guard, ...writes]);
    return results;
  } catch (error) {
    if (error instanceof Error && error.message.includes("NOT NULL constraint failed: room_live_logins.login_key")) {
      throw new LoginEnded();
    }
    throw error;
  }
}

// Keep the existing Drizzle conditions and parameters for individual writes.
export async function loginWrite(db: D1Database, login: AccountLogin,
  query: { toSQL(): { sql: string; params: unknown[] } },
) {
  const { sql, params } = query.toSQL();
  const [saved] = await loginBatch(db, [db.prepare(sql).bind(...params)], login);
  return saved.results;
}
