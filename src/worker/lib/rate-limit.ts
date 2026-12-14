import type { Context } from "hono";

interface Bucket {
  timestamps: number[];
}

const MAX_BUCKETS = 5000;
const buckets = new Map<string, Bucket>();

function pruneBuckets(now: number, maxWindowMs: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets.entries()) {
    const fresh = bucket.timestamps.filter((t) => now - t < maxWindowMs);
    if (fresh.length === 0) {
      buckets.delete(key);
    } else {
      bucket.timestamps = fresh;
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

/**
 * Check whether a bucket has already reached the limit without consuming a slot.
 * Useful for counting only failed attempts (e.g. room passcodes on shared campus NAT).
 */
export function peekRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
}): RateLimitResult {
  const { key, limit, windowMs, now = Date.now() } = params;
  pruneBuckets(now, windowMs);

  const existing = buckets.get(key);
  const recent = existing ? existing.timestamps.filter((t) => now - t < windowMs) : [];
  if (recent.length > 0) {
    buckets.set(key, { timestamps: recent });
  } else if (existing) {
    buckets.delete(key);
  }

  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordRateLimitHit(params: {
  key: string;
  windowMs: number;
  now?: number;
}): void {
  const { key, windowMs, now = Date.now() } = params;
  pruneBuckets(now, windowMs);

  const existing = buckets.get(key);
  const recent = existing ? existing.timestamps.filter((t) => now - t < windowMs) : [];
  recent.push(now);
  buckets.set(key, { timestamps: recent });
}

/**
 * Isolate-local sliding-window rate limiter.
 * Prevents single-source brute force and spam bursts without extra storage bindings.
 */
export function checkRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
}): RateLimitResult {
  const res = peekRateLimit(params);
  if (!res.allowed) return res;
  recordRateLimitHit(params);
  return { allowed: true, retryAfterSec: 0 };
}

export function getClientIp(c: Context): string {
  const cfIp = c.req.header("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;
  const forwarded = c.req.header("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "local";
}

export function clearRateLimits(): void {
  buckets.clear();
}

/**
 * D1-backed shared rate limiters (consistent across Workers isolates & PoPs).
 * Use for authentication and passcode endpoints where isolate-local memory is insufficient.
 */
export async function peekSharedRateLimit(
  db: D1Database,
  params: { key: string; limit: number; windowMs: number; now?: number },
): Promise<RateLimitResult> {
  const { key, limit, now = Date.now() } = params;
  const row = await db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?1")
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (row && row.reset_at > now && row.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((row.reset_at - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export async function recordSharedRateLimitHit(
  db: D1Database,
  params: { key: string; windowMs: number; now?: number },
): Promise<{ count: number; resetAt: number }> {
  const { key, windowMs, now = Date.now() } = params;
  const nextReset = now + windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, reset_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ?3 THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ?3 THEN ?2 ELSE rate_limits.reset_at END
       RETURNING count, reset_at`,
    )
    .bind(key, nextReset, now)
    .first<{ count: number; reset_at: number }>();

  return {
    count: row?.count ?? 1,
    resetAt: row?.reset_at ?? nextReset,
  };
}

export async function checkSharedRateLimit(
  db: D1Database,
  params: { key: string; limit: number; windowMs: number; now?: number },
): Promise<RateLimitResult> {
  const { key, limit, windowMs, now = Date.now() } = params;
  const { count, resetAt } = await recordSharedRateLimitHit(db, { key, windowMs, now });
  if (count > limit) {
    const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export async function pruneRateLimits(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM rate_limits WHERE reset_at < ?1").bind(now).run();
}
