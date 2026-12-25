import { beforeEach, describe, expect, it } from "vitest";
import {
  EPOCH,
  PUZZLE_COUNT,
  addDays,
  api,
  bestTrail,
  daysSinceEpoch,
  guestClient,
  json,
  resetState,
  secondTrail,
  sessionCookie,
  setCookies,
  shortestTrail,
  submitTrail,
  trailStrength,
  env,
} from "./helpers.js";

beforeEach(resetState);

const PUZZLE_KEYS = [
  "blurb",
  "difficulty",
  "edgeCount",
  "edges",
  "maxHops",
  "nodeCount",
  "nodes",
  "slot",
  "startId",
  "targetId",
  "title",
];

// Board nodes come from puzzle_nodes + neuron annotations; the full degree
// stats live on /api/neurons/:id.
const NODE_KEYS = [
  "cellClass",
  "cellSubclass",
  "cellType",
  "id",
  "name",
  "neurotransmitter",
  "role",
  "side",
  "superclass",
  "x",
  "y",
];

describe("GET /api/today", () => {
  it("starts a guest session and serves the day's curated board", async () => {
    const res = await api("/api/today");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const cookies = setCookies(res);
    const session = cookies.find((cookie) => cookie.startsWith("st_session="));
    expect(session).toBeTruthy();
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    expect(session).toMatch(/Path=\//);
    expect(session).toMatch(/Max-Age=5184000/);
    expect(session).toMatch(/Secure/); // request URL is https in tests

    const data = await res.json();
    expect(Object.keys(data).sort()).toEqual([
      "attempt",
      "day",
      "dayNumber",
      "epoch",
      "nextResetAt",
      "ok",
      "player",
      "puzzle",
      "puzzleNumber",
      "serverTime",
    ]);
    expect(data.ok).toBe(true);
    expect(data.epoch).toBe(EPOCH);
    expect(data.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(data.serverTime).toISOString()).toBe(data.serverTime);
    expect(data.nextResetAt).toBe(`${addDays(data.day, 1)}T00:00:00.000Z`);
    expect(data.dayNumber).toBe(daysSinceEpoch(data.day));
    expect(data.puzzleNumber).toBe(data.dayNumber + 1);
    expect(data.attempt).toBeNull();
    expect(data.player.id).toMatch(/^pl_/);
    expect(data.player).toMatchObject({
      isAnonymous: true,
      githubLogin: null,
      avatarUrl: null,
    });

    const puzzle = data.puzzle;
    expect(Object.keys(puzzle).sort()).toEqual(PUZZLE_KEYS);
    expect(puzzle.slot).toBe(
      ((data.dayNumber % PUZZLE_COUNT) + PUZZLE_COUNT) % PUZZLE_COUNT,
    );
    expect(["easy", "medium", "hard"]).toContain(puzzle.difficulty);
    expect(puzzle.title.length).toBeGreaterThan(3);
    expect(puzzle.blurb.length).toBeGreaterThan(20);
    expect(puzzle.title).not.toMatch(/^Circuit \d+$/);
    expect(puzzle.maxHops).toBeGreaterThanOrEqual(6);
    expect(puzzle.maxHops).toBeLessThanOrEqual(8);
    expect(puzzle.nodeCount).toBe(puzzle.nodes.length);
    expect(puzzle.edgeCount).toBe(puzzle.edges.length);
    expect(puzzle.nodes.length).toBeGreaterThanOrEqual(14);
    expect(puzzle.nodes.length).toBeLessThanOrEqual(20);

    const ids = new Set(puzzle.nodes.map((node) => node.id));
    expect(ids.size).toBe(puzzle.nodes.length);
    expect(ids.has(puzzle.startId)).toBe(true);
    expect(ids.has(puzzle.targetId)).toBe(true);
    expect(puzzle.startId).not.toBe(puzzle.targetId);

    for (const node of puzzle.nodes) {
      expect(Object.keys(node).sort()).toEqual(NODE_KEYS);
      expect(node.id).toMatch(/^\d+$/);
      expect(typeof node.name).toBe("string");
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.x).toBeLessThanOrEqual(1000);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeLessThanOrEqual(700);
    }

    for (const edge of puzzle.edges) {
      expect(Object.keys(edge).sort()).toEqual(["from", "synapses", "to"]);
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
      expect(edge.from).not.toBe(edge.to);
      expect(edge.synapses).toBeGreaterThanOrEqual(10);
    }

    // Server-side scoring data and the solution never leave the database
    // until (and unless) an attempt is locked.
    expect(JSON.stringify(data).toLowerCase()).not.toContain("optimal");
  });

  it("reuses the existing session on reload", async () => {
    const guest = await guestClient();
    const res = await api("/api/today", { cookie: guest.cookie });
    expect(res.status).toBe(200);
    expect(setCookies(res)).toEqual([]);
    const data = await res.json();
    expect(data.player.id).toBe(guest.player.id);
    expect(data.attempt).toBeNull();

    const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first();
    const players = await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first();
    expect(sessions.n).toBe(1);
    expect(players.n).toBe(1);
  });

  it("replaces an unknown session cookie with a fresh guest", async () => {
    const res = await api("/api/today", { cookie: "st_session=not-a-real-token" });
    expect(res.status).toBe(200);
    const cookie = sessionCookie(res);
    expect(cookie).toBeTruthy();
    const data = await res.json();
    expect(data.player.id).toMatch(/^pl_/);
    expect(data.player.isAnonymous).toBe(true);

    const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first();
    expect(sessions.n).toBe(1);
  });
});

