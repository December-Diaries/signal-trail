import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { loadPuzzleBoard, publicPuzzle } from "../src/lib/board.js";
import {
  allTrails,
  bestTrail,
  json,
  shortestTrail,
  trailStrength,
} from "./helpers.js";

const SUMMARY_KEYS = [
  "cellClass",
  "cellType",
  "id",
  "inDegree",
  "name",
  "neurotransmitter",
  "outDegree",
  "side",
  "superclass",
  "totalSynapses",
];

const DETAIL_KEYS = [
  "cellClass",
  "cellSubclass",
  "cellType",
  "id",
  "inDegree",
  "inSynapses",
  "name",
  "neurotransmitter",
  "outDegree",
  "outSynapses",
  "role",
  "side",
  "superclass",
  "x",
  "y",
];

const CONNECTION_KEYS = [
  "cellClass",
  "cellType",
  "id",
  "name",
  "side",
  "superclass",
  "synapses",
];

function searchRank(neuron, query) {
  if (neuron.id === query) return 0;
  if (neuron.id.startsWith(query)) return 1;
  if (neuron.name.toLowerCase().startsWith(query.toLowerCase())) return 2;
  return 3;
}

function expectSearchOrder(neurons, query) {
  for (let i = 1; i < neurons.length; i += 1) {
    const previous = neurons[i - 1];
    const current = neurons[i];
    const previousRank = searchRank(previous, query);
    const currentRank = searchRank(current, query);
    expect(previousRank).toBeLessThanOrEqual(currentRank);
    if (previousRank === currentRank) {
      expect(previous.totalSynapses).toBeGreaterThanOrEqual(current.totalSynapses);
      if (previous.totalSynapses === current.totalSynapses) {
        expect(previous.id < current.id).toBe(true);
      }
    }
  }
}

