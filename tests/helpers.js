import { env, SELF } from "cloudflare:test";

export const ORIGIN = "https://signal-trail.test";
export const EPOCH = "2026-01-01";
export const PUZZLE_COUNT = 14;

/**
 * Fetch a path from the Worker under test. `body` may be an object (sent as
 * JSON) or a raw string (sent verbatim, for malformed-payload tests).
 */
export async function api(path, { method = "GET", body, cookie, headers = {} } = {}) {
  const finalHeaders = new Headers(headers);
  let payload;
  if (body !== undefined) {
    finalHeaders.set("Content-Type", "application/json");
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }
  if (cookie) finalHeaders.set("Cookie", cookie);
  // Keep redirects visible to tests (e.g. the OAuth routes) instead of
  // following them to the SPA shell.
  return SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers: finalHeaders,
    body: payload,
    redirect: "manual",
  });
}

export async function json(path, options) {
  const res = await api(path, options);
  const data = await res.json();
  return { res, data };
}

export function setCookies(res) {
  if (typeof res.headers.getSetCookie === "function") {
    return res.headers.getSetCookie();
  }
  const raw = res.headers.get("set-cookie");
  if (!raw) return [];
  return raw.split(/,(?=\s*[a-z0-9_-]+=)/i);
}

export function sessionCookie(res) {
  for (const cookie of setCookies(res)) {
    const match = /^st_session=([^;]+)/.exec(cookie);
    if (match) return `st_session=${match[1]}`;
  }
  return null;
}

export function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

export function daysSinceEpoch(day, epoch = EPOCH) {
  const dayMs = Date.parse(`${day}T00:00:00.000Z`);
  const epochMs = Date.parse(`${epoch}T00:00:00.000Z`);
  return Math.round((dayMs - epochMs) / 86_400_000);
}

export function addDays(day, delta) {
  const ms = Date.parse(`${day}T00:00:00.000Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Clears everything a test can create while keeping the seeded dataset. */
export async function resetState() {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM attempts"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM players"),
    env.DB.prepare("DELETE FROM rate_limits"),
  ]);
}

/** Starts a guest session and returns today's board. */
export async function guestClient() {
  const res = await api("/api/today");
  if (res.status !== 200) {
    throw new Error(`GET /api/today failed with ${res.status}`);
  }
  const data = await res.json();
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error("GET /api/today did not set a session cookie");
  return {
    res,
    cookie,
    data,
    player: data.player,
    puzzle: data.puzzle,
    day: data.day,
    slot: data.puzzle.slot,
  };
}

/** Logs in with the development identity provider (enabled in tests). */
export async function devClient(login, { cookie } = {}) {
  const res = await api("/api/auth/dev", {
    method: "POST",
    cookie,
    body: login === undefined ? {} : { login },
  });
  if (res.status !== 200) {
    throw new Error(`POST /api/auth/dev failed with ${res.status}`);
  }
  const data = await res.json();
  const nextCookie = sessionCookie(res);
  if (!nextCookie) throw new Error("dev login did not set a session cookie");
  return { res, cookie: nextCookie, player: data.player };
}

/** Creates a session row directly for a seeded/inserted player. */
export async function sessionFor(playerId) {
  const token = `test-${crypto.randomUUID()}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, player_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(hash, playerId, new Date(now).toISOString(), new Date(now + 86_400_000).toISOString())
    .run();
  return `st_session=${token}`;
}

// ── board graph helpers ───────────────────────────────────────────────────

export function boardAdjacency(puzzle) {
  const adjacency = new Map();
  for (const edge of puzzle.edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push({ to: edge.to, synapses: edge.synapses });
  }
  for (const list of adjacency.values()) {
    list.sort((a, b) => b.synapses - a.synapses || (a.to < b.to ? -1 : 1));
  }
  return adjacency;
}

export function trailStrength(puzzle, path) {
  const weights = new Map(puzzle.edges.map((edge) => [`${edge.from}>${edge.to}`, edge.synapses]));
  let floor = Number.POSITIVE_INFINITY;
  for (let i = 0; i < path.length - 1; i += 1) {
    const weight = weights.get(`${path[i]}>${path[i + 1]}`);
    if (!weight) return null;
    floor = Math.min(floor, weight);
  }
  return floor;
}

/** Every simple start→target trail within the hop cap. */
export function allTrails(puzzle) {
  const adjacency = boardAdjacency(puzzle);
  const trails = [];
  const path = [puzzle.startId];
  const seen = new Set([puzzle.startId]);

  function visit(node, floor) {
    if (node === puzzle.targetId) {
      if (path.length > 1) {
        trails.push({ path: [...path], strength: floor, hops: path.length - 1 });
      }
      return;
    }
    if (path.length - 1 >= puzzle.maxHops) return;
    for (const { to, synapses } of adjacency.get(node) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      path.push(to);
      visit(to, Math.min(floor, synapses));
      path.pop();
      seen.delete(to);
    }
  }

  visit(puzzle.startId, Number.POSITIVE_INFINITY);
  return trails;
}

function better(a, b) {
  if (!b) return true;
  if (a.strength !== b.strength) return a.strength > b.strength;
  if (a.hops !== b.hops) return a.hops < b.hops;
  return a.path.join(">") < b.path.join(">");
}

/** The official optimum: highest floor, then fewest hops. */
export function bestTrail(puzzle) {
  let best = null;
  for (const trail of allTrails(puzzle)) {
    if (better(trail, best)) best = trail;
  }
  return best;
}

/** Fewest-hop start→target trail (breadth-first), or null if none exists. */
export function shortestTrail(puzzle) {
  const adjacency = boardAdjacency(puzzle);
  const queue = [[puzzle.startId]];
  const seen = new Set([puzzle.startId]);
  while (queue.length) {
    const path = queue.shift();
    const node = path[path.length - 1];
    if (node === puzzle.targetId) return path.length > 1 ? path : null;
    if (path.length - 1 >= puzzle.maxHops) continue;
    for (const { to } of adjacency.get(node) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      queue.push([...path, to]);
    }
  }
  return null;
}

/** The best trail strictly below the optimum's floor. */
export function secondTrail(puzzle) {
  const best = bestTrail(puzzle);
  let second = null;
  for (const trail of allTrails(puzzle)) {
    if (trail.strength >= best.strength) continue;
    if (better(trail, second)) second = trail;
  }
  return second;
}

/** The weakest trail on the board (ties broken by fewer hops). */
export function worstTrail(puzzle) {
  let worst = null;
  for (const trail of allTrails(puzzle)) {
    if (!worst || trail.strength < worst.strength || (trail.strength === worst.strength && trail.hops < worst.hops)) {
      worst = trail;
    }
  }
  return worst;
}

export async function submitTrail(cookie, path) {
  return json("/api/today/submit", { method: "POST", cookie, body: { path } });
}

export { env };
