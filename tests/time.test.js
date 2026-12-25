import { describe, expect, it } from "vitest";
import { addDays, dayDifference, epochDay, nextResetIso, parseDay, puzzleNumber, toDayString } from "../src/lib/time.js";
import { slotForDayNumber } from "../src/lib/game.js";

describe("time helpers", () => {
  it("parses valid UTC days", () => {
    expect(parseDay("2026-01-01")).toBeInstanceOf(Date);
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("not-a-day")).toBeNull();
  });

  it("computes day differences from the epoch", () => {
    expect(dayDifference("2026-01-01", "2026-01-01")).toBe(0);
    expect(dayDifference("2026-01-02", "2026-01-01")).toBe(1);
    expect(dayDifference("2025-12-31", "2026-01-01")).toBe(-1);
    expect(() => dayDifference("bad", "2026-01-01")).toThrow();
  });

  it("round-trips epoch day arithmetic", () => {
    expect(epochDay("2026-01-01", 5)).toBe("2026-01-06");
    expect(addDays("2026-01-01", 7)).toBe("2026-01-08");
    expect(puzzleNumber("2026-01-01", "2026-01-01")).toBe(1);
  });

  it("computes the next UTC reset", () => {
    expect(nextResetIso("2026-01-01")).toBe("2026-01-02T00:00:00.000Z");
  });

  it("maps day numbers to puzzle slots with positive modulo", () => {
    expect(slotForDayNumber(0, 14)).toBe(0);
    expect(slotForDayNumber(13, 14)).toBe(13);
    expect(slotForDayNumber(14, 14)).toBe(0);
    expect(slotForDayNumber(-1, 14)).toBe(13);
    expect(slotForDayNumber(358, 14)).toBe(8);
    expect(slotForDayNumber(0, 0)).toBeNull();
  });
});
