"""Deterministic candidate puzzle search on the curated universe graph.

Loads the curated central-neuron graph produced by `build_data.py` and
generates candidate boards with a controlled set of decoys. Boards are
scored for puzzle quality; `build_data.py` selects the final set.
"""
import math
import random
import time
from collections import defaultdict, deque

TH = 10
EDGES = {}
OUT = defaultdict(list)
INN = defaultdict(list)
NODES = []
NODE_SET = set()


def load_graph(nodes_path="pipeline/out/curated_nodes.parquet",
               edges_path="pipeline/out/curated_edges.parquet"):
    global EDGES, OUT, INN, NODES, NODE_SET
    import pandas as pd
    e = pd.read_parquet(edges_path)
    e["pre"] = e["pre_id"].astype(str) if "pre_id" in e.columns else e["pre"].astype(str)
    e["post"] = e["post_id"].astype(str) if "post_id" in e.columns else e["post"].astype(str)
    EDGES.clear(); OUT.clear(); INN.clear()
    for r in e.itertuples(index=False):
        if r.pre == r.post:
            continue
        EDGES[(r.pre, r.post)] = int(r.synapses)
        OUT[r.pre].append((r.post, int(r.synapses)))
        INN[r.post].append((r.pre, int(r.synapses)))
    for u in OUT:
        OUT[u].sort(key=lambda x: (-x[1], x[0]))
    for v in INN:
        INN[v].sort(key=lambda x: (-x[1], x[0]))
    nodes = pd.read_parquet(nodes_path, columns=["root_id"])
    NODES = sorted(nodes.root_id.astype(str))
    NODE_SET = set(NODES)
    return len(NODES), len(EDGES)



def widest(nodes, edges, s, t, M):
    """Widest path with hop cap. edges: list (u,v,w). Returns (S,H,path)."""
    adj = defaultdict(list)
    for u, v, w in edges:
        adj[u].append((v, w))
    # dp[h][v] = best bottleneck with exactly h hops
    dp = [dict() for _ in range(M + 1)]
    prev = [dict() for _ in range(M + 1)]
    dp[0][s] = math.inf
    best_s, best_h = 0, None
    for h in range(1, M + 1):
        for u, cur in dp[h - 1].items():
            for v, w in adj.get(u, ()):
                cand = min(cur, w)
                if cand > dp[h].get(v, 0):
                    dp[h][v] = cand
                    prev[h][v] = u
        val = dp[h].get(t, 0)
        if val > best_s:
            best_s, best_h = val, h
        elif val == best_s and val > 0 and (best_h is None or h < best_h):
            best_h = h
    if best_h is None:
        return 0, None, None
    path = [t]
    v = t
    for h in range(best_h, 0, -1):
        v = prev[h][v]
        path.append(v)
    path.reverse()
    return int(best_s), best_h, path


def bfs_shortest(nodes, edges, s, t):
    adj = defaultdict(list)
    for u, v, w in edges:
        adj[u].append((v, w))
    dist = {s: 0}
    par = {s: None}
    parw = {}
    q = deque([s])
    while q:
        u = q.popleft()
        if u == t:
            break
        for v, w in adj.get(u, ()):
            if v not in dist:
                dist[v] = dist[u] + 1
                par[v] = u
                parw[v] = w
                q.append(v)
    if t not in dist:
        return None, None, None
    path = []
    v = t
    vals = []
    while v is not None:
        path.append(v)
        if par[v] is not None:
            vals.append(parw[v])
        v = par[v]
    path.reverse()
    return dist[t], min(vals) if vals else 0, path


def enumerate_paths(nodes, edges, s, t, M, cap=400):
    """Enumerate simple s-t paths with <= M hops. Returns (count, capped, bottlenecks list, hop list)."""
    adj = defaultdict(list)
    for u, v, w in edges:
        adj[u].append((v, w))
    # reverse shortest distance to t for pruning
    radj = defaultdict(list)
    for u, v, w in edges:
        radj[v].append(u)
    dt = {t: 0}
    q = deque([t])
    while q:
        v = q.popleft()
        for u in radj.get(v, ()):
            if u not in dt:
                dt[u] = dt[v] + 1
                q.append(u)
    paths = []
    def dfs(u, visited, hops, bottleneck, path):
        if len(paths) >= cap:
            return
        if u == t:
            paths.append((hops, bottleneck, list(path)))
            return
        if hops >= M:
            return
        for v, w in adj.get(u, ()):
            if v in visited or v not in dt:
                continue
            if hops + 1 + dt[v] > M:
                continue
            visited.add(v)
            path.append(v)
            dfs(v, visited, hops + 1, min(bottleneck, w), path)
            path.pop()
            visited.remove(v)
    dfs(s, {s}, 0, math.inf, [s])
    return len(paths), len(paths) >= cap, paths


