import { describe, expect, it } from "vitest";
import { edgeKey, scorePath, slotForDayNumber, validateTrail } from "../src/lib/game.js";

const edges = new Map([
  [edgeKey("a", "b"), 10],
  [edgeKey("b", "c"), 50],
  [edgeKey("c", "d"), 30],
  [edgeKey("a", "d"), 20],
]);
const nodeIds = new Set(["a", "b", "c", "d"]);

describe("game scoring", () => {
  it("scores the weakest link", () => {
    expect(scorePath(["a", "b", "c", "d"], edges)).toEqual({ ok: true, strength: 10, hops: 3 });
    expect(scorePath(["a", "d"], edges)).toEqual({ ok: true, strength: 20, hops: 1 });
  });

  it("rejects missing edges and short paths", () => {
    expect(scorePath(["a", "c"], edges).ok).toBe(false);
    expect(scorePath(["a"], edges).ok).toBe(false);
    expect(scorePath([], edges).ok).toBe(false);
  });

  it("validates start, target, hop cap, repeats, and board membership", () => {
    const base = { startId: "a", targetId: "d", maxHops: 3, nodeIds, edgeWeights: edges };
    expect(validateTrail({ ...base, path: ["a", "b", "c", "d"] })).toMatchObject({ ok: true, strength: 10, hops: 3 });
    expect(validateTrail({ ...base, path: ["a", "d"] })).toMatchObject({ ok: true, strength: 20, hops: 1 });
    expect(validateTrail({ ...base, path: ["b", "c", "d"] }).code).toBe("wrong_start");
    expect(validateTrail({ ...base, path: ["a", "b", "c"] }).code).toBe("wrong_target");
    expect(validateTrail({ ...base, path: ["a", "b", "c", "d", "a"] }).code).toBe("too_many_hops");
    expect(validateTrail({ ...base, path: ["a", "b", "b", "d"] }).code).toBe("repeated_neuron");
    expect(validateTrail({ ...base, path: ["a", "x", "d"] }).code).toBe("outside_board");
    expect(validateTrail({ ...base, path: ["a", "c", "d"] }).code).toBe("not_connected");
  });

  it("positive-modulos puzzle slots", () => {
    expect(slotForDayNumber(-1, 3)).toBe(2);
    expect(slotForDayNumber(7, 3)).toBe(1);
  });
});
