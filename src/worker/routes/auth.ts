import { and, eq, gte, lt, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { RESERVED_ADMIN_NAME_ERROR, isReservedAdminName } from "../../shared/admin-name";
import type { AuthUser } from "../../shared/types";
import * as schema from "../db/schema";
import {
  clearAdminSessionCookie,
  createAdminSessionCookie,
  getSignedSession,
  getAuthenticatedSession,
} from "../lib/auth";
import {
  generateOpaqueToken,
  generateRandomSlug,
  hashPassword,
  needsPasswordRehash,
  sha256Base64Url,
  verifyPassword,
} from "../lib/crypto";
import { sendVerificationEmail } from "../lib/email";
import { type AppBindings, getAppUrl, getWebhookEncryptionKey } from "../lib/env";
import { NOW } from "../tournament/sql";
import { queueTournamentNotices } from "../lib/tournament-maintenance";
import { deleteAccountAndRooms, isLiveLoginRevoked } from "../live/logins";
import { deleteWithLiveRooms, notifyRevoked, revokeLiveSession } from "./live";
import {
  checkSharedRateLimit,
  getClientIp,
  peekSharedRateLimit,
  recordSharedRateLimitHit,
} from "../lib/rate-limit";

const authRoutes = new Hono<{ Bindings: AppBindings }>();

const VERIFICATION_TTL_MINUTES = 30;
const VERIFICATION_TTL_MS = VERIFICATION_TTL_MINUTES * 60_000;

const registerSchema = z.object({
  email: z.string().trim().email("有効なメールアドレスを入力してください"),
  name: z
    .string()
    .trim()
    .min(1, "名前を入力してください")
    .max(40)
    .refine((v) => !isReservedAdminName(v), RESERVED_ADMIN_NAME_ERROR),
  password: z.string().min(8, "パスワードは8文字以上にしてください").max(100),
});

const verifyEmailSchema = z.object({
  token: z.string().trim().min(16, "確認トークンが不正です").max(256),
  password: z.string().min(1, "登録時に設定したパスワードを入力してください").max(100),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

// Both pages must agree on a revoked cookie. A lost logout response
// must not redirect the login tab away from the sign-in form. Test the
// session and fetch the display fields together without registering a guest.
async function displayLogin(c: Context<{ Bindings: AppBindings }>) {
  c.header("Cache-Control", "no-store");
  const identity = await getSignedSession(c);
  if (!identity) return null;
  const { userId, session } = identity;
  const user = await c.env.DB.prepare(`SELECT id,email,name,
      CASE WHEN plan='pro' THEN 'pro' ELSE 'free' END AS plan
    FROM users WHERE id=?1 AND ?2>${NOW} AND NOT EXISTS (
      SELECT 1 FROM room_live_logins WHERE login_key=?3 AND (user_id IS NOT ?1 OR expires_at<>?2))`)
    .bind(userId, session.expires, session.key).first<AuthUser>();
  return user && { user, session };
}

// A tab waiting for authentication only needs to detect a change of identity.
authRoutes.get("/tournament-session", async c => {
  const login = await displayLogin(c);
  if (!login) return c.json({ userId: null, sessionId: null });
  const sessionId = await sha256Base64Url("tournament-session/" + login.session.key);
  return c.json({ userId: login.user.id, sessionId });
});

authRoutes.get("/me", async (c) => {
  const user = (await displayLogin(c))?.user ?? null;
  const googleEnabled = Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET);
  return c.json({ user, googleEnabled });
});

authRoutes.post("/register", async (c) => {
  const rl = await checkSharedRateLimit(c.env.DB, {
    key: `auth-register:${getClientIp(c)}`,
    limit: 10,
    windowMs: 10 * 60_000,
  });
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSec));
    return c.json({ error: "リクエスト回数が上限に達しました。しばらく待ってからお試しください。" }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "入力内容を確認してください" }, 400);
  }

  const email = parsed.data.email.toLowerCase();
  const emailRl = await checkSharedRateLimit(c.env.DB, {
    key: `auth-register-email:${email}`,
    limit: 3,
    windowMs: 10 * 60_000,
  });
  if (!emailRl.allowed) {
    c.header("Retry-After", String(emailRl.retryAfterSec));
    return c.json(
      { error: "このメールアドレスへの確認メール送信が上限に達しました。しばらく待ってから再度お試しください。" },
      429,
    );
  }

  const db = drizzle(c.env.DB, { schema });

  const existing = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  if (existing) {
    return c.json({ error: "このメールアドレスは既に登録されています" }, 409);
  }

  if (!c.env.EMAIL) {
    return c.json(
      { error: "メール送信機能が設定されていないため登録できません。Google アカウントでのログインをお試しください。" },
      503,
    );
  }

  const passwordHash = await hashPassword(parsed.data.password, getWebhookEncryptionKey(c.env));
  const rawToken = generateOpaqueToken(32);
  const tokenHash = await sha256Base64Url(rawToken);
  const now = Date.now();
  const expiresAt = now + VERIFICATION_TTL_MS;

  // Clean up expired rows and any prior pending registration for this email
  await db
    .delete(schema.pendingRegistrations)
    .where(
      or(
        eq(schema.pendingRegistrations.email, email),
        lt(schema.pendingRegistrations.expiresAt, now),
      ),
    );

  await db.insert(schema.pendingRegistrations).values({
    tokenHash,
    email,
    name: parsed.data.name,
    passwordHash,
    expiresAt,
    createdAt: now,
  });

  const verifyUrl = `${getAppUrl(c.env, c.req.url)}/verify-email?token=${encodeURIComponent(rawToken)}`;

  try {
    await sendVerificationEmail(c.env.EMAIL, {
      to: email,
      from: c.env.EMAIL_FROM,
      verifyUrl,
      expiresMinutes: VERIFICATION_TTL_MINUTES,
    });
  } catch (err) {
    await db
      .delete(schema.pendingRegistrations)
      .where(eq(schema.pendingRegistrations.tokenHash, tokenHash));
    console.error(
      JSON.stringify({
        level: "error",
        msg: "verification_email_send_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return c.json(
      { error: "確認メールの送信に失敗しました。しばらく待ってから再度お試しください。" },
      502,
    );
  }

  return c.json({ pendingVerification: true, email }, 202);
});

