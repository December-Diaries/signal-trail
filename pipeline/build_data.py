#!/usr/bin/env python3
"""Build Signal Trail's curated dataset, puzzle boards, D1 seed and overview JSON.

Pipeline stages:
1. Load FlyWire FAFB v783 annotations (Supplemental file 1).
2. Aggregate proofread central->central synapse counts by neuron pair.
3. Curate a 650-neuron central-brain universe with >=10-synapse connections.
4. Search deterministic candidate boards, score them and select 14 puzzles.
5. Lay each board out on a 1000x700 stage and attach copy.
6. Emit seed/seed.sql, public/data/overview.<hash>.json and manifest.json.

Run from the repo root:
    pipeline/.venv/bin/python pipeline/build_data.py
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.ipc as ipc

import candidate_engine as engine
import layout as board_layout

ROOT = Path(__file__).resolve().parents[1]
ANNOTATIONS = ROOT / "pipeline/annotations-repo/supplemental_files/Supplemental_file1_neuron_annotations.tsv"
RAW_CONNECTIONS = ROOT / "pipeline/raw/proofread_connections_783.feather"
OUT = ROOT / "pipeline/out"
PUBLIC_DATA = ROOT / "public/data"
SEED_DIR = ROOT / "seed"
PUZZLE_COUNT = 14
CENTRAL_THRESHOLD = 10
UNIVERSE_SIZE = 650
TIERS = ((6, (4, 5)), (7, (5, 6)), (8, (6, 7)))
TIER_PICKS = {6: 4, 7: 5, 8: 5}


# ── dataset loading ────────────────────────────────────────────────────────
def load_annotations() -> pd.DataFrame:
    ann = pd.read_csv(ANNOTATIONS, sep="\t", low_memory=False)
    ann["root_id"] = ann.root_id.astype(str)
    ann = ann[ann.status.isna()].copy()
    return ann


def aggregate_central_connections(ann: pd.DataFrame) -> pd.DataFrame:
    """Sum syn_count per (pre, post) across neuropils, central neurons only."""
    cache = OUT / "central_edges_all.parquet"
    if cache.exists():
        df = pd.read_parquet(cache)
        df["pre"] = df.pre.astype(str)
        df["post"] = df.post.astype(str)
        return df

    central = set(ann.loc[ann.super_class == "central", "root_id"])
    central_arr = pa.array(list(central))
    reader = ipc.open_file(RAW_CONNECTIONS)
    chunks = []
    for i in range(reader.num_record_batches):
        batch = reader.get_batch(i).select(["pre_pt_root_id", "post_pt_root_id", "syn_count"])
        pre = pc.cast(batch.column(0), pa.string())
        post = pc.cast(batch.column(1), pa.string())
        mask = pc.and_(pc.is_in(pre, value_set=central_arr), pc.is_in(post, value_set=central_arr))
        chunks.append(pa.table({
            "pre": pre.filter(mask),
            "post": post.filter(mask),
            "syn": batch.column(2).filter(mask),
        }))
    table = pa.concat_tables(chunks)
    df = table.to_pandas()
    df.to_parquet(cache, index=False)
    return df


# ── universe curation ──────────────────────────────────────────────────────
def select_universe(ann: pd.DataFrame, edges_all: pd.DataFrame):
    edges = edges_all[
        (edges_all.pre != edges_all.post)
        & (edges_all.synapses >= CENTRAL_THRESHOLD)
    ].copy()
    edges["pre"] = edges.pre.astype(str)
    edges["post"] = edges.post.astype(str)
    valid = set(ann.root_id)
    edges = edges[edges.pre.isin(valid) & edges.post.isin(valid)]

    strength = pd.concat([
        edges.groupby("pre").synapses.sum().rename("out"),
        edges.groupby("post").synapses.sum().rename("in_"),
    ], axis=1).fillna(0)
    strength["total"] = strength.out + strength.in_
    chosen = set(strength.total.nlargest(UNIVERSE_SIZE).index)
    # Drop the rare node whose strong partners all fall outside the universe.
    sub = edges[edges.pre.isin(chosen) & edges.post.isin(chosen)]
    active = set(sub.pre) | set(sub.post)
    chosen &= active
    universe_edges = edges[edges.pre.isin(chosen) & edges.post.isin(chosen)].copy()
    return chosen, universe_edges


def derive_universe(ann: pd.DataFrame, chosen: set[str], edges: pd.DataFrame):
    a = ann[ann.root_id.isin(chosen)].set_index("root_id").copy()

    # Unique display names. Repeated cell types get a side letter, and a number
    # only when the same type+side appears more than once.
    a["base"] = a.cell_type.fillna(a.hemibrain_type).fillna("Neuron").astype(str).str.strip()
    a["base"] = a["base"].replace("", "Neuron")
    base_counts = a["base"].value_counts()
    side_letter = a["side"].map({"left": "L", "right": "R", "center": "C"}).fillna("C")
    a = a.sort_index()
    counters: dict[tuple[str, str], int] = {}
    names = []
    for rid, row in a.iterrows():
        base, sl = row["base"], side_letter[rid]
        if base_counts[base] == 1:
            names.append(base)
            continue
        same_side = int(((a["base"] == base) & (a["side"] == row["side"])).sum())
        key = (base, sl)
        counters[key] = counters.get(key, 0) + 1
        names.append(f"{base} {sl}{counters[key]}" if same_side > 1 else f"{base} {sl}")
    a["name"] = names
    assert not a.name.duplicated().any(), "duplicate display names"

    role_map = {
        "MBON": "Mushroom body output neuron in this curated circuit.",
        "MBIN": "Mushroom body input neuron (neuromodulatory feedback).",
        "DAN": "Dopaminergic neuron in the mushroom body circuit.",
        "CX": "Central complex neuron.",
        "ALPN": "Antennal lobe projection neuron.",
        "ALLN": "Antennal lobe local neuron.",
        "ALIN": "Antennal lobe interneuron.",
        "LHCENT": "Lateral horn centrifugal neuron.",
    }
    a["role"] = [role_map.get(row["cell_class"] if isinstance(row["cell_class"], str) else "",
                              "Neuron in the central brain of the FlyWire FAFB v783 connectome.")
                 for row in a.to_dict("records")]

    # Explorer coordinates: FlyWire soma positions clipped to the 1–99 pct,
    # normalized onto a 1000x700 stage so maps keep a readable aspect.
    x = a.soma_x.astype(float)
    y = a.soma_y.astype(float)
    x0, x1 = np.quantile(x, [0.01, 0.99])
    y0, y1 = np.quantile(y, [0.01, 0.99])
    a["map_x"] = np.round(60 + np.clip((x - x0) / (x1 - x0), 0, 1) * 880, 1)
    a["map_y"] = np.round(45 + np.clip((y - y0) / (y1 - y0), 0, 1) * 610, 1)

    nodes = a.reset_index()[[
        "root_id", "name", "map_x", "map_y", "cell_type", "hemibrain_type",
        "cell_class", "cell_sub_class", "super_class", "top_nt", "known_nt",
        "side", "flow", "role", "soma_x", "soma_y", "soma_z",
    ]].drop_duplicates(subset=["root_id"])
    edges_out = edges.rename(columns={"pre": "pre_id", "post": "post_id"})[
        ["pre_id", "post_id", "synapses"]
    ].reset_index(drop=True)
    return nodes, edges_out


# ── puzzle selection ───────────────────────────────────────────────────────
def select_puzzles(cands: list[dict]) -> list[dict]:
    selected = []
    for max_hops, want in TIER_PICKS.items():
        pool = sorted((c for c in cands if c["tier"] == max_hops),
                      key=lambda c: -(c["score"] - c["layout_score"] * 0.10))
        picked = 0
        for c in pool:
            if picked >= want:
                break
            detail = c["layout_detail"]
            if detail["crossings"] > 8 or detail["node_label"] > 3:
                continue
            ns = set(c["nodes"])
            ok = True
            for other in selected:
                if len(ns & set(other["nodes"])) / len(ns | set(other["nodes"])) > 0.30 \
                   or c["s"] == other["s"] or c["t"] == other["t"] \
                   or c["t"] == other["s"] or c["s"] == other["t"]:
                    ok = False
                    break
            if not ok:
                continue
            selected.append(c)
            picked += 1
        if picked < want:
            raise RuntimeError(f"only {picked} puzzles found for maxHops={max_hops}")
    return selected


def build_puzzles(ann_nodes: pd.DataFrame, selected: list[dict]) -> list[dict]:
    names = ann_nodes.set_index("root_id")["name"].to_dict()
    puzzles = []
    for slot, cand in enumerate(selected):
        layout = board_layout.layout_candidate(cand)[0]
        positions = layout["pos"]
        puzzles.append({
            "slot": slot,
            "candidate_id": cand["id"],
            "title": "",
            "blurb": "",
            "difficulty": {6: "easy", 7: "medium", 8: "hard"}[cand["M"]],
            "start_id": cand["s"],
            "target_id": cand["t"],
            "max_hops": cand["M"],
            "optimal_strength": cand["S"],
            "optimal_hops": cand["H"],
            "nodes": [
                {"neuron_id": nid, "x": float(positions[nid][0]), "y": float(positions[nid][1])}
                for nid in cand["nodes"]
            ],
            "edges": [
                {"pre_id": u, "post_id": v, "synapses": w}
                for u, v, w in cand["edges"]
            ],
            "_cand": cand,
            "_names": names,
        })
    return puzzles


def puzzle_signature(p: dict) -> str:
    names = p["_names"]
    path = " → ".join(names[nid] for nid in p["_cand"]["backbone"])
    return f"#{p['slot']} {p['difficulty'].upper()} — {path}"


# ── SQL + JSON emitters ───────────────────────────────────────────────────
def sql_value(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return "NULL"
        return repr(value) if isinstance(value, float) else str(value)
    text = str(value).replace("'", "''")
    return f"'{text}'"


def multi_row_insert(table: str, columns: list[str], rows: list[tuple], chunk=100) -> list[str]:
    statements = []
    for start in range(0, len(rows), chunk):
        part = rows[start:start + chunk]
        values = ",\n  ".join("(" + ", ".join(sql_value(v) for v in row) + ")" for row in part)
        statements.append(f"INSERT INTO {table} ({', '.join(columns)}) VALUES\n  {values};")
    return statements


def write_seed(puzzles: list[dict], nodes: pd.DataFrame, edges: pd.DataFrame):
    SEED_DIR.mkdir(exist_ok=True)
    statements: list[str] = [
        "-- Signal Trail seed. Generated by pipeline/build_data.py.",
        "-- Data: FlyWire FAFB v783 (CC BY 4.0), aggregated + thresholded.",
        "",
        "DELETE FROM puzzle_edges;",
        "DELETE FROM puzzle_nodes;",
        "DELETE FROM puzzle_pool;",
        "DELETE FROM connections;",
        "DELETE FROM neurons;",
        "",
    ]

    degree_out = edges.groupby("pre_id").agg(n=("post_id", "size"), s=("synapses", "sum"))
    degree_in = edges.groupby("post_id").agg(n=("pre_id", "size"), s=("synapses", "sum"))
    node_rows = []
    for row in nodes.itertuples(index=False):
        node_rows.append((
            row.root_id, row.name, row.cell_type or None, row.super_class or None,
            row.cell_class or None, row.cell_sub_class or None, row.top_nt or None,
            row.side or None, row.role, float(row.map_x), float(row.map_y),
            int(degree_in.n.get(row.root_id, 0)), int(degree_out.n.get(row.root_id, 0)),
            int(degree_in.s.get(row.root_id, 0)), int(degree_out.s.get(row.root_id, 0)),
        ))
    statements += multi_row_insert(
        "neurons",
        ["id", "name", "cell_type", "superclass", "cell_class", "cell_subclass",
         "neurotransmitter", "side", "role", "x", "y",
         "in_degree", "out_degree", "in_synapses", "out_synapses"],
        node_rows,
    )
    statements += multi_row_insert(
        "connections", ["pre_id", "post_id", "synapses"],
        [(r.pre_id, r.post_id, int(r.synapses)) for r in edges.itertuples(index=False)],
    )
    statements += multi_row_insert(
        "puzzle_pool",
        ["slot", "title", "blurb", "difficulty", "start_id", "target_id",
         "optimal_strength", "optimal_hops", "max_hops"],
        [(p["slot"], p["title"], p["blurb"], p["difficulty"], p["start_id"], p["target_id"],
          p["optimal_strength"], p["optimal_hops"], p["max_hops"]) for p in puzzles],
    )
    statements += multi_row_insert(
        "puzzle_nodes", ["slot", "neuron_id", "x", "y"],
        [(p["slot"], n["neuron_id"], n["x"], n["y"]) for p in puzzles for n in p["nodes"]],
    )
    statements += multi_row_insert(
        "puzzle_edges", ["slot", "pre_id", "post_id", "synapses"],
        [(p["slot"], e["pre_id"], e["post_id"], e["synapses"]) for p in puzzles for e in p["edges"]],
    )
    (SEED_DIR / "seed.sql").write_text("\n\n".join(statements) + "\n")
    return len(node_rows)


def write_overview(nodes: pd.DataFrame, edges: pd.DataFrame):
    PUBLIC_DATA.mkdir(parents=True, exist_ok=True)

    def clean(value):
        if value is None or (isinstance(value, float) and math.isnan(value)):
            return None
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value

    degree_out = edges.groupby("pre_id").synapses.sum()
    degree_in = edges.groupby("post_id").synapses.sum()
    degree_out_n = edges.groupby("pre_id").size()
    degree_in_n = edges.groupby("post_id").size()
    id_index = {nid: i for i, nid in enumerate(nodes.root_id)}
    neurons = []
    for row in nodes.itertuples(index=False):
        neurons.append({
            "id": row.root_id,
            "name": row.name,
            "cellType": clean(row.cell_type),
            "superclass": clean(row.super_class),
            "cellClass": clean(row.cell_class),
            "cellSubclass": clean(row.cell_sub_class),
            "neurotransmitter": clean(row.top_nt),
            "side": clean(row.side),
            "x": round(float(row.map_x), 1),
            "y": round(float(row.map_y), 1),
            "inDegree": int(degree_in_n.get(row.root_id, 0)),
            "outDegree": int(degree_out_n.get(row.root_id, 0)),
            "inSynapses": int(degree_in.get(row.root_id, 0)),
            "outSynapses": int(degree_out.get(row.root_id, 0)),
        })
    triples = [[id_index[r.pre_id], id_index[r.post_id], int(r.synapses)]
               for r in edges.itertuples(index=False)]
    payload = {
        "version": 1,
        "dataset": {
            "name": "FlyWire FAFB v783 (curated central subset)",
            "license": "CC BY 4.0",
            "url": "https://zenodo.org/records/10676866",
            "paper": "https://www.nature.com/articles/s41586-024-07558-y",
        },
        "stats": {
            "neurons": len(neurons),
            "connections": len(triples),
            "synapses": int(sum(t[2] for t in triples)),
        },
        "neurons": neurons,
        "edges": triples,
    }
    blob = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    digest = hashlib.sha256(blob.encode()).hexdigest()[:12]
    for old in PUBLIC_DATA.glob("overview.*.json"):
        old.unlink()
    path = PUBLIC_DATA / f"overview.{digest}.json"
    path.write_text(blob)
    manifest = {
        "version": 1,
        "file": path.name,
        "hash": digest,
        "generatedAt": pd.Timestamp.now("UTC").isoformat(),
        "counts": payload["stats"],
        "attribution": payload["dataset"],
    }
    (PUBLIC_DATA / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return path.name


def write_selection_report(puzzles, nodes, edges):
    OUT.mkdir(exist_ok=True)
    report = []
    for p in puzzles:
        cand = p["_cand"]
        names = p["_names"]
        report.append({
            "slot": p["slot"],
            "candidate_id": cand["id"],
            "difficulty": p["difficulty"],
            "max_hops": p["max_hops"],
            "optimal_strength": p["optimal_strength"],
            "optimal_hops": p["optimal_hops"],
            "shortest_hops": cand["hshort"],
            "shortest_bottleneck": cand["short_b"],
            "second_best_strength": cand["S2"],
            "simple_paths": cand["npaths"],
            "greedy_trap": not cand["greedy_ok"],
            "greedy_strength": cand["greedy_strength"],
            "start": names[p["start_id"]],
            "target": names[p["target_id"]],
            "optimal_path": [names[nid] for nid in cand["backbone"]],
            "nodes": [{"id": nid, "name": names[nid]} for nid in cand["nodes"]],
            "edges": [{"from": names[u], "to": names[v], "synapses": w} for u, v, w in cand["edges"]],
        })
    (OUT / "selection.json").write_text(json.dumps(report, indent=2))
    (OUT / "puzzles.json").write_text(json.dumps(
        [{k: v for k, v in p.items() if not k.startswith("_")} for p in puzzles], indent=2))


# ── copy curation ──────────────────────────────────────────────────────────
# Titles + blurbs are curated by hand after inspecting each selected board.
# Keyed by deterministic candidate id so reruns stay stable.
PUZZLE_COPY = {
    1324: {
        "title": "The left-side gauntlet",
        "blurb": "A very strong AVLP077 → AVLP538 opening is easy to spot. The rest of this left-hemisphere relay is what decides your weakest link.",
    },
    1301: {
        "title": "Strong finish, risky start",
        "blurb": "PVLP061 feeds AVLP435a with a huge synapse count — but the earlier hops set the score. Find a route whose floor survives the whole way.",
    },
    1000: {
        "title": "Around the mushroom-body skirt",
        "blurb": "Open on the antennal-lobe projection neuron DM3_adPN and finish at SIP087. A three-hop route looks tidy, but its floor sits lower.",
    },
    1679: {
        "title": "Right-side relay",
        "blurb": "AVLP370b and AVLP370a hand off cleanly, then the board turns quieter. Keep the whole chain strong instead of chasing one bright edge.",
    },
    212: {
        "title": "Antennal-lobe chain letter",
        "blurb": "Local antennal-lobe neurons crowd this board. The strongest route threads several of them before landing back on a local neuron.",
    },
    174: {
        "title": "Left protocerebrum detour",
        "blurb": "CB0143 hands off to PLP249 and PLP163; a 324-synapse finish at AVLP500 is tempting, but the route before it has to stay strong too.",
    },
    1131: {
        "title": "Two AVLP relays",
        "blurb": "AVLP023 opens to a strong AVLP080 edge, then the board zigzags through more AVLP/PVLP neurons before a heavy finish at AVLP500.",
    },
    1189: {
        "title": "Mushroom-body loop",
        "blurb": "APL, the mushroom body's wide-field feedback neuron, sits mid-board. The strongest route uses it — then still has to survive the exit.",
    },
    1195: {
        "title": "Mushroom-body modulators",
        "blurb": "APL and DPM, the mushroom body's wide-field modulators, sit mid-board. One giant edge is obvious; the rest of the chain is the puzzle.",
    },
    1620: {
        "title": "Columnar to local",
        "blurb": "CL111 is a central-brain columnar neuron feeding a crowd of PVLP/AVLP local neurons. Find the crossing whose floor holds all six hops.",
    },
    2139: {
        "title": "Olfactory exit ramp",
        "blurb": "Start on the antennal-lobe projection neuron VP2_adPN and finish at LHPD5c1. Local olfactory neurons crowd the middle of the board.",
    },
    1490: {
        "title": "A crowded relay",
        "blurb": "Many routes thread AVLP/PVLP local neurons, and several look almost as strong. The board's floor is what separates them.",
    },
    1806: {
        "title": "Local-neuron relay race",
        "blurb": "Antennal-lobe local neurons pass the signal between themselves. The strongest chain keeps the weakest link above the tempting two-hop route.",
    },
    855: {
        "title": "The loudest edge is a trap",
        "blurb": "A 2-hop bypass through lLN2X03 R1 floors at 39, and the board's loudest edge (v2LN30 R → DC1_adPN R, 253 synapses) ends in a 22-synapse exit. The six-hop lLN2 chain holds at 55.",
    },
}


def attach_copy(puzzles):
    for p in puzzles:
        copy = PUZZLE_COPY.get(p["candidate_id"])
        if copy is None:
            sig = puzzle_signature(p)
            p["title"] = f"Circuit {p['slot'] + 1}"
            p["blurb"] = sig
        else:
            p["title"] = copy["title"]
            p["blurb"] = copy["blurb"]
    return puzzles


def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    print("1/6 annotations")
    ann = load_annotations()
    print(f"   {len(ann)} proofread annotated neurons")

    print("2/6 central connections")
    edges_all = aggregate_central_connections(ann)
    print(f"   {len(edges_all):,} central->central synapse rows")

    print("3/6 universe")
    chosen, universe_edges = select_universe(ann, edges_all)
    nodes, edges = derive_universe(ann, chosen, universe_edges)
    nodes.to_parquet(OUT / "curated_nodes.parquet", index=False)
    edges.to_parquet(OUT / "curated_edges.parquet", index=False)
    print(f"   {len(nodes)} neurons, {len(edges):,} >= {CENTRAL_THRESHOLD}-synapse connections")

    print("4/6 candidate search")
    engine.load_graph(
        nodes_path=str(OUT / "curated_nodes.parquet"),
        edges_path=str(OUT / "curated_edges.parquet"),
    )
    candidates = engine.generate_candidates(n_attempts=3000, seed=777)
    for cand in candidates:
        layout = board_layout.layout_candidate(cand)[0]
        cand["layout_score"] = layout["score"]
        cand["layout_detail"] = layout["detail"]
        cand["layout_pos"] = layout["pos"]

    print("5/6 puzzle selection")
    selected = select_puzzles(candidates)
    puzzles = build_puzzles(nodes, selected)
    puzzles = attach_copy(puzzles)

    print("6/6 emit")
    neuron_count = write_seed(puzzles, nodes, edges)
    overview = write_overview(nodes, edges)
    write_selection_report(puzzles, nodes, edges)
    print(f"   seed: {neuron_count} neurons + {len(edges):,} connections")
    print(f"   overview: {overview}")
    for p in puzzles:
        sig = puzzle_signature(p)
        print(f"   slot {p['slot']:>2} {p['difficulty']:<6} S={p['optimal_strength']:<4} "
              f"H={p['optimal_hops']} M={p['max_hops']} — {sig}")
    print(f"done in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    sys.exit(main())
