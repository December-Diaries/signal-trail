"""Board layout helpers for candidate puzzle boards."""
import math

import networkx as nx

W, H = 1000, 700

def normalize(pos, s, t):
    # rotate/reflect so s is left, t is right
    xs, ys = pos[s]; xt, yt = pos[t]
    dx, dy = xt - xs, yt - ys
    ang = math.atan2(dy, dx)
    ca, sa = math.cos(-ang), math.sin(-ang)
    out = {}
    for k, (x, y) in pos.items():
        rx = (x - xs) * ca - (y - ys) * sa
        ry = (x - xs) * sa + (y - ys) * ca
        out[k] = (rx, ry)
    return out

def scale_pos(pos, s, t, nodes, edges):
    xs = [p[0] for p in pos.values()]; ys = [p[1] for p in pos.values()]
    minx, maxx = min(xs), max(xs); miny, maxy = min(ys), max(ys)
    # keep aspect-ish; world target box x 70..930 y 70..630
    tw, th = 860, 560
    sx = tw / max(1e-9, maxx - minx); sy = th / max(1e-9, maxy - miny)
    sc = min(sx, sy)
    ox = (tw - (maxx - minx) * sc) / 2
    oy = (th - (maxy - miny) * sc) / 2
    out = {}
    for k in nodes:
        x, y = pos[k]
        out[k] = (round(70 + ox + (x - minx) * sc, 1), round(70 + oy + (y - miny) * sc, 1))
    # if s/t not at extremes after uniform scale, still fine
    return out

def repulsion(pos, edges, nodes, iters=120, min_dist=115, strength=0.12):
    for _ in range(iters):
        moved = False
        keys = list(nodes)
        for i in range(len(keys)):
            a = keys[i]
            for j in range(i + 1, len(keys)):
                b = keys[j]
                x1, y1 = pos[a]; x2, y2 = pos[b]
                dx, dy = x2 - x1, y2 - y1
                d2 = dx * dx + dy * dy
                d = math.sqrt(d2) or 1e-9
                target = min_dist
                if d < target:
                    push = (target - d) * strength
                    ux, uy = dx / d, dy / d
                    # if too close and nearly overlapping, also add a tiny deterministic jitter to escape
                    if d < 1e-6:
                        ux, uy = math.cos(0.7), math.sin(0.7)
                    newa = (x1 - ux * push, y1 - uy * push)
                    newb = (x2 + ux * push, y2 + uy * push)
                    pos[a] = newa; pos[b] = newb
                    moved = True
        # weak springs pull connected nodes slightly
        for u, v, w in edges:
            x1, y1 = pos[u]; x2, y2 = pos[v]
            dx, dy = x2 - x1, y2 - y1
            d = math.hypot(dx, dy) or 1e-9
            target = 190
            if d > target:
                pull = (d - target) * 0.03
                ux, uy = dx / d, dy / d
                pos[u] = (x1 + ux * pull, y1 + uy * pull)
                pos[v] = (x2 - ux * pull, y2 - uy * pull)
        # bounds
        for k in nodes:
            x, y = pos[k]
            pos[k] = (min(930, max(70, x)), min(630, max(70, y)))
        if not moved:
            break
    return pos

def score_layout(pos, nodes, edges, s, t):
    # node distance / label box overlap
    label_boxes = []
    node_boxes = []
    r = 21
    for k in nodes:
        x, y = pos[k]
        node_boxes.append((x - r, y - r, x + r, y + r))
        # approximate label 140x30 below
        lb = (x - 70, y + r + 6, x + 70, y + r + 36)
        label_boxes.append(lb)
    def box_overlap(a, b):
        return not (a[2] <= b[0] or b[2] <= a[0] or a[3] <= b[1] or b[3] <= a[1])
    node_node = sum(1 for i in range(len(node_boxes)) for j in range(i + 1, len(node_boxes)) if box_overlap(node_boxes[i], node_boxes[j]))
    node_label = 0
    for i in range(len(label_boxes)):
        for j in range(len(node_boxes)):
            if i == j:
                continue
            if box_overlap(label_boxes[i], node_boxes[j]):
                node_label += 1
    label_label = sum(1 for i in range(len(label_boxes)) for j in range(i + 1, len(label_boxes)) if box_overlap(label_boxes[i], label_boxes[j]))
    # min node distance
    min_d = 1e9
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            a, b = nodes[i], nodes[j]
            d = math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1])
            min_d = min(min_d, d)
    # edge crossings (straight segments)
    segs = []
    for u, v, w in edges:
        p1, p2 = pos[u], pos[v]
        segs.append((p1, p2))
    crossings = 0
    def ccw(A, B, C):
        return (C[1] - A[1]) * (B[0] - A[0]) > (B[1] - A[1]) * (C[0] - A[0])
    def intersect(p1, p2, p3, p4):
        return ccw(p1, p3, p4) != ccw(p2, p3, p4) and ccw(p1, p2, p3) != ccw(p1, p2, p4)
    for i in range(len(segs)):
        for j in range(i + 1, len(segs)):
            a1, a2 = segs[i]; b1, b2 = segs[j]
            if len({a1, a2, b1, b2}) < 4:
                continue
            if intersect(a1, a2, b1, b2):
                crossings += 1
    total_edge_len = sum(math.hypot(pos[u][0] - pos[v][0], pos[u][1] - pos[v][1]) for u, v, w in edges)
    score = node_node * 3 + node_label * 1.2 + label_label * 1.0 + crossings * 0.7 + max(0, 130 - min_d) * 0.8 + total_edge_len * 0.02
    return round(score, 2), {'node_node': node_node, 'node_label': node_label, 'label_label': label_label, 'crossings': crossings, 'min_d': round(min_d, 1), 'edge_len': round(total_edge_len, 0)}

def layout_candidate(c, seeds=(0, 1, 2, 3, 4, 5)):
    nodes, edges, s, t = c['nodes'], c['edges'], c['s'], c['t']
    G = nx.Graph()
    G.add_nodes_from(nodes)
    for u, v, w in edges:
        G.add_edge(u, v)
    outs = []
    for seed in seeds:
        try:
            pos0 = nx.kamada_kawai_layout(G) if seed == -1 else nx.spring_layout(G, seed=seed, iterations=1600, k=1 / math.sqrt(len(nodes)))
        except Exception:
            continue
        posr = normalize(pos0, s, t)
        poss = scale_pos(posr, s, t, nodes, edges)
        poss = repulsion(dict(poss), edges, nodes)
        sc, det = score_layout(poss, nodes, edges, s, t)
        outs.append({'seed': seed, 'score': sc, 'detail': det, 'pos': poss})
    outs.sort(key=lambda x: x['score'])
    return outs
