/**
 * PuzzleBoard — interactive canvas board for the daily Signal Trail puzzle.
 *
 * Board modes:
 *   build    — official, editable trail before submission
 *   review   — official submitted trail (not editable)
 *   practice — free replay after submission (editable)
 */
import { escapeHtml } from "./api.js";


export class PuzzleBoard {
  constructor({ canvas, wrap, tooltip, onChange, onNotice } = {}) {
    this.canvas = canvas;
    this.wrap = wrap;
    this.tooltip = tooltip;
    this.onChange = onChange || (() => {});
    this.onNotice = onNotice || (() => {});
    this.puzzle = null;
    this.mode = "build";
    this.trail = [];
    this.hoverId = null;
    this.hoverPoint = null;
    this._raf = null;
    this._edgeGeometry = new Map();
    this._labelGeometry = [];

    this.canvas.addEventListener("click", (event) => this._handleClick(event));
    this.canvas.addEventListener("pointermove", (event) => this._handleMove(event));
    this.canvas.addEventListener("pointerleave", () => this._clearHover());
    this.canvas.addEventListener("touchstart", () => this._clearHover(), { passive: true });

    if (typeof ResizeObserver !== "undefined") {
      this._resizeObserver = new ResizeObserver(() => this._requestDraw());
      this._resizeObserver.observe(this.wrap);
    }
    window.addEventListener("resize", () => this._requestDraw());
  }

  // ── public state ────────────────────────────────────────────────────────
  setPuzzle(puzzle) {
    this.puzzle = puzzle;
    this.trail = [puzzle.startId];
    this.mode = "build";
    this.hoverId = null;
    this._requestDraw();
    this._emit();
  }

  setMode(mode, trail = null) {
    if (!this.puzzle || !["build", "review", "practice"].includes(mode)) return;
    this.mode = mode;
    if (Array.isArray(trail) && trail.length) {
      this.trail = [...trail];
    }
    this._requestDraw();
    this._emit();
  }

  addNode(id) {
    if (!this.puzzle || this.mode === "review") return false;
    const { targetId, maxHops } = this.puzzle;
    const current = this.trail[this.trail.length - 1];
    if (this.trail.includes(id)) {
      if (id === current) return false;
      this.jumpTo(this.trail.indexOf(id));
      return true;
    }
    if (current === targetId) {
      this.onNotice("Trail already reaches the target. Undo, clear, or click an earlier neuron to branch.");
      return false;
    }
    if (this.trail.length - 1 >= maxHops) {
      this.onNotice("Hop cap reached. Undo or clear to find a stronger route.");
      return false;
    }
    const weight = this._edgeWeight(current, id);
    if (weight === null) {
      this.onNotice(`No direct signal from ${this._name(current)} to ${this._name(id)}.`);
      return false;
    }
    this.trail.push(id);
    this._requestDraw();
    this._emit();
    return true;
  }

  undo() {
    if (this.mode === "review" || this.trail.length <= 1) return false;
    this.trail.pop();
    this._requestDraw();
    this._emit();
    return true;
  }

  clear() {
    if (this.mode === "review" || this.trail.length <= 1) return false;
    this.trail = [this.puzzle.startId];
    this._requestDraw();
    this._emit();
    return true;
  }

  jumpTo(index) {
    if (this.mode === "review" || index < 0 || index >= this.trail.length) return false;
    this.trail = this.trail.slice(0, index + 1);
    this._requestDraw();
    this._emit();
    return true;
  }

  getState() {
    if (!this.puzzle) {
      return { ready: false };
    }
    const hops = this.trail.length - 1;
    const complete = this.trail[this.trail.length - 1] === this.puzzle.targetId;
    let strength = null;
    let weakestIndex = -1;
    for (let i = 0; i < hops; i += 1) {
      const w = this._edgeWeight(this.trail[i], this.trail[i + 1]);
      if (w === null) continue;
      if (strength === null || w < strength) {
        strength = w;
        weakestIndex = i;
      }
    }
    return {
      ready: true,
      mode: this.mode,
      trail: [...this.trail],
      hops,
      maxHops: this.puzzle.maxHops,
      strength,
      weakestIndex,
      complete,
      currentId: this.trail[this.trail.length - 1],
      startId: this.puzzle.startId,
      targetId: this.puzzle.targetId,
      canUndo: this.mode !== "review" && this.trail.length > 1,
      canClear: this.mode !== "review" && this.trail.length > 1,
    };
  }

