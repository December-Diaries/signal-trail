import { Hono } from "hono";
import { attemptResult } from "../lib/attempts.js";
import { readSession } from "../lib/session.js";
import { parseDay, toDayString } from "../lib/time.js";

export const leaderboardRoutes = new Hono();

leaderboardRoutes.get("/api/leaderboard", async (c) => {
  const db = c.env.DB;
  const today = toDayString(new Date());
  const requestedDay = c.req.query("day") || today;

  const day = parseDay(requestedDay);
  if (!day || requestedDay > today) {
    return c.json(
      {
        ok: false,
        error: {
          code: "invalid_day",
          message: "Use a real UTC date on or before today (YYYY-MM-DD).",
        },
      },
      400,
    );
  }

  let limit = 25;
  if (c.req.query("limit") !== undefined) {
    const parsedLimit = Number(c.req.query("limit"));
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
      return c.json(
        {
          ok: false,
          error: {
            code: "invalid_limit",
            message: "limit must be an integer between 1 and 100.",
          },
        },
        400,
      );
    }
    limit = parsedLimit;
  }

  const session = await readSession(c, db);
  const ownId = session?.player.id ?? null;

  const [entriesResult, totalRow, attemptRow] = await Promise.all([
    db
      .prepare(
        `SELECT a.id, a.strength, a.hops, a.created_at, a.player_id,
                p.github_login, p.github_avatar_url
         FROM attempts a
         JOIN players p ON p.id = a.player_id
         WHERE a.day = ?
         ORDER BY a.strength DESC, a.hops ASC, a.created_at ASC, a.id ASC
         LIMIT ?`,
      )
      .bind(requestedDay, limit)
      .all(),
    db
      .prepare("SELECT COUNT(*) AS total FROM attempts WHERE day = ?")
      .bind(requestedDay)
      .first(),
    ownId
      ? db
          .prepare(
            `SELECT a.*, pp.optimal_strength, pp.optimal_hops
             FROM attempts a
             JOIN puzzle_pool pp ON pp.slot = a.slot
             WHERE a.day = ? AND a.player_id = ?`,
          )
          .bind(requestedDay, ownId)
          .first()
      : Promise.resolve(null),
  ]);

  const totalPlayers = Number(totalRow?.total ?? 0);

  const entries = (entriesResult.results ?? []).map((row, index) => ({
    rank: index + 1,
    strength: row.strength,
    hops: row.hops,
    createdAt: row.created_at,
    login: row.github_login ?? null,
    avatarUrl: row.github_avatar_url ?? null,
    isGuest: !row.github_login,
    isYou: Boolean(ownId && row.player_id === ownId),
  }));

  let you = null;
  if (attemptRow) {
    you = await attemptResult(db, requestedDay, attemptRow, {
      optimal_strength: attemptRow.optimal_strength,
      optimal_hops: attemptRow.optimal_hops,
    });
  }

  return c.json({
    ok: true,
    day: requestedDay,
    totalPlayers,
    entries,
    you,
  });
});