authRoutes.post("/verify-email", async (c) => {
  const rl = await checkSharedRateLimit(c.env.DB, {
    key: `auth-verify-email:${getClientIp(c)}`,
    limit: 20,
    windowMs: 10 * 60_000,
  });
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSec));
    return c.json({ error: "リクエスト回数が上限に達しました。しばらく待ってからお試しください。" }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = verifyEmailSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "確認リンクまたはパスワードが正しくありません" }, 400);
  }

  const now = Date.now();
  const tokenHash = await sha256Base64Url(parsed.data.token);
  const tokenRlKey = `auth-verify-token:${tokenHash}`;
  const tokenRlWindowMs = 10 * 60_000;
  const tokenRl = await peekSharedRateLimit(c.env.DB, {
    key: tokenRlKey,
    limit: 5,
    windowMs: tokenRlWindowMs,
    now,
  });
  if (!tokenRl.allowed) {
    c.header("Retry-After", String(tokenRl.retryAfterSec));
    return c.json(
      { error: "パスワードの確認試行回数が上限に達しました。新規登録画面からやり直してください。" },
      429,
    );
  }

  const db = drizzle(c.env.DB, { schema });

  const pending = await db.query.pendingRegistrations.findFirst({
    where: and(
      eq(schema.pendingRegistrations.tokenHash, tokenHash),
      gte(schema.pendingRegistrations.expiresAt, now),
    ),
  });
  if (!pending) {
    return c.json(
      { error: "確認リンクが無効または有効期限（30分）が切れています。新規登録画面からやり直してください。" },
      400,
    );
  }

  // Verify the registrant knows the password set during registration before consuming the token.
  // This prevents registration password-swap attacks if someone else sent a newer confirmation email.
  const passwordOk = await verifyPassword(parsed.data.password, pending.passwordHash, getWebhookEncryptionKey(c.env));
  if (!passwordOk) {
    await recordSharedRateLimitHit(c.env.DB, {
      key: tokenRlKey,
      windowMs: tokenRlWindowMs,
      now,
    });
    return c.json(
      { error: "パスワードが登録時のものと一致しません。入力内容をご確認ください。" },
      401,
    );
  }

  // Atomically consume single-use token before creating account
  const consumeRes = await c.env.DB.prepare(
    "DELETE FROM pending_registrations WHERE token_hash = ?1 AND expires_at >= ?2",
  )
    .bind(tokenHash, now)
    .run();
  if ((consumeRes.meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: "確認リンクはすでに使用されているか、有効期限が切れています。" },
      400,
    );
  }

  if (isReservedAdminName(pending.name)) {
    return c.json({ error: RESERVED_ADMIN_NAME_ERROR }, 400);
  }

  const existing = await db.query.users.findFirst({
    where: eq(schema.users.email, pending.email),
  });
  if (existing) {
    return c.json(
      { error: "このメールアドレスは既に登録されています。ログイン画面からお試しください。" },
      409,
    );
  }

  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: pending.email,
    name: pending.name,
    passwordHash: pending.passwordHash,
    plan: "free",
    createdAt: now,
  });

  await createAdminSessionCookie(c, userId);

  return c.json(
    {
      user: {
        id: userId,
        email: pending.email,
        name: pending.name,
        plan: "free" as const,
      },
    },
    201,
  );
});

