export async function attemptRank(db, day, attempt) {
  const [rankRow, totalRow] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) + 1 AS rank
         FROM attempts
         WHERE day = ?
           AND (
             strength > ?
             OR (strength = ? AND hops < ?)
             OR (
               strength = ? AND hops = ?
               AND (created_at < ? OR (created_at = ? AND id < ?))
             )
           )`,
      )
      .bind(
        day,
        attempt.strength,
        attempt.strength,
        attempt.hops,
        attempt.strength,
        attempt.hops,
        attempt.created_at,
        attempt.created_at,
        attempt.id,
      )
      .first(),
    db.prepare("SELECT COUNT(*) AS total FROM attempts WHERE day = ?").bind(day).first(),
  ]);

  return {
    rank: Number(rankRow?.rank ?? 1),
    totalPlayers: Number(totalRow?.total ?? 0),
  };
}

export async function attemptResult(db, day, attemptRow, puzzle) {
  const { rank, totalPlayers } = await attemptRank(db, day, attemptRow);
  let path = [];
  try {
    path = JSON.parse(attemptRow.path_json);
  } catch {
    path = [];
  }
  return {
    id: attemptRow.id,
    day,
    slot: attemptRow.slot,
    path,
    strength: attemptRow.strength,
    hops: attemptRow.hops,
    createdAt: attemptRow.created_at,
    rank,
    totalPlayers,
    optimalStrength: puzzle.optimal_strength,
    optimalHops: puzzle.optimal_hops,
    matchedOptimal: attemptRow.strength === puzzle.optimal_strength,
  };
}
