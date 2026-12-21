import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AuthUser, UserPlan } from "../../shared/types";
import * as schema from "../db/schema";
import { sha256Base64Url, signSessionToken, verifySessionToken } from "./crypto";
import { type AppBindings, getSessionSecret } from "./env";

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

export async function getAuthenticatedUser(
  c: Context<{ Bindings: AppBindings }>,
): Promise<AuthUser | null> {
  return (await getAuthenticatedSession(c))?.user ?? null;
}

export async function getAuthenticatedSession(c: Context<{ Bindings: AppBindings }>) {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) return null;

  const payload = await verifySessionToken<SessionPayload>(token, getSessionSecret(c.env));
  if (!payload?.uid || !Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;

  const db = drizzle(c.env.DB, { schema });
  const row = await db.query.users.findFirst({
    where: eq(schema.users.id, payload.uid),
  });
  if (!row) return null;

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: (row.plan === "pro" ? "pro" : "free") as UserPlan,
  };
  // Use the verified payload as the identity, including for older cookies
  // issued without a session ID. Never forward a cookie or signature to a room.
  return { user, liveSession: async () => ({
    key: await sha256Base64Url(token.split(".")[0]), expires: payload.exp,
  }) };
}