  // ── helpers ─────────────────────────────────────────────────────────────
  _nodes() {
    return this.puzzle?.nodes ?? [];
  }

  _nodeById(id) {
    return this._nodes().find((node) => node.id === id) || null;
  }

  _name(id) {
    const node = this._nodeById(id);
    return node ? node.name : id;
  }

  _edgeWeight(fromId, toId) {
    const edge = (this.puzzle?.edges ?? []).find((e) => e.from === fromId && e.to === toId);
    return edge ? edge.synapses : null;
  }

  edgeWeight(fromId, toId) {
    return this._edgeWeight(fromId, toId);
  }

  _emit() {
    this.onChange(this.getState());
  }

  _requestDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.draw();
    });
  }

  // ── interaction ─────────────────────────────────────────────────────────
  _screenPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  _nodeAt(point) {
    const positions = this._positions();
    let best = null;
    let bestDist = Infinity;
    for (const [id, pos] of positions) {
      const d = Math.hypot(pos.x - point.x, pos.y - point.y);
      if (d <= pos.radius + 6 && d < bestDist) {
        best = id;
        bestDist = d;
      }
    }
    return best;
  }

  _isRotated(w, h) {
    // Portrait canvases rotate the landscape board a quarter turn so the
    // circuit fills the height and node labels have room to breathe.
    return h > w * 1.15;
  }

  _positions() {
    const nodes = this._nodes();
    if (!this.puzzle || !nodes.length) return new Map();
    const w = this.canvas.clientWidth || this.wrap.clientWidth;
    const h = this.canvas.clientHeight || this.wrap.clientHeight;
    if (!w || !h) return new Map();
    const rotated = this._isRotated(w, h);
    const padX = rotated ? Math.max(36, w * 0.09) : Math.max(48, w * 0.07);
    const padTop = rotated ? Math.max(28, h * 0.05) : Math.max(40, h * 0.08);
    const padBottom = rotated ? Math.max(40, h * 0.075) : Math.max(52, h * 0.11);
    const innerW = w - padX * 2;
    const innerH = h - padTop - padBottom;
    const radius = this._radius(w, rotated);

    // Fit the occupied part of the layout instead of the whole 1000×700 box,
    // so built-in margins don't shrink the circuit (labels get more room).
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const node of nodes) {
      const u = rotated ? node.y : node.x;
      const v = rotated ? node.x : node.y;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const spanU = maxU - minU || 1;
    const spanV = maxV - minV || 1;

    const map = new Map();
    for (const node of nodes) {
      const u = rotated ? node.y : node.x;
      const v = rotated ? node.x : node.y;
      map.set(node.id, {
        x: padX + ((u - minU) / spanU) * innerW,
        y: padTop + ((v - minV) / spanV) * innerH,
        radius,
      });
    }
    return map;
  }

  _radius(width, rotated = false) {
    const count = this._nodes().length || 16;
    const base = rotated
      ? width > 460 ? 16 : 13
      : width > 700 ? 20 : width > 460 ? 17 : 15;
    if (count > 20) base -= 2;
    return Math.max(11, base);
  }

  _handleClick(event) {
    const point = this._screenPoint(event);
    const id = this._nodeAt(point);
    if (!id) return;
    this.addNode(id);
  }

  _handleMove(event) {
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
      return;
    }
    const point = this._screenPoint(event);
    const id = this._nodeAt(point);
    if (id !== this.hoverId) {
      this.hoverId = id;
      this._requestDraw();
    }
    this.hoverPoint = id ? point : null;
    this._updateTooltip(id, point);
    this.canvas.style.cursor = id ? "pointer" : "";
    this.canvas.classList.toggle("is-clickable", Boolean(id));
  }

  _clearHover() {
    if (this.hoverId) {
      this.hoverId = null;
      this._requestDraw();
    }
    this.hoverPoint = null;
    this._updateTooltip(null);
    this.canvas.style.cursor = "";
    this.canvas.classList.remove("is-clickable");
  }

  _updateTooltip(id, point) {
    const tooltip = this.tooltip;
    if (!tooltip) return;
    if (!id) {
      tooltip.hidden = true;
      tooltip.innerHTML = "";
      return;
    }
    const node = this._nodeById(id);
    const state = this.getState();
    const metaParts = [];
    if (node.cellType && node.cellType !== node.name) metaParts.push(node.cellType);
    if (node.superclass) metaParts.push(node.superclass);
    if (node.neurotransmitter) metaParts.push(node.neurotransmitter);
    if (node.side) metaParts.push(node.side);
    const index = state.trail.indexOf(id);
    let action;
    if (state.mode === "review") {
      action = "Official trail — locked.";
    } else if (index >= 0) {
      action = index === state.trail.length - 1
        ? "Current neuron."
        : "Click to jump back here.";
    } else {
      const current = state.trail[state.trail.length - 1];
      action = this._edgeWeight(current, id) !== null
        ? "Click to extend the trail."
        : "No direct edge from the current neuron.";
    }
    tooltip.innerHTML = `
      <strong>${escapeHtml(node.name)}</strong>
      <div class="tip-meta">${escapeHtml(metaParts.join(" · "))}</div>
      <div class="tip-id">${escapeHtml(node.id)} · in ${node.inDegree ?? 0} / out ${node.outDegree ?? 0}</div>
      <div class="tip-id">${escapeHtml(action)}</div>
    `;
    tooltip.hidden = false;
    const wrapRect = this.wrap.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    let left = point.x + 14;
    let top = point.y + 16;
    if (left + tooltipRect.width > wrapRect.width - 8) left = point.x - tooltipRect.width - 14;
    if (top + tooltipRect.height > wrapRect.height - 8) top = point.y - tooltipRect.height - 14;
    tooltip.style.left = `${Math.max(6, left)}px`;
    tooltip.style.top = `${Math.max(6, top)}px`;
  }

  // ── rendering ───────────────────────────────────────────────────────────
  draw() {
    if (!this.puzzle) return;
    const canvas = this.canvas;
    const wrap = this.wrap;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelW = Math.round(w * dpr);
    const pixelH = Math.round(h * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const state = this.getState();
    const positions = this._positions();
    const rotated = this._isRotated(w, h);
    const radius = this._radius(w, rotated);
    const labelFont = w > 700 ? 12 : w > 460 ? 10.5 : 10;
    const edgeFont = w > 700 ? 10.5 : 9;

    const trailEdges = [];
    for (let i = 0; i < state.trail.length - 1; i += 1) {
      const from = state.trail[i];
      const to = state.trail[i + 1];
      const edge = (this.puzzle.edges ?? []).find((e) => e.from === from && e.to === to);
      if (edge) trailEdges.push(edge);
    }

    const isTrailEdge = (edge) =>
      trailEdges.some((te) => te.from === edge.from && te.to === edge.to);
    const isWeakestTrailEdge = (edge) =>
      state.weakestIndex >= 0 &&
      trailEdges[state.weakestIndex] === edge;

    const edgeStyle = (edge) => {
      if (isTrailEdge(edge)) {
        return isWeakestTrailEdge(edge)
          ? { stroke: "#ff8272", width: 2.6, labelBg: "#ff8272", labelFg: "#2a0b07", alpha: 1 }
          : { stroke: "#6cf5c8", width: 2.6, labelBg: "#6cf5c8", labelFg: "#042017", alpha: 1 };
      }
      const log = Math.log10(edge.synapses || 1);
      return {
        stroke: "#8ec4b2",
        width: 1.1 + Math.min(1.4, Math.max(0, log - 1) * 0.35),
        labelBg: "rgba(7, 19, 15, 0.92)",
        labelFg: "#9db8ae",
        alpha: 0.24 + Math.min(0.2, Math.max(0, log - 1) * 0.045),
      };
    };

    // Edge geometry (straight or curved for reciprocal pairs).
    const edges = this.puzzle.edges ?? [];
    const reciprocal = new Set();
    for (const edge of edges) {
      if (edges.some((other) => other.from === edge.to && other.to === edge.from)) {
        reciprocal.add(`${edge.from}>${edge.to}`);
      }
    }
    const curveOffset = radius * 0.9;
    const geometry = new Map();
    for (const edge of edges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      let start = { x: a.x, y: a.y };
      let end = { x: b.x, y: b.y };
      let control = null;
      const key = `${edge.from}>${edge.to}`;
      if (reciprocal.has(key)) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const mx = (a.x + b.x) / 2 + nx * curveOffset;
        const my = (a.y + b.y) / 2 + ny * curveOffset;
        control = { x: mx, y: my };
        start = this._trim(a, control, radius + 4);
        end = this._trim(b, control, radius + 5);
      } else {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        start = { x: a.x + ux * (radius + 4), y: a.y + uy * (radius + 4) };
        end = { x: b.x - ux * (radius + 5), y: b.y - uy * (radius + 5) };
      }
      geometry.set(key, { start, end, control });
    }

    // Draw non-trail edges first, then trail edges on top.
    for (const edge of edges) {
      if (isTrailEdge(edge)) continue;
      this._drawEdge(ctx, edge, geometry.get(`${edge.from}>${edge.to}`), edgeStyle(edge), { arrow: true, arrowScale: 0.8 });
    }
    for (const edge of trailEdges) {
      this._drawEdge(ctx, edge, geometry.get(`${edge.from}>${edge.to}`), edgeStyle(edge), { arrow: true });
    }

    // Edge labels: place greedily to avoid node circles and other labels.
    this._labelGeometry = [];
    ctx.font = `500 ${edgeFont}px "IBM Plex Mono", ui-monospace, monospace`;
    for (const edge of edges) {
      const geo = geometry.get(`${edge.from}>${edge.to}`);
      if (!geo) continue;
      const style = edgeStyle(edge);
      const text = String(edge.synapses);
      const textWidth = ctx.measureText(text).width;
      const boxW = textWidth + 10;
      const boxH = edgeFont + 8;
      const candidates = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74];
      let chosen = null;
      for (const t of candidates) {
        const point = geo.control
          ? this._quadPoint(geo, t)
          : {
              x: geo.start.x + (geo.end.x - geo.start.x) * t,
              y: geo.start.y + (geo.end.y - geo.start.y) * t,
            };
        const box = { x: point.x - boxW / 2, y: point.y - boxH / 2, w: boxW, h: boxH };
        if (!this._labelCollides(box, positions, radius)) {
          chosen = { point, box };
          break;
        }
      }
      if (!chosen) {
        const point = geo.control
          ? this._quadPoint(geo, 0.5)
          : { x: (geo.start.x + geo.end.x) / 2, y: (geo.start.y + geo.end.y) / 2 };
        chosen = { point, box: { x: point.x - boxW / 2, y: point.y - boxH / 2, w: boxW, h: boxH } };
      }
      this._drawEdgeLabel(ctx, chosen.point, boxW, boxH, text, style);
      this._labelGeometry.push(chosen.box);
    }

    // Nodes.
    for (const node of this._nodes()) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      const isStart = node.id === this.puzzle.startId;
      const isTarget = node.id === this.puzzle.targetId;
      const inTrail = state.trail.includes(node.id);
      const isCurrent = state.currentId === node.id;
      const isHover = this.hoverId === node.id;
      this._drawNode(ctx, pos, {
        node,
        isStart,
        isTarget,
        inTrail,
        isCurrent,
        isHover,
        radius,
        labelFont,
        canvasWidth: w,
      });
    }
  }

  _trim(from, to, distance) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: from.x + (dx / len) * distance, y: from.y + (dy / len) * distance };
  }

  _quadPoint(geo, t) {
    const { start, control, end } = geo;
    const x = (1 - t) * (1 - t) * start.x + 2 * (1 - t) * t * control.x + t * t * end.x;
    const y = (1 - t) * (1 - t) * start.y + 2 * (1 - t) * t * control.y + t * t * end.y;
    return { x, y };
  }

  _drawEdge(ctx, edge, geo, style, { arrow = false, arrowScale = 1 } = {}) {
    if (!geo) return;
    ctx.save();
    ctx.globalAlpha = style.alpha;
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = style.width;
    ctx.lineCap = "round";
    ctx.beginPath();
    if (geo.control) {
      ctx.moveTo(geo.start.x, geo.start.y);
      ctx.quadraticCurveTo(geo.control.x, geo.control.y, geo.end.x, geo.end.y);
    } else {
      ctx.moveTo(geo.start.x, geo.start.y);
      ctx.lineTo(geo.end.x, geo.end.y);
    }
    ctx.stroke();
    if (arrow) {
      const tip = geo.end;
      const base = geo.control
        ? this._quadPoint(geo, 0.92)
        : { x: geo.start.x + (geo.end.x - geo.start.x) * 0.92, y: geo.start.y + (geo.end.y - geo.start.y) * 0.92 };
      const dx = tip.x - base.x;
      const dy = tip.y - base.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const size = 7 * arrowScale;
      ctx.fillStyle = style.stroke;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - ux * size - uy * size * 0.55, tip.y - uy * size + ux * size * 0.55);
      ctx.lineTo(tip.x - ux * size + uy * size * 0.55, tip.y - uy * size - ux * size * 0.55);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  _labelCollides(box, positions, radius) {
    for (const pos of positions.values()) {
      const nodeBox = {
        x: pos.x - radius - 4,
        y: pos.y - radius - 4,
        w: (radius + 4) * 2,
        h: (radius + 4) * 2,
      };
      if (this._boxesOverlap(box, nodeBox)) return true;
    }
    for (const other of this._labelGeometry) {
      if (this._boxesOverlap(box, other)) return true;
    }
    return false;
  }

  _boxesOverlap(a, b) {
    return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
  }

  _drawEdgeLabel(ctx, point, boxW, boxH, text, style) {
    const x = point.x - boxW / 2;
    const y = point.y - boxH / 2;
    const r = Math.min(6, boxH / 2);
    ctx.save();
    ctx.globalAlpha = style.alpha === 1 ? 1 : Math.min(1, style.alpha + 0.25);
    ctx.fillStyle = style.labelBg;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + boxW, y, x + boxW, y + boxH, r);
    ctx.arcTo(x + boxW, y + boxH, x, y + boxH, r);
    ctx.arcTo(x, y + boxH, x, y, r);
    ctx.arcTo(x, y, x + boxW, y, r);
    ctx.closePath();
    ctx.fill();
    if (style.alpha < 1) {
      ctx.strokeStyle = "rgba(150, 235, 208, 0.18)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = style.labelFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, point.x, point.y + 0.5);
    ctx.restore();
  }

  _drawNode(ctx, pos, { node, isStart, isTarget, inTrail, isCurrent, isHover, radius, labelFont, canvasWidth }) {
    const x = pos.x;
    const y = pos.y;
    const r = radius;

    if (isHover || isCurrent) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = isStart ? "#6cf5c8" : isTarget ? "#ffcf70" : "#6cf5c8";
      ctx.beginPath();
      ctx.arc(x, y, r + (isHover ? 8 : 6), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    if (isStart) {
      ctx.fillStyle = "#6cf5c8";
      ctx.strokeStyle = "#b8ffeb";
    } else if (isTarget) {
      ctx.fillStyle = "#ffcf70";
      ctx.strokeStyle = "#ffe0a8";
    } else if (inTrail) {
      ctx.fillStyle = "#123c31";
      ctx.strokeStyle = "#6cf5c8";
    } else {
      ctx.fillStyle = "#0d211c";
      ctx.strokeStyle = "rgba(150, 235, 208, 0.32)";
    }
    ctx.lineWidth = isStart || isTarget ? 2 : 1.4;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (isStart) {
      ctx.fillStyle = "#042017";
      ctx.beginPath();
      const s = r * 0.42;
      ctx.moveTo(x - s * 0.5, y - s);
      ctx.lineTo(x + s, y);
      ctx.lineTo(x - s * 0.5, y + s);
      ctx.closePath();
      ctx.fill();
    } else if (isTarget) {
      ctx.strokeStyle = "#2a1a05";
      ctx.lineWidth = Math.max(2, r * 0.18);
      ctx.beginPath();
      ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.12, 0, Math.PI * 2);
      ctx.fillStyle = "#2a1a05";
      ctx.fill();
    }

    if (inTrail) {
      const index = this.trail.indexOf(node.id);
      if (index > 0) {
        const bx = x + r * 0.72;
        const by = y - r * 0.72;
        ctx.beginPath();
        ctx.arc(bx, by, 7, 0, Math.PI * 2);
        ctx.fillStyle = "#07130f";
        ctx.fill();
        ctx.strokeStyle = "#6cf5c8";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#6cf5c8";
        ctx.font = `500 8px "IBM Plex Mono", ui-monospace, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(index), bx, by + 0.5);
      }
    }
    ctx.restore();

    // Label
    ctx.save();
    ctx.font = `600 ${labelFont}px "Instrument Sans", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const maxW = Math.min(150, Math.max(88, canvasWidth * 0.2));
    const text = this._truncate(node.name, ctx, maxW);
    const labelY = y + r + labelFont * 0.9 + 4;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(4, 12, 10, 0.88)";
    ctx.strokeText(text, x, labelY);
    ctx.fillStyle = inTrail || isHover ? "#eef6f2" : "#cfe0d8";
    ctx.fillText(text, x, labelY);
    ctx.restore();
  }

  _truncate(text, ctx, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
      out = out.slice(0, -1);
    }
    return `${out}…`;
  }
}
