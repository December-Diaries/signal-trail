import { Hono } from "hono";
import { z } from "zod";
import { attemptResult } from "../lib/attempts.js";
import { loadPuzzleBoard, publicPuzzle } from "../lib/board.js";
import { randomId } from "../lib/crypto.js";
import { edgeKey, slotForDayNumber, validateTrail } from "../lib/game.js";
import { clientBucketKey, consumeRateLimit } from "../lib/rate-limit.js";
import {
  createPlayer,
  publicPlayer,
  readSession,
  startSession,
} from "../lib/session.js";
import {
  dayDifference,
  nextResetIso,
  toDayString,
} from "../lib/time.js";

export const todayRoutes = new Hono();

const submitSchema = z.object({
  path: z
    .array(z.string().trim().min(1).max(32))
    .min(2)
    .max(12),
});

async function todayContext(db, env, now = new Date()) {
  const epoch = env.PUZZLE_EPOCH || "2026-01-01";
  const day = toDayString(now);
  const dayNumber = dayDifference(day, epoch);
  const countRow = await db
    .prepare("SELECT COUNT(*) AS n FROM puzzle_pool")
    .first();
  const puzzleCount = Number(countRow?.n ?? 0);
  return {
    epoch,
    day,
    dayNumber,
    puzzleNumber: dayNumber + 1,
    puzzleCount,
    nextResetAt: nextResetIso(day),
  };
}

async function resolveSession(c, db) {
  const existing = await readSession(c, db);
  if (existing) return { session: existing, rateLimited: null };

  const bucket = await clientBucketKey(c, "session");
  const limited = await consumeRateLimit(db, bucket, {
    limit: 40,
    windowSeconds: 3600,
  });
  if (!limited.allowed) return { session: null, rateLimited: limited };

  const player = await createPlayer(db);
  const tokenHash = await startSession(c, db, player.id);
  return { session: { tokenHash, player }, rateLimited: null };
}

function rateLimitedResponse(c, limited) {
  c.header("Retry-After", String(limited.retryAfterSeconds));
  return c.json(
    {
      ok: false,
      error: {
        code: "rate_limited",
        message: "Too many requests from this network. Please try again later.",
      },
    },
    429,
  );
}

todayRoutes.get("/api/today", async (c) => {
  const db = c.env.DB;
  const info = await todayContext(db, c.env);

  if (!info.puzzleCount) {
    return c.json(
      {
        ok: false,
        error: {
          code: "no_puzzles",
          message: "No puzzle circuits have been loaded yet.",
        },
      },
      503,
    );
  }

  const slot = slotForDayNumber(info.dayNumber, info.puzzleCount);
  const board = await loadPuzzleBoard(db, slot);
  if (!board.puzzle) {
    return c.json(
      {
        ok: false,
        error: { code: "no_puzzle", message: "Today's circuit is missing." },
      },
      503,
    );
  }

  const { session, rateLimited } = await resolveSession(c, db);
  if (rateLimited) return rateLimitedResponse(c, rateLimited);

  let attempt = null;
  const attemptRow = await db
    .prepare("SELECT * FROM attempts WHERE day = ? AND player_id = ?")
    .bind(info.day, session.player.id)
    .first();
  if (attemptRow) {
    attempt = await attemptResult(db, info.day, attemptRow, board.puzzle);
  }

  return c.json({
    ok: true,
    day: info.day,
    dayNumber: info.dayNumber,
    puzzleNumber: info.puzzleNumber,
    epoch: info.epoch,
    nextResetAt: info.nextResetAt,
    serverTime: new Date().toISOString(),
    puzzle: publicPuzzle(board),
    player: publicPlayer(session.player),
    attempt,
  });
});

todayRoutes.post("/api/today/submit", async (c) => {
  const db = c.env.DB;

  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      {
        ok: false,
        error: { code: "invalid_body", message: "Request body must be JSON." },
      },
      400,
    );
  }

  const parsed = submitSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        error: {
          code: "invalid_body",
          message: "Send a path containing 2 to 12 neuron IDs.",
        },
      },
      400,
    );
  }

  const session = await readSession(c, db);
  if (!session) {
    return c.json(
      {
        ok: false,
        error: {
          code: "session_required",
          message: "Reload the page to start a new session before sending.",
        },
      },
      401,
    );
  }

  const bucket = await clientBucketKey(c, "submit");
  const limited = await consumeRateLimit(db, bucket, {
    limit: 20,
    windowSeconds: 600,
  });
  if (!limited.allowed) return rateLimitedResponse(c, limited);

  const info = await todayContext(db, c.env);
  if (!info.puzzleCount) {
    return c.json(
      {
        ok: false,
        error: { code: "no_puzzles", message: "No puzzle circuits are loaded." },
      },
      503,
    );
  }

  const slot = slotForDayNumber(info.dayNumber, info.puzzleCount);
  const board = await loadPuzzleBoard(db, slot);
  if (!board.puzzle) {
    return c.json(
      {
        ok: false,
        error: { code: "no_puzzle", message: "Today's circuit is missing." },
      },
      503,
    );
  }

  const nodeIds = new Set(board.nodes.map((node) => node.id));
  const edgeWeights = new Map(
    board.edges.map((edge) => [
      edgeKey(edge.pre_id, edge.post_id),
      edge.synapses,
    ]),
  );

  const scored = validateTrail({
    path: parsed.data.path,
    startId: board.puzzle.start_id,
    targetId: board.puzzle.target_id,
    maxHops: board.puzzle.max_hops,
    nodeIds,
    edgeWeights,
  });

  if (!scored.ok) {
    return c.json(
      {
        ok: false,
        error: { code: scored.code, message: scored.message },
      },
      400,
    );
  }

  const attemptId = randomId("at_", 12);
  const nowIso = new Date().toISOString();
  const pathJson = JSON.stringify(parsed.data.path);

  const insert = await db
    .prepare(
      `INSERT INTO attempts
         (id, day, slot, player_id, path_json, strength, hops, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, player_id) DO NOTHING`,
    )
    .bind(
      attemptId,
      info.day,
      slot,
      session.player.id,
      pathJson,
      scored.strength,
      scored.hops,
      nowIso,
    )
    .run();

  if (Number(insert.meta?.changes ?? 0) === 0) {
    const existing = await db
      .prepare("SELECT * FROM attempts WHERE day = ? AND player_id = ?")
      .bind(info.day, session.player.id)
      .first();

    const attempt = existing
      ? await attemptResult(db, info.day, existing, board.puzzle)
      : null;

    return c.json(
      {
        ok: false,
        error: {
          code: "already_submitted",
          message: "You already sent today's official signal. Practice is still open.",
        },
        attempt,
      },
      409,
    );
  }

  const attempt = await attemptResult(
    db,
    info.day,
    {
      id: attemptId,
      day: info.day,
      slot,
      player_id: session.player.id,
      path_json: pathJson,
      strength: scored.strength,
      hops: scored.hops,
      created_at: nowIso,
    },
    board.puzzle,
  );

  return c.json({ ok: true, attempt }, 201);
});
