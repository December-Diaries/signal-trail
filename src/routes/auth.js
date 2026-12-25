import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { randomToken, timingSafeEqual } from "../lib/crypto.js";
import { clientBucketKey, consumeRateLimit } from "../lib/rate-limit.js";
import {
  clearSession,
  createPlayer,
  publicPlayer,
  readSession,
  rotateSession,
} from "../lib/session.js";

export const authRoutes = new Hono();

const STATE_COOKIE = "st_oauth_state";
const STATE_PATH = "/api/auth";
const DEV_LOGIN_PATTERN = /^[a-z0-9][a-z0-9-]{1,20}$/;

function githubConfigured(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.PUBLIC_ORIGIN);
}

function devLoginEnabled(env) {
  return env.ALLOW_DEV_LOGIN === "true" && env.APP_ENV !== "production";
}

function baseOrigin(env) {
  return String(env.PUBLIC_ORIGIN || "").replace(/\/+$/, "");
}

function callbackUrl(env) {
  return `${baseOrigin(env)}/api/auth/github/callback`;
}

function cookieIsSecure(c) {
  return new URL(c.req.url).protocol === "https:";
}

async function rateLimit(c, db, scope, limit, windowSeconds) {
  const bucket = await clientBucketKey(c, scope);
  return consumeRateLimit(db, bucket, { limit, windowSeconds });
}

function limitedResponse(c, limited) {
  c.header("Retry-After", String(limited.retryAfterSeconds));
  return c.json(
    {
      ok: false,
      error: {
        code: "rate_limited",
        message: "Too many sign-in attempts. Please try again later.",
      },
    },
    429,
  );
}

async function deleteAnonymousIfUnused(db, player) {
  if (!player || player.github_id) return;
  const used = await db
    .prepare("SELECT 1 AS used FROM attempts WHERE player_id = ? LIMIT 1")
    .bind(player.id)
    .first();
  if (!used) {
    await db.prepare("DELETE FROM players WHERE id = ?").bind(player.id).run();
  }
}

/**
 * Links the current session (or a fresh player) to an OAuth identity.
 * - An anonymous guest is upgraded in place so their attempts come along.
 * - If this GitHub account already has a player, the session switches to it so
 *   a person never ends up with duplicate leaderboard identities.
 * - If the browser was already linked to a different identity, a fresh player
 *   is created; the previous account is left intact for its other devices.
 */
