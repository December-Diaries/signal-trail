export function edgeKey(preId, postId) {
  return `${preId}>${postId}`;
}

export function scorePath(path, edgeWeights) {
  if (!Array.isArray(path) || path.length < 2) {
    return { ok: false, code: "path_too_short", message: "A trail needs at least two neurons." };
  }
  let strength = Number.POSITIVE_INFINITY;
  for (let i = 0; i < path.length - 1; i += 1) {
    const weight = edgeWeights.get(edgeKey(path[i], path[i + 1]));
    if (!weight) {
      return {
        ok: false,
        code: "not_connected",
        message: `There is no signal connection from ${path[i]} to ${path[i + 1]} on this board.`,
      };
    }
    strength = Math.min(strength, weight);
  }
  return {
    ok: true,
    strength,
    hops: path.length - 1,
  };
}

export function validateTrail({ path, startId, targetId, maxHops, nodeIds, edgeWeights }) {
  if (!Array.isArray(path) || path.length < 2) {
    return { ok: false, code: "path_too_short", message: "A trail needs at least two neurons." };
  }
  if (path.length - 1 > maxHops) {
    return {
      ok: false,
      code: "too_many_hops",
      message: `This trail takes ${path.length - 1} hops; the limit is ${maxHops}.`,
    };
  }
  if (path.some((id) => typeof id !== "string")) {
    return { ok: false, code: "invalid_path", message: "The trail contains an invalid neuron ID." };
  }
  if (path[0] !== startId) {
    return { ok: false, code: "wrong_start", message: "The trail must begin at today's start neuron." };
  }
  if (path[path.length - 1] !== targetId) {
    return { ok: false, code: "wrong_target", message: "The trail must end at today's target neuron." };
  }
  if (new Set(path).size !== path.length) {
    return { ok: false, code: "repeated_neuron", message: "A trail cannot visit the same neuron twice." };
  }
  for (const id of path) {
    if (!nodeIds.has(id)) {
      return { ok: false, code: "outside_board", message: "That neuron is not on today's board." };
    }
  }
  const scored = scorePath(path, edgeWeights);
  if (!scored.ok) return scored;
  return { ok: true, strength: scored.strength, hops: scored.hops };
}

// Positive modulo, for dates before the puzzle epoch too.
export function slotForDayNumber(dayNumber, puzzleCount) {
  if (!puzzleCount) return null;
  return ((dayNumber % puzzleCount) + puzzleCount) % puzzleCount;
}
