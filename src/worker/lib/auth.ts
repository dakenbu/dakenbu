import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AuthUser, UserPlan } from "../../shared/types";
import * as schema from "../db/schema";
import { retireLiveLogin } from "../live/logins";
import { sha256Base64Url, signSessionToken, verifySessionToken } from "./crypto";
import { type AppBindings, getSessionSecret } from "./env";
import { queueTournamentNotices } from "./tournament-maintenance";

const SESSION_COOKIE_NAME = "dakenbu_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

interface SessionPayload extends Record<string, unknown> {
  uid: string;
  exp: number;
}

export async function createAdminSessionCookie(
  c: Context<{ Bindings: AppBindings }>,
  userId: string,
): Promise<void> {
  const token = await signSessionToken(
    { uid: userId, exp: Date.now() + SESSION_TTL_MS, sid: crypto.randomUUID() },
    getSessionSecret(c.env),
  );
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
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
): Promise<AuthUser | null> {
  return (await getAuthenticatedSession(c))?.user ?? null;
}

async function signedCookie(c: Context<{ Bindings: AppBindings }>) {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) return null;

  const payload = await verifySessionToken<SessionPayload>(token, getSessionSecret(c.env));
  if (!payload?.uid || !Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;

  // Keep the same key for cookies issued before the session ID was added.
  return { userId: payload.uid, liveSession: async () => ({
    key: await sha256Base64Url(token.split(".")[0]), expires: payload.exp,
  }) };
}

// Signature only. Capture arrival at the room before waiting on D1.
// This identity must never authorize a score, room change or delivery on
// its own. The room checks the user and login in D1 before admitting it.
export async function getSignedSession(c: Context<{ Bindings: AppBindings }>) {
  const signed = await signedCookie(c);
  return signed && { userId: signed.userId, session: await signed.liveSession() };
}

export async function getAuthenticatedSession(c: Context<{ Bindings: AppBindings }>) {
  const signed = await signedCookie(c);
  if (!signed) return null;
  const db = drizzle(c.env.DB, { schema });
  const row = await db.query.users.findFirst({
    where: eq(schema.users.id, signed.userId),
  });
  if (!row) return null;

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: (row.plan === "pro" ? "pro" : "free") as UserPlan,
  };
  return { user, liveSession: signed.liveSession };
}
