import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomId, randomToken, sha256Hex } from "./crypto.js";

export const SESSION_COOKIE = "st_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 60; // 60 days

function cookieOptions(c, maxAge) {
  return {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge,
  };
}

export function publicPlayer(row) {
  if (!row) return null;
  return {
    id: row.id,
    isAnonymous: !row.github_id,
    githubLogin: row.github_login ?? null,
    avatarUrl: row.github_avatar_url ?? null,
  };
}

export async function readSession(c, db) {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.expires_at, p.id, p.github_id, p.github_login,
              p.github_avatar_url, p.created_at, p.updated_at
       FROM sessions s
       JOIN players p ON p.id = s.player_id
       WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first();

  if (!row) return null;

  if (Date.parse(row.expires_at) <= Date.now()) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return null;
  }

  return {
    tokenHash,
    player: {
      id: row.id,
      github_id: row.github_id,
      github_login: row.github_login,
      github_avatar_url: row.github_avatar_url,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
  };
}

export async function createPlayer(db, nowIso = new Date().toISOString()) {
  const id = randomId("pl_", 12);
  await db
    .prepare(
      `INSERT INTO players (id, created_at, updated_at)
       VALUES (?, ?, ?)`,
    )
    .bind(id, nowIso, nowIso)
    .run();
  return {
    id,
    github_id: null,
    github_login: null,
    github_avatar_url: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export async function startSession(c, db, playerId) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_SECONDS * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, player_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(tokenHash, playerId, new Date(now).toISOString(), expiresAt)
    .run();
  setCookie(c, SESSION_COOKIE, token, cookieOptions(c, SESSION_TTL_SECONDS));
  return tokenHash;
}

export async function rotateSession(c, db, playerId) {
  const oldToken = getCookie(c, SESSION_COOKIE);
  if (oldToken) {
    const oldHash = await sha256Hex(oldToken);
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(oldHash).run();
  }
  return startSession(c, db, playerId);
}

export async function getOrCreateSession(c, db) {
  const existing = await readSession(c, db);
  if (existing) return { ...existing, created: false };
  const player = await createPlayer(db);
  const tokenHash = await startSession(c, db, player.id);
  return { tokenHash, player, created: true };
}

export async function clearSession(c, db) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