export async function prunePendingRegistrations(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM pending_registrations WHERE expires_at < ?").bind(now).run();
}

authRoutes.post("/login", async (c) => {
  const ip = getClientIp(c);
  const ipRl = await checkSharedRateLimit(c.env.DB, {
    key: `auth-login-ip:${ip}`,
    limit: 10,
    windowMs: 10 * 60_000,
  });
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return c.json({ error: "ログイン試行回数が上限に達しました。しばらく待ってからお試しください。" }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "メールアドレスとパスワードを入力してください" }, 400);
  }

  const email = parsed.data.email.toLowerCase();
  const emailRl = await checkSharedRateLimit(c.env.DB, {
    key: `auth-login-email:${email}`,
    limit: 10,
    windowMs: 10 * 60_000,
  });
  if (!emailRl.allowed) {
    c.header("Retry-After", String(emailRl.retryAfterSec));
    return c.json({ error: "ログイン試行回数が上限に達しました。しばらく待ってからお試しください。" }, 429);
  }
  const db = drizzle(c.env.DB, { schema });

  const user = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  if (!user || !user.passwordHash) {
    return c.json({ error: "メールアドレスまたはパスワードが正しくありません" }, 401);
  }

  const ok = await verifyPassword(parsed.data.password, user.passwordHash, getWebhookEncryptionKey(c.env));
  if (!ok) {
    return c.json({ error: "メールアドレスまたはパスワードが正しくありません" }, 401);
  }

  if (needsPasswordRehash(user.passwordHash)) {
    await db.update(schema.users)
      .set({ passwordHash: await hashPassword(parsed.data.password, getWebhookEncryptionKey(c.env)) })
      .where(and(eq(schema.users.id, user.id), eq(schema.users.passwordHash, user.passwordHash)));
  }

  await createAdminSessionCookie(c, user.id);

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      plan: user.plan === "pro" ? "pro" : "free",
    },
  });
});