describe("POST /api/today/submit", () => {
  it("requires a session", async () => {
    const { res, data } = await json("/api/today/submit", {
      method: "POST",
      body: { path: ["a", "b"] },
    });
    expect(res.status).toBe(401);
    expect(data).toMatchObject({
      ok: false,
      error: { code: "session_required" },
    });
  });

  it("validates the request body before touching the board", async () => {
    const guest = await guestClient();
    const longPath = Array.from({ length: 13 }, (_, i) => `n${i}`);

    const cases = [
      { body: "{not json", code: "invalid_body" },
      { body: {}, code: "invalid_body" },
      { body: { path: "nope" }, code: "invalid_body" },
      { body: { path: [guest.puzzle.startId] }, code: "invalid_body" },
      { body: { path: [1, 2] }, code: "invalid_body" },
      { body: { path: [guest.puzzle.startId, "  "] }, code: "invalid_body" },
      { body: { path: longPath }, code: "invalid_body" },
    ];

    for (const testCase of cases) {
      const { res, data } = await json("/api/today/submit", {
        method: "POST",
        cookie: guest.cookie,
        body: testCase.body,
      });
      expect(res.status, JSON.stringify(testCase.body)).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe(testCase.code);
    }

    const attempts = await env.DB.prepare("SELECT COUNT(*) AS n FROM attempts").first();
    expect(attempts.n).toBe(0);
  });

  it("rejects trails that break the board rules", async () => {
    const guest = await guestClient();
    const puzzle = guest.puzzle;
    const middle = puzzle.nodes
      .map((node) => node.id)
      .filter((id) => id !== puzzle.startId && id !== puzzle.targetId);
    const other = middle[0];

    const startNeighbors = new Set(
      puzzle.edges.filter((edge) => edge.from === puzzle.startId).map((edge) => edge.to),
    );
    const targetPredecessors = new Set(
      puzzle.edges.filter((edge) => edge.to === puzzle.targetId).map((edge) => edge.from),
    );
    const gap = middle.find(
      (id) => !startNeighbors.has(id) || !targetPredecessors.has(id),
    );
    expect(gap).toBeTruthy();

    const tooMany = [
      puzzle.startId,
      ...middle.slice(0, puzzle.maxHops),
      puzzle.targetId,
    ];
    expect(tooMany.length - 1).toBe(puzzle.maxHops + 1);

    const cases = [
      { path: [other, puzzle.targetId], code: "wrong_start" },
      { path: [puzzle.startId, other], code: "wrong_target" },
      { path: [puzzle.startId, puzzle.startId, puzzle.targetId], code: "repeated_neuron" },
      { path: [puzzle.startId, "1", puzzle.targetId], code: "outside_board" },
      { path: [puzzle.startId, gap, puzzle.targetId], code: "not_connected" },
      { path: tooMany, code: "too_many_hops" },
    ];

    for (const testCase of cases) {
      const { res, data } = await submitTrail(guest.cookie, testCase.path);
      expect(res.status, testCase.code).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe(testCase.code);
      expect(data.error.message.length).toBeGreaterThan(5);
    }

    const attempts = await env.DB.prepare("SELECT COUNT(*) AS n FROM attempts").first();
    expect(attempts.n).toBe(0);
  });

  it("locks the first valid trail and reveals the board maximum", async () => {
    const guest = await guestClient();
    const puzzle = guest.puzzle;
    const best = bestTrail(puzzle);
    expect(best).not.toBeNull();
    expect(best.hops).toBeLessThanOrEqual(puzzle.maxHops);

    // The board's stored optimum matches what the graph actually allows.
    const pool = await env.DB.prepare(
      "SELECT optimal_strength, optimal_hops, max_hops FROM puzzle_pool WHERE slot = ?",
    )
      .bind(puzzle.slot)
      .first();
    expect(best.strength).toBe(pool.optimal_strength);
    expect(best.hops).toBe(pool.optimal_hops);
    expect(pool.max_hops).toBe(puzzle.maxHops);

    const res = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: { path: best.path, strength: 999_999, hops: 1 },
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.attempt.id).toMatch(/^at_/);
    expect(data.attempt).toMatchObject({
      day: guest.day,
      slot: puzzle.slot,
      path: best.path,
      strength: best.strength,
      hops: best.hops,
      rank: 1,
      totalPlayers: 1,
      optimalStrength: best.strength,
      optimalHops: best.hops,
      matchedOptimal: true,
    });
    expect(new Date(data.attempt.createdAt).toISOString()).toBe(data.attempt.createdAt);

    const row = await env.DB.prepare("SELECT * FROM attempts").first();
    expect(row).toMatchObject({
      day: guest.day,
      slot: puzzle.slot,
      player_id: guest.player.id,
      strength: best.strength,
      hops: best.hops,
    });
    expect(JSON.parse(row.path_json)).toEqual(best.path);

    // Reloading shows the locked official attempt with the revealed optimum.
    const after = await json("/api/today", { cookie: guest.cookie });
    expect(after.res.status).toBe(200);
    expect(after.data.player.id).toBe(guest.player.id);
    expect(after.data.attempt).toMatchObject({
      id: data.attempt.id,
      path: best.path,
      strength: best.strength,
      hops: best.hops,
      rank: 1,
      totalPlayers: 1,
      optimalStrength: best.strength,
      optimalHops: best.hops,
      matchedOptimal: true,
    });
  });

  it("keeps only the first official trail per player per day", async () => {
    const guest = await guestClient();
    const puzzle = guest.puzzle;
    const shortest = shortestTrail(puzzle);
    const best = bestTrail(puzzle);
    expect(shortest).not.toBeNull();
    expect(best).not.toBeNull();

    const shortestStrength = trailStrength(puzzle, shortest);
    expect(shortestStrength).toBeGreaterThan(0);
    expect(shortestStrength).toBeLessThan(best.strength);

    // Client-supplied score fields are ignored: the server scores the path.
    const first = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: { path: shortest, strength: 999_999, hops: 1 },
    });
    expect(first.status).toBe(201);
    const firstData = await first.json();
    expect(firstData.attempt).toMatchObject({
      path: shortest,
      strength: shortestStrength,
      hops: shortest.length - 1,
      rank: 1,
      totalPlayers: 1,
      optimalStrength: best.strength,
      optimalHops: best.hops,
      matchedOptimal: false,
    });

    const second = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: { path: best.path },
    });
    expect(second.status).toBe(409);
    const secondData = await second.json();
    expect(secondData.ok).toBe(false);
    expect(secondData.error.code).toBe("already_submitted");
    expect(secondData.attempt).toMatchObject({
      id: firstData.attempt.id,
      path: shortest,
      strength: shortestStrength,
      hops: shortest.length - 1,
      rank: 1,
      totalPlayers: 1,
      matchedOptimal: false,
    });

    // Repeating the same path is equally locked.
    const third = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: { path: shortest },
    });
    expect(third.status).toBe(409);

    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM attempts").first();
    expect(rows.n).toBe(1);

    // Another player still has their own official run.
    const other = await guestClient();
    const otherBest = bestTrail(other.puzzle);
    const otherSubmit = await submitTrail(other.cookie, otherBest.path);
    expect(otherSubmit.res.status).toBe(201);
    expect(otherSubmit.data.attempt).toMatchObject({
      rank: 1,
      totalPlayers: 2,
      matchedOptimal: true,
    });

    // The first player's reloaded result now reflects the shared leaderboard.
    const after = await json("/api/today", { cookie: guest.cookie });
    expect(after.data.attempt).toMatchObject({
      id: firstData.attempt.id,
      rank: 2,
      totalPlayers: 2,
    });
  });
});