def greedy(nodes, edges, s, t, M):
    adj = defaultdict(list)
    for u, v, w in edges:
        adj[u].append((v, w))
    # can-reach-t within remaining hops (ignoring visited) helps greedy be plausible
    radj = defaultdict(list)
    for u, v, w in edges:
        radj[v].append(u)
    # greedy: at each step choose strongest edge to an unvisited node that still has some route to t
    def can_reach(u, remaining, banned=frozenset()):
        if u == t:
            return True
        if remaining == 0:
            return False
        seen = {u}
        frontier = [u]
        for _ in range(remaining):
            nxt = []
            for x in frontier:
                for y, _w in adj.get(x, ()):
                    if y in banned or y in seen:
                        continue
                    if y == t:
                        return True
                    seen.add(y); nxt.append(y)
            frontier = nxt
        return False
    visited = {s}
    cur = s
    strength = math.inf
    path = [s]
    for hop in range(M):
        cands = []
        for v, w in adj.get(cur, ()):
            if v in visited:
                continue
            if v == t:
                cands.append((w, v))
            elif hop + 1 < M and can_reach(v, M - hop - 1, visited | {v}):
                cands.append((w, v))
        if not cands:
            return False, path, 0
        # deterministic strongest, tie by id
        cands.sort(key=lambda x: (-x[0], x[1]))
        w, v = cands[0]
        strength = min(strength, w)
        path.append(v)
        if v == t:
            return True, path, int(strength)
        visited.add(v)
        cur = v
    return False, path, 0


