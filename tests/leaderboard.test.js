import { beforeEach, describe, expect, it } from "vitest";
import {
  PUZZLE_COUNT,
  addDays,
  bestTrail,
  daysSinceEpoch,
  devClient,
  env,
  guestClient,
  json,
  resetState,
  secondTrail,
  sessionFor,
  submitTrail,
  utcToday,
  worstTrail,
} from "./helpers.js";

beforeEach(resetState);

const ENTRY_KEYS = [
  "avatarUrl",
  "createdAt",
  "hops",
  "isGuest",
  "isYou",
  "login",
  "rank",
  "strength",
];

function slotFor(day) {
  const dayNumber = daysSinceEpoch(day);
  return ((dayNumber % PUZZLE_COUNT) + PUZZLE_COUNT) % PUZZLE_COUNT;
}

describe("GET /api/leaderboard", () => {
  it("orders today's official attempts and flags the caller", async () => {
    const first = await guestClient();
    const puzzle = first.puzzle;
    const best = bestTrail(puzzle);
    const second = secondTrail(puzzle);
    const worst = worstTrail(puzzle);
    expect(best).not.toBeNull();
    expect(second).not.toBeNull();
    expect(worst).not.toBeNull();
    expect(best.strength).toBeGreaterThan(second.strength);
    expect(second.strength).toBeGreaterThan(worst.strength);

    const firstSubmit = await submitTrail(first.cookie, best.path);
    expect(firstSubmit.res.status).toBe(201);
    expect(firstSubmit.data.attempt).toMatchObject({ rank: 1, totalPlayers: 1 });

    const secondClient = await guestClient();
    expect(secondClient.puzzle.slot).toBe(puzzle.slot);
    const secondSubmit = await submitTrail(secondClient.cookie, second.path);
    expect(secondSubmit.res.status).toBe(201);
    expect(secondSubmit.data.attempt).toMatchObject({ rank: 2, totalPlayers: 2 });

    const alice = await devClient("alice");
    const thirdSubmit = await submitTrail(alice.cookie, worst.path);
    expect(thirdSubmit.res.status).toBe(201);
    expect(thirdSubmit.data.attempt).toMatchObject({ rank: 3, totalPlayers: 3 });

    const today = utcToday();

    // Anonymous viewer: ranking and flags, no personal entry.
    const anon = await json("/api/leaderboard");
    expect(anon.res.status).toBe(200);
    expect(anon.res.headers.get("cache-control")).toBe("no-store");
    expect(anon.data).toMatchObject({ ok: true, day: today, totalPlayers: 3, you: null });
    expect(anon.data.entries).toHaveLength(3);
    expect(
      anon.data.entries.map((entry) => [
        entry.rank,
        entry.strength,
        entry.hops,
        entry.login,
        entry.isGuest,
        entry.isYou,
      ]),
    ).toEqual([
      [1, best.strength, best.hops, null, true, false],
      [2, second.strength, second.hops, null, true, false],
      [3, worst.strength, worst.hops, "alice", false, false],
    ]);
    for (const entry of anon.data.entries) {
      expect(Object.keys(entry).sort()).toEqual(ENTRY_KEYS);
      expect(entry.avatarUrl).toBeNull();
      expect(new Date(entry.createdAt).toISOString()).toBe(entry.createdAt);
    }
    // Trails and player IDs stay private.
    expect(JSON.stringify(anon.data)).not.toContain("path");
    expect(JSON.stringify(anon.data)).not.toContain("player");

    // Player 1 sees their own row and attempt summary.
    const mine = await json("/api/leaderboard", { cookie: first.cookie });
    expect(mine.data.entries[0]).toMatchObject({ rank: 1, isYou: true });
    expect(mine.data.entries.slice(1).every((entry) => !entry.isYou)).toBe(true);
    expect(mine.data.you).toMatchObject({
      id: firstSubmit.data.attempt.id,
      day: today,
      slot: puzzle.slot,
      path: best.path,
      strength: best.strength,
      hops: best.hops,
      rank: 1,
      totalPlayers: 3,
      matchedOptimal: true,
      optimalStrength: best.strength,
      optimalHops: best.hops,
    });

    // A smaller page still reports the full field and the caller's real rank.
    const aliceBoard = await json("/api/leaderboard?limit=1", { cookie: alice.cookie });
    expect(aliceBoard.data.entries).toHaveLength(1);
    expect(aliceBoard.data.entries[0]).toMatchObject({
      rank: 1,
      strength: best.strength,
      isYou: false,
    });
    expect(aliceBoard.data.totalPlayers).toBe(3);
    expect(aliceBoard.data.you).toMatchObject({
      id: thirdSubmit.data.attempt.id,
      rank: 3,
      totalPlayers: 3,
      strength: worst.strength,
      hops: worst.hops,
      optimalStrength: best.strength,
      optimalHops: best.hops,
      matchedOptimal: false,
    });

    // Explicit day=today matches the default view.
    const explicit = await json(`/api/leaderboard?day=${today}`);
    expect(explicit.data).toEqual(anon.data);
  });

  it("breaks ties by fewer hops, then earlier finish, then attempt id", async () => {
    const today = utcToday();
    const slot = slotFor(today);
    const rows = [
      { id: "at_a", login: "p-a", strength: 50, hops: 3, at: "2026-01-01T10:00:00.002Z" },
      { id: "at_b", login: "p-b", strength: 50, hops: 3, at: "2026-01-01T10:00:00.001Z" },
      { id: "at_c", login: "p-c", strength: 50, hops: 3, at: "2026-01-01T10:00:00.001Z" },
      { id: "at_d", login: "p-d", strength: 50, hops: 2, at: "2026-01-01T10:00:00.500Z" },
      { id: "at_e", login: "p-e", strength: 40, hops: 1, at: "2026-01-01T09:00:00.000Z" },
      { id: "at_f", login: "p-f", strength: 60, hops: 6, at: "2026-01-01T11:00:00.000Z" },
    ];

    for (const row of rows) {
      const playerId = `pl_${row.login}`;
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO players (id, github_id, github_login, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ).bind(playerId, `test-${row.login}`, row.login, row.at, row.at),
        env.DB.prepare(
          `INSERT INTO attempts (id, day, slot, player_id, path_json, strength, hops, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          row.id,
          today,
          slot,
          playerId,
          JSON.stringify(["x", "y"]),
          row.strength,
          row.hops,
          row.at,
        ),
      ]);
    }

    const board = await json("/api/leaderboard");
    expect(board.res.status).toBe(200);
    expect(board.data.totalPlayers).toBe(6);
    expect(board.data.entries.map((entry) => entry.login)).toEqual([
      "p-f",
      "p-d",
      "p-b",
      "p-c",
      "p-a",
      "p-e",
    ]);
    expect(board.data.entries.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5, 6]);

    // The caller's own rank uses the same tie-break rules.
    const cookie = await sessionFor("pl_p-b");
    const mine = await json("/api/leaderboard", { cookie });
    expect(mine.data.entries.map((entry) => entry.login)).toEqual([
      "p-f",
      "p-d",
      "p-b",
      "p-c",
      "p-a",
      "p-e",
    ]);
    expect(mine.data.entries[2]).toMatchObject({ rank: 3, login: "p-b", isYou: true });
    expect(mine.data.you).toMatchObject({
      id: "at_b",
      path: ["x", "y"],
      strength: 50,
      hops: 3,
      rank: 3,
      totalPlayers: 6,
    });
  });

  it("validates day and limit parameters", async () => {
    const today = utcToday();

    for (const badDay of ["2026-02-30", "not-a-day", "2026-1-1", addDays(today, 1)]) {
      const { res, data } = await json(`/api/leaderboard?day=${encodeURIComponent(badDay)}`);
      expect(res.status, badDay).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("invalid_day");
    }

    for (const badLimit of ["0", "101", "-1", "abc", "1.5", ""]) {
      const { res, data } = await json(`/api/leaderboard?limit=${badLimit}`);
      expect(res.status, badLimit).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("invalid_limit");
    }

    const past = await json("/api/leaderboard?day=2024-06-01&limit=100");
    expect(past.res.status).toBe(200);
    expect(past.data).toMatchObject({
      ok: true,
      day: "2024-06-01",
      totalPlayers: 0,
      entries: [],
      you: null,
    });

    const explicit = await json(`/api/leaderboard?day=${today}`);
    expect(explicit.res.status).toBe(200);
    expect(explicit.data.day).toBe(today);

    const blankDay = await json("/api/leaderboard?day=");
    expect(blankDay.res.status).toBe(200);
    expect(blankDay.data.day).toBe(today);
  });

  it("keeps each UTC day's board separate", async () => {
    const today = utcToday();
    const yesterday = addDays(today, -1);
    const playerId = "pl_yesterday";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO players (id, github_id, github_login, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(playerId, "test-yesterday", "yesterday-player", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"),
      env.DB.prepare(
        `INSERT INTO attempts (id, day, slot, player_id, path_json, strength, hops, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        "at_yesterday",
        yesterday,
        slotFor(yesterday),
        playerId,
        JSON.stringify(["x", "y"]),
        77,
        2,
        "2026-01-01T09:00:00.000Z",
      ),
    ]);

    const earlier = await json(`/api/leaderboard?day=${yesterday}`);
    expect(earlier.res.status).toBe(200);
    expect(earlier.data.entries).toHaveLength(1);
    expect(earlier.data.entries[0]).toMatchObject({
      rank: 1,
      strength: 77,
      hops: 2,
      login: "yesterday-player",
      isGuest: false,
    });
    expect(earlier.data.you).toBeNull();

    const current = await json("/api/leaderboard");
    expect(current.data.day).toBe(today);
    expect(current.data.totalPlayers).toBe(0);
    expect(current.data.entries).toEqual([]);
  });
});
