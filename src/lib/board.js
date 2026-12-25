import { publicNeuron } from "./serialize.js";

export async function loadPuzzleBoard(db, slot) {
  const puzzle = await db
    .prepare(
      `SELECT slot, title, blurb, difficulty, start_id, target_id,
              optimal_strength, optimal_hops, max_hops
       FROM puzzle_pool
       WHERE slot = ?`,
    )
    .bind(slot)
    .first();

  if (!puzzle) {
    return { puzzle: null, nodes: [], edges: [] };
  }

  const [nodeResult, edgeResult] = await Promise.all([
    db
      .prepare(
        `SELECT n.id, n.name, n.cell_type, n.superclass, n.cell_class,
                n.cell_subclass, n.neurotransmitter, n.side, n.role,
                pn.x, pn.y
         FROM puzzle_nodes pn
         JOIN neurons n ON n.id = pn.neuron_id
         WHERE pn.slot = ?
         ORDER BY pn.neuron_id`,
      )
      .bind(slot)
      .all(),
    db
      .prepare(
        `SELECT pre_id, post_id, synapses
         FROM puzzle_edges
         WHERE slot = ?
         ORDER BY synapses DESC, pre_id, post_id`,
      )
      .bind(slot)
      .all(),
  ]);

  return {
    puzzle,
    nodes: nodeResult.results ?? [],
    edges: edgeResult.results ?? [],
  };
}

export function publicPuzzle(board) {
  const { puzzle, nodes, edges } = board;
  return {
    slot: puzzle.slot,
    title: puzzle.title,
    blurb: puzzle.blurb,
    difficulty: puzzle.difficulty,
    startId: puzzle.start_id,
    targetId: puzzle.target_id,
    maxHops: puzzle.max_hops,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes: nodes.map(publicNeuron),
    edges: edges.map((edge) => ({
      from: edge.pre_id,
      to: edge.post_id,
      synapses: edge.synapses,
    })),
  };
}