class Builder:
    def __init__(self, rng, weight_bias=1.8):
        self.rng = rng
        self.weight_bias = weight_bias

    def backbone(self, L):
        rng = self.rng
        for _ in range(80):
            # start from a node with enough degree, exclude isolated
            s = rng.choice(NODES)
            if len(OUT[s]) < 4 or len(INN[s]) < 2:
                continue
            path = [s]; ws = []
            ok = True
            for step in range(L):
                cur = path[-1]
                cands = [(v, w) for v, w in OUT[cur] if v not in path]
                if not cands:
                    ok = False; break
                # bias toward strong edges
                weights = [w ** self.weight_bias for v, w in cands]
                v, w = rng.choices(cands, weights=weights, k=1)[0]
                path.append(v); ws.append(w)
            if not ok or path[-1] == s:
                continue
            S = min(ws)
            if S < 30:
                continue
            # prefer endpoints with decent in/out so board has structure
            if len(INN[path[-1]]) < 2:
                continue
            return path, ws, S
        return None

    def shortcut2(self, s, t, S, nodes_used, used_edges, lo=0.55, hi=0.95):
        """one intermediate x: s->x->t, bottleneck < S, in desired range"""
        rng = self.rng
        forb = nodes_used | {s, t}
        cands = []
        for x, w1 in OUT[s]:
            if x in forb:
                continue
            w2 = EDGES.get((x, t))
            if w2 is None:
                continue
            b = min(w1, w2)
            if b >= S:
                continue
            if lo * S <= b <= hi * S:
                cands.append((x, w1, w2, b))
        if not cands:
            return None
        # prefer bottleneck near hi (tempting), and not too low
        cands.sort(key=lambda c: (-c[3], c[0]))
        top = cands[: min(6, len(cands))]
        x, w1, w2, b = rng.choice(top)
        if (s, x) in used_edges or (x, t) in used_edges:
            return None
        return [x], [(s, x, w1), (x, t, w2)], b

    def shortcut3(self, s, t, S, nodes_used, used_edges, lo=0.5, hi=0.93):
        rng = self.rng
        forb = nodes_used | {s, t}
        cands = []
        xs = [(x, w1) for x, w1 in OUT[s] if x not in forb]
        rng.shuffle(xs)
        for x, w1 in xs[:45]:
            for y, w2 in OUT[x]:
                if y in forb or y == x:
                    continue
                w3 = EDGES.get((y, t))
                if w3 is None:
                    continue
                b = min(w1, w2, w3)
                if b >= S or not (lo * S <= b <= hi * S):
                    continue
                if (s, x) in used_edges or (x, y) in used_edges or (y, t) in used_edges:
                    continue
                cands.append((x, y, w1, w2, w3, b))
                if len(cands) >= 25:
                    break
            if len(cands) >= 25:
                break
        if not cands:
            return None
        cands.sort(key=lambda c: (-c[5], c[0], c[1]))
        top = cands[: min(6, len(cands))]
        x, y, w1, w2, w3, b = rng.choice(top)
        return [x, y], [(s, x, w1), (x, y, w2), (y, t, w3)], b

    def bypass(self, path, S, nodes_used, used_edges, lo=0.45, hi=0.94):
        """p_i -> x -> p_j with j >= i+2, x new, weak bottleneck"""
        rng = self.rng
        n = len(path)
        pairs = [(i, j) for i in range(n) for j in range(i + 2, n)]
        rng.shuffle(pairs)
        for i, j in pairs:
            a, b_ = path[i], path[j]
            forb = nodes_used | {a, b_}
            cands = []
            for x, w1 in OUT[a]:
                if x in forb:
                    continue
                w2 = EDGES.get((x, b_))
                if w2 is None:
                    continue
                b = min(w1, w2)
                if b >= S:
                    continue
                if lo * S <= b <= hi * S:
                    cands.append((x, w1, w2, b))
            if not cands:
                continue
            cands.sort(key=lambda c: (-c[3], c[0]))
            top = cands[: min(5, len(cands))]
            x, w1, w2, b = rng.choice(top)
            if (a, x) in used_edges or (x, b_) in used_edges:
                continue
            return [x], [(a, x, w1), (x, b_, w2)], b
        return None

    def bait(self, path, S, nodes_used, used_edges, nodes_board):
        """p_i -> x (strong > S) plus x -> q (weak < S) where q is in board (t or later backbone node)."""
        rng = self.rng
        n = len(path)
        idxs = list(range(n - 1))  # don't bait out of target
        rng.shuffle(idxs)
        for i in idxs:
            a = path[i]
            # x existing in universe not used; q in path after i or t, or other board nodes
            cands = []
            for x, w1 in OUT[a]:
                if x in nodes_used:
                    continue
                if w1 <= S * 1.02:
                    continue
                # find weak outgoing edge to a later backbone node or existing target
                for q, w2 in OUT[x]:
                    if q not in nodes_board or q == a:
                        continue
                    if w2 >= 0.9 * S:
                        continue
                    if w2 < 0.35 * S:
                        continue
                    if (a, x) in used_edges or (x, q) in used_edges:
                        continue
                    # Prefer q=t or a later backbone node
                    later = q == path[-1] or (q in path and path.index(q) > i)
                    if not later:
                        continue
                    cands.append((x, q, w1, w2, min(w1, w2)))
                    break
                if len(cands) >= 30:
                    break
            if not cands:
                continue
            # choose bait with strong first edge, weak-ish second
            cands.sort(key=lambda c: (-c[2] + c[3], c[0]))
            top = cands[: min(6, len(cands))]
            x, q, w1, w2, b = rng.choice(top)
            return [x], [(a, x, w1), (x, q, w2)], b
        return None

    def direct(self, s, t, S, used_edges, lo=0.5, hi=0.97):
        w = EDGES.get((s, t))
        if w is None or (s, t) in used_edges:
            return None
        if not (lo * S <= w <= hi * S):
            return None
        return [], [(s, t, w)], w

    def chords(self, nodes, S, used_edges, count):
        rng = self.rng
        cands = []
        node_list = list(nodes)
        for u in node_list:
            for v, w in OUT[u]:
                if v not in nodes or v == u:
                    continue
                if (u, v) in used_edges:
                    continue
                if w >= S:
                    continue
                cands.append((u, v, w))
        rng.shuffle(cands)
        # prefer weak-moderate edges and spread
        cands.sort(key=lambda c: -(c[2]))
        out = []
        touched_out = set(); touched_in = set()
        for u, v, w in cands:
            if (u, v) in used_edges:
                continue
            # don't multiply out/in too much
            if sum(1 for e in used_edges if e[0] == u) >= 4 or sum(1 for e in used_edges if e[1] == v) >= 4:
                continue
            if u in touched_out and v in touched_in:
                continue
            out.append((u, v, w)); used_edges.add((u, v))
            touched_out.add(u); touched_in.add(v)
            if len(out) >= count:
                break
        return out

    def build(self, L=None, n_target=None, M=None):
        rng = self.rng
        if L is None:
            L = rng.choice([4, 4, 5, 5, 5, 6, 6, 7])
        bb = self.backbone(L)
        if bb is None:
            return None
        path, pws, S = bb
        s, t = path[0], path[-1]
        nodes_used = set(path)
        used_edges = set()
        edges = []
        for i in range(L):
            u, v = path[i], path[i + 1]
            edges.append((u, v, EDGES[(u, v)])); used_edges.add((u, v))
        decoys = []
        # 1) at least one short shortcut (direct or 2-hop, else 3-hop)
        if L >= 3:
            got = None
            if L >= 4 and rng.random() < 0.55:
                got = self.direct(s, t, S, used_edges)
            if got is None:
                got = self.shortcut2(s, t, S, nodes_used, used_edges)
            if got is None:
                got = self.shortcut3(s, t, S, nodes_used, used_edges)
            if got is not None:
                new_nodes, new_edges, _ = got
                nodes_used.update(new_nodes); edges += new_edges
                for u, v, w in new_edges: used_edges.add((u, v))
                decoys.append('short')
        # 2) bait(s)
        n_baits = rng.choice([1, 1, 2])
        for _ in range(n_baits):
            got = self.bait(path, S, nodes_used, used_edges, nodes_used)
            if got is not None:
                new_nodes, new_edges, _ = got
                nodes_used.update(new_nodes); edges += new_edges
                for u, v, w in new_edges: used_edges.add((u, v))
                decoys.append('bait')
        # 3) fill with bypasses, shortcuts, baits until node target
        if n_target is None:
            n_target = rng.randint(16, 22)
        guard = 0
        while len(nodes_used) < n_target and guard < 12:
            guard += 1
            choices = ['bypass', 'bypass', 'bypass', 'shortcut3', 'bait']
            if L >= 4: choices.append('shortcut2')
            kind = rng.choice(choices)
            need = n_target - len(nodes_used)
            if kind == 'bypass':
                got = self.bypass(path, S, nodes_used, used_edges)
            elif kind == 'shortcut3':
                if need < 2: got = None
                else: got = self.shortcut3(s, t, S, nodes_used, used_edges)
            elif kind == 'shortcut2':
                got = self.shortcut2(s, t, S, nodes_used, used_edges)
            else:
                got = self.bait(path, S, nodes_used, used_edges, nodes_used)
            if got is None:
                continue
            new_nodes, new_edges, _ = got
            if len(nodes_used) + len(new_nodes) > n_target:
                continue
            nodes_used.update(new_nodes); edges += new_edges
            for u, v, w in new_edges: used_edges.add((u, v))
            decoys.append(kind)
        # 4) chords
        n_chords = rng.choice([0, 1, 2, 3])
        chords = self.chords(nodes_used, S, used_edges, n_chords)
        edges += chords
        # choose M
        if M is None:
            M = min(8, max(6, L + 1))
        if M < L or M > 8:
            return None
        # finalize
        node_list = sorted(nodes_used)
        edges = sorted(set(edges))
        # basic connectivity checks
        if len(node_list) < 14 or len(edges) < 18:
            return None
        # all nodes incident / reachable from s
        adj = defaultdict(list)
        for u, v, w in edges: adj[u].append(v)
        seen = {s}; stack = [s]
        while stack:
            u = stack.pop()
            for v in adj[u]:
                if v not in seen:
                    seen.add(v); stack.append(v)
        if t not in seen or len(seen) != len(node_list):
            return None
        # degree sanity
        deg_out = defaultdict(int); deg_in = defaultdict(int)
        for u, v, w in edges:
            deg_out[u] += 1; deg_in[v] += 1
        if max(deg_out.values()) > 6 or max(deg_in.values()) > 6:
            return None
        # measure on board (do not trust construction alone)
        Sstar, Hstar, optpath = widest(node_list, edges, s, t, M)
        if Sstar != S or Hstar != L:
            # emergent optimum is okay only if sane; for controlled prototype record as divergent
            if not (Hstar and 3 <= Hstar <= M and abs(Sstar - S) <= 0.15 * S):
                return None
        hshort, short_b, short_path = bfs_shortest(node_list, edges, s, t)
        if hshort is None or hshort >= Hstar:
            return None
        cnt, capped, paths = enumerate_paths(node_list, edges, s, t, M, cap=250)
        if capped or cnt < 4:
            return None
        bvals = sorted({int(p[1]) for p in paths}, reverse=True)
        S2 = bvals[1] if len(bvals) > 1 else 0
        opt_equal = [p[0] for p in paths if p[1] == Sstar]
        g_ok, g_path, g_strength = greedy(node_list, edges, s, t, M)
        # metrics
        length_counts = defaultdict(int)
        for h, b, p in paths: length_counts[h] += 1
        # edges with weight >= Sstar that are non-backbone (baits)
        strong_non_backbone = [e for e in edges if e[2] >= Sstar and (e, e) and (e[0], e[1]) not in set((path[i], path[i+1]) for i in range(L))]
        rec = {
            'nodes': node_list, 'edges': edges, 's': s, 't': t, 'S': Sstar, 'H': Hstar, 'M': M,
            'backbone': path, 'backbone_weights': pws, 'optpath': optpath,
            'hshort': hshort, 'short_b': int(short_b), 'short_path': short_path,
            'S2': S2, 'S2_ratio': round(S2 / Sstar, 3) if Sstar else 0,
            'npaths': cnt, 'length_counts': dict(length_counts), 'opt_equal_hops': opt_equal,
            'greedy_ok': g_ok, 'greedy_strength': g_strength, 'greedy_hops': len(g_path) - 1,
            'decoys': decoys, 'n_chords': len(chords),
            'n_strong_bait': len(strong_non_backbone),
            'n_backbone_hops': L,
        }
        return rec


