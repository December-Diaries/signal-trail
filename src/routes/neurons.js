import { Hono } from "hono";
import { publicNeuron, publicNeuronSummary } from "../lib/serialize.js";

export const neuronRoutes = new Hono();

const ID_PATTERN = /^\d{1,25}$/;

function publicConnection(row) {
  return {
    id: row.id,
    name: row.name,
    synapses: row.synapses,
    cellType: row.cell_type ?? null,
    superclass: row.superclass ?? null,
    cellClass: row.cell_class ?? null,
    side: row.side ?? null,
  };
}

neuronRoutes.get("/api/neurons", async (c) => {
  const db = c.env.DB;
  const rawQuery = (c.req.query("q") || "").trim();
  if (rawQuery.length > 60) {
    return c.json(
      {
        ok: false,
        error: {
          code: "query_too_long",
          message: "Keep search queries to 60 characters or fewer.",
        },
      },
      400,
    );
  }

  let limit = 12;
  if (c.req.query("limit") !== undefined) {
    const parsedLimit = Number(c.req.query("limit"));
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      return c.json(
        {
          ok: false,
          error: {
            code: "invalid_limit",
            message: "limit must be an integer between 1 and 50.",
          },
        },
        400,
      );
    }
    limit = parsedLimit;
  }

  let rows;
  if (!rawQuery) {
    const result = await db
      .prepare(
        `SELECT id, name, cell_type, superclass, cell_class, side,
                neurotransmitter, in_degree, out_degree,
                (in_synapses + out_synapses) AS total_synapses
         FROM neurons
         ORDER BY total_synapses DESC, id ASC
         LIMIT ?`,
      )
      .bind(limit)
      .all();
    rows = result.results ?? [];
  } else {
    // Contains/prefix matching uses instr() and substr() rather than LIKE:
    // wildcards stay literal without escaping, and D1's short LIKE pattern
    // limit never applies. SQLite's lower() covers the ASCII annotations.
    const needle = rawQuery.toLowerCase();
    const needleLength = needle.length;
    const result = await db
      .prepare(
        `SELECT id, name, cell_type, superclass, cell_class, side,
                neurotransmitter, in_degree, out_degree,
                (in_synapses + out_synapses) AS total_synapses
         FROM neurons
         WHERE instr(lower(id), ?) > 0
            OR instr(lower(name), ?) > 0
            OR instr(lower(cell_type), ?) > 0
            OR instr(lower(superclass), ?) > 0
            OR instr(lower(cell_class), ?) > 0
            OR instr(lower(cell_subclass), ?) > 0
            OR instr(lower(neurotransmitter), ?) > 0
         ORDER BY
           CASE
             WHEN id = ? THEN 0
             WHEN substr(lower(id), 1, ?) = ? THEN 1
             WHEN substr(lower(name), 1, ?) = ? THEN 2
             ELSE 3
           END,
           total_synapses DESC,
           id ASC
         LIMIT ?`,
      )
      .bind(
        needle,
        needle,
        needle,
        needle,
        needle,
        needle,
        needle,
        rawQuery,
        needleLength,
        needle,
        needleLength,
        needle,
        limit,
      )
      .all();
    rows = result.results ?? [];
  }

  return c.json({
    ok: true,
    query: rawQuery,
    neurons: rows.map(publicNeuronSummary),
  });
});

neuronRoutes.get("/api/neurons/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");

  if (!ID_PATTERN.test(id)) {
    return c.json(
      {
        ok: false,
        error: {
          code: "invalid_id",
          message: "Neuron IDs are numeric FlyWire root IDs.",
        },
      },
      400,
    );
  }

  const neuron = await db.prepare("SELECT * FROM neurons WHERE id = ?").bind(id).first();
  if (!neuron) {
    return c.json(
      {
        ok: false,
        error: { code: "not_found", message: "That neuron is not in the curated circuit." },
      },
      404,
    );
  }

  const [outgoingResult, incomingResult] = await Promise.all([
    db
      .prepare(
        `SELECT n.id, n.name, n.cell_type, n.superclass, n.cell_class, n.side,
                c.synapses
         FROM connections c
         JOIN neurons n ON n.id = c.post_id
         WHERE c.pre_id = ?
         ORDER BY c.synapses DESC, n.name ASC, n.id ASC
         LIMIT 12`,
      )
      .bind(id)
      .all(),
    db
      .prepare(
        `SELECT n.id, n.name, n.cell_type, n.superclass, n.cell_class, n.side,
                c.synapses
         FROM connections c
         JOIN neurons n ON n.id = c.pre_id
         WHERE c.post_id = ?
         ORDER BY c.synapses DESC, n.name ASC, n.id ASC
         LIMIT 12`,
      )
      .bind(id)
      .all(),
  ]);

  return c.json({
    ok: true,
    neuron: publicNeuron(neuron),
    outgoing: (outgoingResult.results ?? []).map(publicConnection),
    incoming: (incomingResult.results ?? []).map(publicConnection),
  });
});
