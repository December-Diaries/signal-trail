import { sha256Hex } from "./crypto.js";

export async function clientBucketKey(c, scope, salt = "signal-trail") {
  const ip =
    c.req.header("CF-Connecting-IP") ||
    c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown";
  return `${scope}:${await sha256Hex(`${salt}:${ip}`)}`;
}

/**
 * Fixed-window counter backed by D1. Returns { allowed, remaining, retryAfterSeconds }.
 * The bucket should already be an opaque hash so no IP addresses are stored.
 */
export async function consumeRateLimit(db, bucket, { limit, windowSeconds, now = Date.now() }) {
  const windowStart = Math.floor(now / 1000 / windowSeconds) * windowSeconds;
  const row = await db
    .prepare("SELECT window_start, count FROM rate_limits WHERE bucket = ?")
    .bind(bucket)
    .first();

  if (!row || row.window_start !== windowStart) {
    await db
      .prepare(
        `INSERT INTO rate_limits (bucket, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT(bucket) DO UPDATE SET window_start = excluded.window_start, count = 1`,
      )
      .bind(bucket, windowStart)
      .run();
    return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
  }

  if (row.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, windowStart + windowSeconds - Math.floor(now / 1000)),
    };
  }

  await db
    .prepare("UPDATE rate_limits SET count = count + 1 WHERE bucket = ? AND window_start = ?")
    .bind(bucket, windowStart)
    .run();
  return { allowed: true, remaining: limit - row.count - 1, retryAfterSeconds: 0 };
}