def generate_candidates(n_attempts=3000, seed=777, specs=((6, (4, 5)), (7, (5, 6)), (8, (6, 7)))):
    """Generate scored candidates across max-hop tiers. Deterministic for a seed."""
    rng = random.Random(seed)
    b = Builder(rng)
    out = []
    t0 = time.time()
    for i in range(n_attempts):
        M, Ls = rng.choice(specs)
        L = rng.choice(Ls)
        n_target = rng.randint(15, 22)
        c = b.build(L=L, n_target=n_target, M=M)
        if c is None:
            continue
        c["score"] = score_candidate(c)
        c["tier"] = M
        c["id"] = i
        out.append(c)
    print(f"candidates: {len(out)} accepted from {n_attempts} attempts in {time.time() - t0:.1f}s")
    return out


def score_candidate(c):
    sc = 0.0
    S, H, M = c['S'], c['H'], c['M']
    # Strength range readability
    if 35 <= S <= 140: sc += 2
    elif 25 <= S <= 220: sc += 1
    # length preferences
    sc += {4: 1.0, 5: 2.2, 6: 2.6, 7: 1.6}.get(H, 0)
    sc += 0.35 * (M - H)
    # short route temptation
    sc += min(2.5, 0.7 * (H - c['hshort']))
    # second best close but distinct
    r = c['S2_ratio']
    if 0.82 <= r <= 0.97: sc += 3.0
    elif 0.7 <= r < 0.82: sc += 2.0
    elif 0.55 <= r < 0.7: sc += 0.8
    elif r > 0.97: sc += 1.0
    # shortest path bottleneck shouldn't be too low; and less than S
    sb_ratio = c['short_b'] / S
    if 0.65 <= sb_ratio <= 0.95: sc += 1.5
    elif 0.4 <= sb_ratio < 0.65: sc += 0.6
    # paths count
    n = c['npaths']
    if 8 <= n <= 45: sc += 2.0
    elif 5 <= n < 8: sc += 0.8
    elif 45 < n <= 100: sc += 0.5
    # greedy trap
    if not c['greedy_ok']: sc += 2.0
    elif c['greedy_strength'] < S * 0.85: sc += 1.2
    elif c['greedy_strength'] < S: sc += 0.5
    # baits
    sc += min(1.2, 0.4 * c['n_strong_bait'])
    # node/edge size sweet spot
    nn, ne = len(c['nodes']), len(c['edges'])
    if 16 <= nn <= 21: sc += 1.0
    if 23 <= ne <= 31: sc += 1.0
    elif 20 <= ne <= 34: sc += 0.4
    # avoid too many equal optimum paths
    if len(c['opt_equal_hops']) == 1: sc += 0.8
    elif len(c['opt_equal_hops']) > 3: sc -= 0.6
    # too simple topological shortcut? hshort>=H-1 penalized by gap already
    return round(sc, 3)