authRoutes.post("/logout", async (c) => {
  // A ticket request may race the very first logout, even for a login with
  // no known live rooms. Keep the cookie available for a retry on failure.
  try {
    await revokeLiveSession(c);
  } catch {
    return c.json({ error: "ログアウトを確認できませんでした。少し待って、もう一度ログアウトしてください。",
      code: "logout-unconfirmed" }, 503);
  }
  clearAdminSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.delete("/account", async (c) => {
  const auth = await getAuthenticatedSession(c);
  const login = auth && await auth.liveSession();
  if (!auth || !login || await isLiveLoginRevoked(c.env.DB, login)) {
    return c.json({ error: "ログインが必要です" }, 401);
  }

  const authUser = auth.user;
  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  const db = drizzle(c.env.DB, { schema });
  const row = await db.query.users.findFirst({
    where: eq(schema.users.id, authUser.id),
  });
  if (!row) {
    clearAdminSessionCookie(c);
    return c.json({ ok: true });
  }

  if (row.passwordHash) {
    if (!body.password) {
      return c.json({ error: "確認のためパスワードを入力してください" }, 400);
    }
    const ok = await verifyPassword(body.password, row.passwordHash, getWebhookEncryptionKey(c.env));
    if (!ok) {
      return c.json({ error: "パスワードが正しくありません", code: "incorrect_password" }, 401);
    }
  }

  // Delete owned rooms explicitly first (safe regardless of SQLite foreign_keys pragma)
  const owned = await db.select({ id: schema.rooms.id }).from(schema.rooms).where(eq(schema.rooms.ownerId, authUser.id));
  const roomIds = owned.map(room => room.id);
  const deletion = await deleteWithLiveRooms(c.executionCtx, roomIds,
    () => deleteAccountAndRooms(c.env.DB, authUser.id, roomIds, login)
      .finally(() => queueTournamentNotices(c)));
  if (!deletion.ok) return c.json({ error: deletion.error }, deletion.status);
  await notifyRevoked(c, deletion.value);
  clearAdminSessionCookie(c);

  return c.json({ ok: true });
});

authRoutes.get("/google", (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  const clientSecret = c.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return c.json({ error: "Google OAuth が未設定です" }, 503);
  }

  const state = generateRandomSlug(24);
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, "dakenbu_oauth_state", state, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });

  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

authRoutes.get("/google/callback", async (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  const clientSecret = c.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return c.redirect("/?auth_error=oauth_unconfigured");
  }

  const code = c.req.query("code");
  const state = c.req.query("state");
  const savedState = getCookie(c, "dakenbu_oauth_state");
  deleteCookie(c, "dakenbu_oauth_state", { path: "/" });

  if (!code || !state || !savedState || state !== savedState) {
    return c.redirect("/login?auth_error=invalid_state");
  }

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/auth/google/callback`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    return c.redirect("/login?auth_error=token_exchange_failed");
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return c.redirect("/login?auth_error=missing_token");
  }

  const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!userInfoRes.ok) {
    return c.redirect("/login?auth_error=userinfo_failed");
  }

  const profile = (await userInfoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!profile.sub || !profile.email) {
    return c.redirect("/login?auth_error=incomplete_profile");
  }
  if (profile.email_verified !== true) {
    return c.redirect("/login?auth_error=unverified_email");
  }

  const db = drizzle(c.env.DB, { schema });
  const email = profile.email.toLowerCase();

  let existing = await db.query.users.findFirst({
    where: eq(schema.users.googleSub, profile.sub),
  });
  if (!existing) {
    const emailMatch = await db.query.users.findFirst({
      where: eq(schema.users.email, email),
    });
    // An email address can be reassigned to a different Google account. Never
    // use it to transfer an existing user's rooms or integrations to a new sub.
    if (emailMatch) return c.redirect("/login?auth_error=email_exists");
  }

  let userId: string;
  if (existing) {
    userId = existing.id;
  } else {
    const trimmedProfileName = profile.name?.trim() ?? "";
    if (trimmedProfileName && isReservedAdminName(trimmedProfileName)) {
      return c.redirect("/login?auth_error=reserved_name");
    }
    const emailLocal = email.split("@")[0]?.trim() ?? "";
    const resolvedName =
      trimmedProfileName ||
      (emailLocal && !isReservedAdminName(emailLocal) ? emailLocal : "ルーム作成者");

    userId = crypto.randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email,
      name: resolvedName,
      googleSub: profile.sub,
      plan: "free",
      createdAt: Date.now(),
    });
  }

  await createAdminSessionCookie(c, userId);
  return c.redirect("/dashboard");
});

export { authRoutes };
