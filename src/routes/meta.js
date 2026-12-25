import { Hono } from "hono";
import { toDayString } from "../lib/time.js";

export const metaRoutes = new Hono();

metaRoutes.get("/api/health", async (c) => {
  const db = c.env.DB;
  const row = await db.prepare("SELECT 1 AS ok").first();
  return c.json({
    ok: row?.ok === 1,
    service: "signal-trail",
    day: toDayString(new Date()),
    time: new Date().toISOString(),
  });
});

metaRoutes.get("/api/config", (c) => {
  const githubAuthEnabled = Boolean(
    c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET && c.env.PUBLIC_ORIGIN,
  );
  const devLoginEnabled =
    c.env.ALLOW_DEV_LOGIN === "true" && c.env.APP_ENV !== "production";
  return c.json({
    ok: true,
    githubAuthEnabled,
    devLoginEnabled,
    epoch: c.env.PUZZLE_EPOCH || "2026-01-01",
    attribution: {
      dataset: "FlyWire FAFB v783",
      license: "CC BY 4.0",
      url: "https://zenodo.org/records/10676866",
      paper: "https://www.nature.com/articles/s41586-024-07558-y",
    },
  });
});