function mapConnection(row) {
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

describe("GET /api/neurons", () => {
  it("lists the most connected neurons with default pagination", async () => {
    const { res, data } = await json("/api/neurons");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(data.ok).toBe(true);
    expect(data.query).toBe("");
    expect(data.neurons).toHaveLength(12);

    const dbTop = await env.DB.prepare(
      `SELECT id, name, cell_type, superclass, cell_class, side, neurotransmitter,
              in_degree, out_degree, (in_synapses + out_synapses) AS total
       FROM neurons
       ORDER BY total DESC, id ASC
       LIMIT 12`,
    ).all();
    expect(data.neurons.map((neuron) => neuron.id)).toEqual(
      dbTop.results.map((row) => row.id),
    );

    const totals = data.neurons.map((neuron) => neuron.totalSynapses);
    expect([...totals].sort((a, b) => b - a)).toEqual(totals);

    data.neurons.forEach((neuron, index) => {
      expect(Object.keys(neuron).sort()).toEqual(SUMMARY_KEYS);
      const row = dbTop.results[index];
      expect(neuron).toEqual({
        id: row.id,
        name: row.name,
        cellType: row.cell_type ?? null,
        superclass: row.superclass ?? null,
        cellClass: row.cell_class ?? null,
        side: row.side ?? null,
        neurotransmitter: row.neurotransmitter ?? null,
        inDegree: row.in_degree,
        outDegree: row.out_degree,
        totalSynapses: row.total,
      });
    });

    const five = await json("/api/neurons?limit=5");
    expect(five.data.neurons).toHaveLength(5);
    expect(five.data.neurons.map((neuron) => neuron.id)).toEqual(
      data.neurons.slice(0, 5).map((neuron) => neuron.id),
    );

    const fifty = await json("/api/neurons?limit=50");
    expect(fifty.data.neurons).toHaveLength(50);
    expect(fifty.data.neurons[0].totalSynapses).toBeGreaterThanOrEqual(
      fifty.data.neurons[49].totalSynapses,
    );
  });

  it("rejects invalid limits", async () => {
    for (const limit of ["0", "51", "-1", "abc", "1.5", "", "1e2"]) {
      const { res, data } = await json(`/api/neurons?limit=${limit}`);
      expect(res.status, limit).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("invalid_limit");
    }
  });

  it("searches by root ID and name, ranked by match quality then connectivity", async () => {
    const sample = await env.DB.prepare(
      "SELECT id, name FROM neurons ORDER BY (in_synapses + out_synapses) DESC LIMIT 1 OFFSET 25",
    ).first();

    // Exact root ID wins outright.
    const exact = await json(`/api/neurons?q=${sample.id}`);
    expect(exact.res.status).toBe(200);
    expect(exact.data.query).toBe(sample.id);
    expect(exact.data.neurons[0]).toMatchObject({ id: sample.id, name: sample.name });
    expectSearchOrder(exact.data.neurons, sample.id);

    // ID prefix matches rank above name matches.
    const prefix = await json(`/api/neurons?q=${sample.id.slice(0, 10)}&limit=25`);
    expect(prefix.res.status).toBe(200);
    expect(prefix.data.neurons.length).toBeGreaterThan(0);
    expect(prefix.data.neurons[0].id.startsWith(sample.id.slice(0, 10))).toBe(true);
    expectSearchOrder(prefix.data.neurons, sample.id.slice(0, 10));

    // Name search is trimmed and case-insensitive, and every hit really matches.
    const upper = await json("/api/neurons?q=%20AVLP%20");
    const lower = await json("/api/neurons?q=avlp");
    expect(upper.res.status).toBe(200);
    expect(upper.data.query).toBe("AVLP");
    expect(upper.data.neurons.length).toBeGreaterThan(0);
    expect(lower.data.neurons.map((neuron) => neuron.id)).toEqual(
      upper.data.neurons.map((neuron) => neuron.id),
    );
    expectSearchOrder(upper.data.neurons, "AVLP");

    for (const neuron of upper.data.neurons) {
      const row = await env.DB.prepare(
        `SELECT id, name, cell_type, superclass, cell_class, cell_subclass, neurotransmitter
         FROM neurons WHERE id = ?`,
      )
        .bind(neuron.id)
        .first();
      const haystack = [
        row.id,
        row.name,
        row.cell_type,
        row.superclass,
        row.cell_class,
        row.cell_subclass,
        row.neurotransmitter,
      ]
        .filter(Boolean)
        .join(" | ")
        .toLowerCase();
      expect(haystack).toContain("avlp");
    }

    const limited = await json("/api/neurons?q=AVLP&limit=3");
    expect(limited.data.neurons).toHaveLength(3);
  });

  it("treats LIKE wildcards as literal text", async () => {
    const percent = await json("/api/neurons?q=%25");
    expect(percent.res.status).toBe(200);
    expect(percent.data.query).toBe("%");
    expect(percent.data.neurons).toEqual([]);

    const idWildcard = await json("/api/neurons?q=7205759406%25&limit=50");
    expect(idWildcard.res.status).toBe(200);
    expect(idWildcard.data.neurons).toEqual([]);

    // An underscore is literal too: only real underscores in annotations match.
    const underscore = await json("/api/neurons?q=_&limit=50");
    expect(underscore.res.status).toBe(200);
    const literalCount = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM neurons
       WHERE id LIKE '%\\_%' ESCAPE '\\'
          OR name LIKE '%\\_%' ESCAPE '\\'
          OR cell_type LIKE '%\\_%' ESCAPE '\\'
          OR superclass LIKE '%\\_%' ESCAPE '\\'
          OR cell_class LIKE '%\\_%' ESCAPE '\\'
          OR cell_subclass LIKE '%\\_%' ESCAPE '\\'
          OR neurotransmitter LIKE '%\\_%' ESCAPE '\\'`,
    ).first();
    expect(underscore.data.neurons).toHaveLength(Math.min(50, literalCount.n));
  });

  it("limits query length", async () => {
    const tooLong = await json(`/api/neurons?q=${"a".repeat(61)}`);
    expect(tooLong.res.status).toBe(400);
    expect(tooLong.data.error.code).toBe("query_too_long");

    const max = await json(`/api/neurons?q=${"a".repeat(60)}`);
    expect(max.res.status).toBe(200);
    expect(max.data.query).toHaveLength(60);

    // Wildcard-heavy queries are literal text and still bounded, never sent to
    // SQLite as a huge LIKE pattern.
    const wild = await json(`/api/neurons?q=${encodeURIComponent("%_".repeat(30))}`);
    expect(wild.res.status).toBe(200);
    expect(wild.data.neurons).toEqual([]);
  });
});

describe("GET /api/neurons/:id", () => {
  it("returns the neuron plus its top outgoing and incoming connections", async () => {
    const row = await env.DB.prepare(
      `SELECT * FROM neurons
       WHERE in_degree > 0 AND out_degree > 0
       ORDER BY (in_synapses + out_synapses) DESC
       LIMIT 1`,
    ).first();

    const { res, data } = await json(`/api/neurons/${row.id}`);
    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(Object.keys(data.neuron).sort()).toEqual(DETAIL_KEYS);
    expect(data.neuron).toEqual({
      id: row.id,
      name: row.name,
      cellType: row.cell_type ?? null,
      superclass: row.superclass ?? null,
      cellClass: row.cell_class ?? null,
      cellSubclass: row.cell_subclass ?? null,
      neurotransmitter: row.neurotransmitter ?? null,
      side: row.side ?? null,
      role: row.role,
      x: row.x,
      y: row.y,
      inDegree: row.in_degree,
      outDegree: row.out_degree,
      inSynapses: row.in_synapses,
      outSynapses: row.out_synapses,
    });

    const dbOutgoing = await env.DB.prepare(
      `SELECT n.id, n.name, n.cell_type, n.superclass, n.cell_class, n.side, c.synapses
       FROM connections c
       JOIN neurons n ON n.id = c.post_id
       WHERE c.pre_id = ?
       ORDER BY c.synapses DESC, n.name ASC, n.id ASC
       LIMIT 12`,
    )
      .bind(row.id)
      .all();
    const dbIncoming = await env.DB.prepare(
      `SELECT n.id, n.name, n.cell_type, n.superclass, n.cell_class, n.side, c.synapses
       FROM connections c
       JOIN neurons n ON n.id = c.pre_id
       WHERE c.post_id = ?
       ORDER BY c.synapses DESC, n.name ASC, n.id ASC
       LIMIT 12`,
    )
      .bind(row.id)
      .all();

    expect(data.outgoing).toEqual(dbOutgoing.results.map(mapConnection));
    expect(data.incoming).toEqual(dbIncoming.results.map(mapConnection));
    expect(data.outgoing.length).toBeGreaterThan(0);
    expect(data.incoming.length).toBeGreaterThan(0);
    expect(data.outgoing.length).toBeLessThanOrEqual(12);
    expect(data.incoming.length).toBeLessThanOrEqual(12);

    for (const list of [data.outgoing, data.incoming]) {
      for (const connection of list) {
        expect(Object.keys(connection).sort()).toEqual(CONNECTION_KEYS);
        expect(connection.synapses).toBeGreaterThanOrEqual(10);
        expect(Object.keys(connection).every((key) => key !== "path")).toBe(true);
      }
      for (let i = 1; i < list.length; i += 1) {
        expect(list[i - 1].synapses).toBeGreaterThanOrEqual(list[i].synapses);
      }
    }
  });

  it("validates neuron IDs and reports missing neurons", async () => {
    for (const badId of ["abc", "123abc", "12.5", "9".repeat(26)]) {
      const { res, data } = await json(`/api/neurons/${badId}`);
      expect(res.status, badId).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("invalid_id");
    }

    for (const missingId of ["1", "999999999999999999", "9".repeat(25)]) {
      const { res, data } = await json(`/api/neurons/${missingId}`);
      expect(res.status, missingId).toBe(404);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe("not_found");
    }
  });
});

describe("curated dataset", () => {
  it("seeds the expected universe, connections and puzzle boards", async () => {
    const counts = {};
    for (const table of ["neurons", "connections", "puzzle_pool", "puzzle_nodes", "puzzle_edges"]) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
      counts[table] = row.n;
    }
    expect(counts).toEqual({
      neurons: 649,
      connections: 13381,
      puzzle_pool: 14,
      puzzle_nodes: 222,
      puzzle_edges: 335,
    });

    const orphans = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM connections c
       LEFT JOIN neurons a ON a.id = c.pre_id
       LEFT JOIN neurons b ON b.id = c.post_id
       WHERE a.id IS NULL OR b.id IS NULL OR c.pre_id = c.post_id OR c.synapses < 10`,
    ).first();
    expect(orphans.n).toBe(0);

    const badDegrees = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM neurons n
       WHERE n.in_degree != (SELECT COUNT(*) FROM connections c WHERE c.post_id = n.id)
          OR n.out_degree != (SELECT COUNT(*) FROM connections c WHERE c.pre_id = n.id)
          OR n.in_synapses != (SELECT COALESCE(SUM(c.synapses), 0) FROM connections c WHERE c.post_id = n.id)
          OR n.out_synapses != (SELECT COALESCE(SUM(c.synapses), 0) FROM connections c WHERE c.pre_id = n.id)`,
    ).first();
    expect(badDegrees.n).toBe(0);

    const noEdges = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM neurons WHERE in_degree + out_degree = 0",
    ).first();
    expect(noEdges.n).toBe(0);
  });

  it("keeps every board solvable, connected to the dataset, and matches its stored optimum", async () => {
    const titles = new Set();
    const blurbs = new Set();
    const tiers = { easy: 0, medium: 0, hard: 0 };

    for (let slot = 0; slot < 14; slot += 1) {
      const board = await loadPuzzleBoard(env.DB, slot);
      const { puzzle, nodes, edges } = board;
      expect(puzzle, `slot ${slot}`).not.toBeNull();

      const expectedTier = slot < 4 ? "easy" : slot < 9 ? "medium" : "hard";
      const expectedHops = slot < 4 ? 6 : slot < 9 ? 7 : 8;
      expect(puzzle.difficulty).toBe(expectedTier);
      expect(puzzle.max_hops).toBe(expectedHops);
      tiers[expectedTier] += 1;

      expect(puzzle.title).not.toMatch(/^Circuit \d+$/);
      expect(titles.has(puzzle.title)).toBe(false);
      expect(blurbs.has(puzzle.blurb)).toBe(false);
      titles.add(puzzle.title);
      blurbs.add(puzzle.blurb);

      expect(nodes.length).toBeGreaterThanOrEqual(14);
      expect(nodes.length).toBeLessThanOrEqual(17);
      expect(edges.length).toBeGreaterThanOrEqual(20);

      const ids = new Set(nodes.map((node) => node.id));
      expect(ids.has(puzzle.start_id)).toBe(true);
      expect(ids.has(puzzle.target_id)).toBe(true);
      expect(puzzle.start_id).not.toBe(puzzle.target_id);

      for (const node of nodes) {
        expect(Number.isFinite(node.x)).toBe(true);
        expect(Number.isFinite(node.y)).toBe(true);
        expect(node.x).toBeGreaterThanOrEqual(0);
        expect(node.x).toBeLessThanOrEqual(1000);
        expect(node.y).toBeGreaterThanOrEqual(0);
        expect(node.y).toBeLessThanOrEqual(700);
      }

      for (const edge of edges) {
        expect(ids.has(edge.pre_id)).toBe(true);
        expect(ids.has(edge.post_id)).toBe(true);
        expect(edge.pre_id).not.toBe(edge.post_id);
        expect(edge.synapses).toBeGreaterThanOrEqual(10);
      }

      const boardTrails = allTrails(publicPuzzle(board));
      expect(boardTrails.length).toBeGreaterThan(1);
      const best = bestTrail(publicPuzzle(board));
      expect(best.strength).toBe(puzzle.optimal_strength);
      expect(best.hops).toBe(puzzle.optimal_hops);
      expect(best.hops).toBeLessThanOrEqual(puzzle.max_hops);

      // There is a tempting shorter trail that scores strictly worse.
      const shortest = shortestTrail(publicPuzzle(board));
      expect(trailStrength(publicPuzzle(board), shortest)).toBeLessThan(
        puzzle.optimal_strength,
      );
    }

    expect(tiers).toEqual({ easy: 4, medium: 5, hard: 5 });

    // Every board edge is also a real curated connection with the same weight.
    const mismatched = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM puzzle_edges pe
       LEFT JOIN connections c ON c.pre_id = pe.pre_id AND c.post_id = pe.post_id
       WHERE c.synapses IS NULL OR c.synapses != pe.synapses`,
    ).first();
    expect(mismatched.n).toBe(0);

    // ...and both endpoints sit on the same board.
    const dangling = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM puzzle_edges pe
       LEFT JOIN puzzle_nodes a ON a.slot = pe.slot AND a.neuron_id = pe.pre_id
       LEFT JOIN puzzle_nodes b ON b.slot = pe.slot AND b.neuron_id = pe.post_id
       WHERE a.neuron_id IS NULL OR b.neuron_id IS NULL`,
    ).first();
    expect(dangling.n).toBe(0);

    const slotNine = await env.DB.prepare(
      "SELECT title FROM puzzle_pool WHERE slot = 9",
    ).first();
    expect(slotNine.title).toBe("The loudest edge is a trap");
  });
});