async function applyIdentity(c, db, { githubId, login, avatarUrl }) {
  const now = new Date().toISOString();
  const current = await readSession(c, db);
  const existing = await db
    .prepare("SELECT * FROM players WHERE github_id = ?")
    .bind(githubId)
    .first();

  let playerId;

  if (existing) {
    playerId = existing.id;
    if (current && current.player.id !== playerId) {
      await deleteAnonymousIfUnused(db, current.player);
    }
    await db
      .prepare(
        `UPDATE players
         SET github_login = ?, github_avatar_url = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(login, avatarUrl, now, playerId)
      .run();
  } else if (current && !current.player.github_id) {
    playerId = current.player.id;
    await db
      .prepare(
        `UPDATE players
         SET github_id = ?, github_login = ?, github_avatar_url = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(githubId, login, avatarUrl, now, playerId)
      .run();
  } else {
    const player = await createPlayer(db, now);
    playerId = player.id;
    await db
      .prepare(
        `UPDATE players
         SET github_id = ?, github_login = ?, github_avatar_url = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(githubId, login, avatarUrl, now, playerId)
      .run();
  }

  await rotateSession(c, db, playerId);
  const row = await db.prepare("SELECT * FROM players WHERE id = ?").bind(playerId).first();
  return row;
}

authRoutes.get("/api/auth/github", async (c) => {
  if (!githubConfigured(c.env)) {
    return c.redirect("/?auth_error=github_not_configured", 302);
  }

  const db = c.env.DB;
  const limited = await rateLimit(c, db, "auth", 30, 3600);
  if (!limited.allowed) return limitedResponse(c, limited);

  const state = randomToken(24);
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    secure: cookieIsSecure(c),
    sameSite: "Lax",
    path: STATE_PATH,
    maxAge: 600,
  });

  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", c.env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", callbackUrl(c.env));
  authorize.searchParams.set("scope", "read:user");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("allow_signup", "true");

  return c.redirect(authorize.toString(), 302);
});

authRoutes.get("/api/auth/github/callback", async (c) => {
  if (!githubConfigured(c.env)) {
    return c.redirect("/?auth_error=github_not_configured", 302);
  }

  const db = c.env.DB;
  const limited = await rateLimit(c, db, "auth", 30, 3600);
  if (!limited.allowed) {
    c.header("Retry-After", String(limited.retryAfterSeconds));
    return c.redirect("/?auth_error=rate_limited", 302);
  }

  const code = c.req.query("code") || "";
  const state = c.req.query("state") || "";
  const expectedState = getCookie(c, STATE_COOKIE) || "";
  deleteCookie(c, STATE_COOKIE, { path: STATE_PATH });

  if (!code || !state || !expectedState || !timingSafeEqual(state, expectedState)) {
    return c.redirect("/?auth_error=state", 302);
  }

  let accessToken;
  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "signal-trail",
      },
      body: JSON.stringify({
        client_id: c.env.GITHUB_CLIENT_ID,
        client_secret: c.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: callbackUrl(c.env),
      }),
    });
    const tokenJson = await tokenResponse.json();
    if (!tokenResponse.ok || tokenJson.error || !tokenJson.access_token) {
      return c.redirect("/?auth_error=github_token", 302);
    }
    accessToken = tokenJson.access_token;
  } catch (error) {
    console.error("GitHub token exchange failed", error);
    return c.redirect("/?auth_error=github_token", 302);
  }

  let githubUser;
  try {
    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "signal-trail",
      },
    });
    if (!userResponse.ok) {
      return c.redirect("/?auth_error=github_user", 302);
    }
    githubUser = await userResponse.json();
  } catch (error) {
    console.error("GitHub user fetch failed", error);
    return c.redirect("/?auth_error=github_user", 302);
  }

  if (
    !githubUser ||
    (typeof githubUser.id !== "number" && typeof githubUser.id !== "string") ||
    typeof githubUser.login !== "string" ||
    !githubUser.login
  ) {
    return c.redirect("/?auth_error=github_user", 302);
  }

  try {
    await applyIdentity(c, db, {
      githubId: String(githubUser.id),
      login: githubUser.login.slice(0, 60),
      avatarUrl:
        typeof githubUser.avatar_url === "string"
          ? githubUser.avatar_url.slice(0, 300)
          : null,
    });
  } catch (error) {
    console.error("GitHub link failed", error);
    return c.redirect("/?auth_error=link_failed", 302);
  }

  return c.redirect("/?linked=github", 302);
});

const devLoginSchema = z
  .object({
    login: z.string().trim().toLowerCase().optional(),
  })
  .strict();

authRoutes.post("/api/auth/dev", async (c) => {
  if (!devLoginEnabled(c.env)) {
    return c.json(
      {
        ok: false,
        error: { code: "not_found", message: "Dev login is disabled." },
      },
      404,
    );
  }

  let body = {};
  try {
    const text = await c.req.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return c.json(
      {
        ok: false,
        error: { code: "invalid_body", message: "Request body must be JSON." },
      },
      400,
    );
  }

  const parsed = devLoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        error: { code: "invalid_body", message: "Invalid dev login payload." },
      },
      400,
    );
  }

  const login = parsed.data.login || "demo-player";
  if (!DEV_LOGIN_PATTERN.test(login)) {
    return c.json(
      {
        ok: false,
        error: {
          code: "invalid_login",
          message: "Dev login must be 2–21 lowercase letters, digits, or hyphens.",
        },
      },
      400,
    );
  }

  const db = c.env.DB;
  const limited = await rateLimit(c, db, "auth", 30, 3600);
  if (!limited.allowed) return limitedResponse(c, limited);

  const player = await applyIdentity(c, db, {
    githubId: `dev-${login}`,
    login,
    avatarUrl: null,
  });

  return c.json({ ok: true, player: publicPlayer(player) });
});

authRoutes.post("/api/auth/logout", async (c) => {
  const db = c.env.DB;
  const current = await readSession(c, db);
  await clearSession(c, db);
  if (current) {
    await deleteAnonymousIfUnused(db, current.player);
  }
  return c.json({ ok: true });
});
