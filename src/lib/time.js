const DAY_MS = 86_400_000;

export function toDayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function parseDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return toDayString(new Date(ms)) === day ? new Date(ms) : null;
}

export function dayDifference(day, epoch) {
  const dayMs = Date.parse(`${day}T00:00:00.000Z`);
  const epochMs = Date.parse(`${epoch}T00:00:00.000Z`);
  if (!Number.isFinite(dayMs) || !Number.isFinite(epochMs)) {
    throw new Error("Invalid day or epoch");
  }
  return Math.floor((dayMs - epochMs) / DAY_MS);
}

export function epochDay(epoch, dayNumber) {
  return toDayString(new Date(Date.parse(`${epoch}T00:00:00.000Z`) + dayNumber * DAY_MS));
}

export function nextResetIso(day) {
  const start = Date.parse(`${day}T00:00:00.000Z`);
  return new Date(start + DAY_MS).toISOString();
}

export function puzzleNumber(day, epoch) {
  return dayDifference(day, epoch) + 1;
}

export function addDays(day, delta) {
  return epochDay(day, delta);
}
