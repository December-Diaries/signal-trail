/**
 * Explorer — pan/zoom/search/detail map of the curated FlyWire central-brain subset.
 */
import { api, escapeHtml, safeUrl } from "./api.js";

const WORLD_W = 1000;
const WORLD_H = 700;
const NEUROTRANSMITTER_COLORS = {
  acetylcholine: "#6cf5c8",
  gaba: "#ff8272",
  glutamate: "#7bd4ff",
  dopamine: "#ffcf70",
  serotonin: "#c7b3ff",
  octopamine: "#ff9bd2",
};
const UNKNOWN_COLOR = "#9db8ae";

export class Explorer {
  constructor({ canvas, wrap, tooltip, searchInput, searchResults, searchWrap, panel, loading, legend, stats, hint, zoomIn, zoomOut, zoomReset, onHashChange, onToast } = {}) {
    this.canvas = canvas;
    this.wrap = wrap;
    this.tooltip = tooltip;
    this.searchInput = searchInput;
    this.searchResults = searchResults;
    this.searchWrap = searchWrap;
    this.panel = panel;
    this.loading = loading;
    this.legend = legend;
    this.stats = stats;
    this.hint = hint;
    this.zoomInButton = zoomIn;
    this.zoomOutButton = zoomOut;
    this.zoomResetButton = zoomReset;
    this.onHashChange = onHashChange || (() => {});
    this.onToast = onToast || (() => {});

    this.ready = false;
    this.loadPromise = null;
    this.nodes = [];
    this.edges = [];
    this.byId = new Map();
    this.adjOut = new Map();
    this.adjIn = new Map();
    this.selectedId = null;
    this.selectedNeuron = null;
    this.hoverIndex = -1;
    this.requestSeq = 0;
    this.camera = { cx: WORLD_W / 2, cy: WORLD_H / 2, scale: 1 };
    this.fitScale = 1;
    this.hasFit = false;
    this.pointers = new Map();
    this.dragging = false;
    this.dragMoved = false;
    this.pinchState = null;
    this._raf = null;
    this._searchTimer = null;
    this._searchSeq = 0;
    this._activeResult = -1;
    this._results = [];

    this._bindEvents();
  }

  // ── data loading ────────────────────────────────────────────────────────
  async ensureLoaded() {
    if (this.ready) return;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = this._load();
    return this.loadPromise;
  }

  async _load() {
    this.loading.hidden = false;
    this.loading.querySelector("span")?.remove();
    this.loading.textContent = "Loading curated circuit…";
    try {
      const manifest = await api.get("/data/manifest.json");
      const overview = await api.get(`/data/${manifest.file}`);
      this.nodes = overview.neurons || [];
      this.edges = overview.edges || [];
      this.byId.clear();
      this.adjOut.clear();
      this.adjIn.clear();
      this.nodes.forEach((node, index) => {
        node.index = index;
        this.byId.set(node.id, node);
        this.adjOut.set(index, []);
        this.adjIn.set(index, []);
      });
      for (const [fromIndex, toIndex, synapses] of this.edges) {
        this.adjOut.get(fromIndex)?.push({ to: toIndex, synapses });
        this.adjIn.get(toIndex)?.push({ from: fromIndex, synapses });
      }
      this._renderStats(overview.stats || {});
      this._renderLegend();
      this._renderQuickPicks();
      this.ready = true;
      this.loading.hidden = true;
      this._fitView();
      this._scheduleDraw();
    } catch (error) {
      console.error("Explorer data failed to load", error);
      this.loading.hidden = false;
      this.loading.textContent = "Explorer data failed to load. Reload the page or try again later.";
      this.onToast("Explorer data failed to load.", "error");
      this.loadPromise = null;
      throw error;
    }
  }

  _renderStats(stats) {
    if (!this.stats) return;
    const neurons = Number(stats.neurons ?? this.nodes.length).toLocaleString();
    const connections = Number(stats.connections ?? this.edges.length).toLocaleString();
    const synapses = Number(stats.synapses ?? 0).toLocaleString();
    this.stats.innerHTML = `
      <div class="stat-chip"><span>Neurons</span><strong>${neurons}</strong></div>
      <div class="stat-chip"><span>Connections</span><strong>${connections}</strong></div>
      <div class="stat-chip"><span>Synapses</span><strong>${synapses}</strong></div>
    `;
  }

  _renderLegend() {
    if (!this.legend) return;
    const counts = new Map();
    for (const node of this.nodes) {
      const key = (node.neurotransmitter || "other").toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const known = ["acetylcholine", "gaba", "glutamate", "dopamine", "serotonin", "octopamine"];
    this.legend.replaceChildren();
    const addChip = (label, color) => {
      const chip = document.createElement("span");
      chip.className = "legend-chip";
      const swatch = document.createElement("i");
      // Set through CSSOM so the strict CSP needs no 'unsafe-inline' styles.
      swatch.style.background = color;
      chip.append(swatch, document.createTextNode(label));
      this.legend.append(chip);
    };
    for (const key of known) {
      if (counts.get(key)) addChip(key, NEUROTRANSMITTER_COLORS[key]);
    }
    const others = [...counts.keys()].filter((key) => !known.includes(key));
    if (others.length) addChip("other", UNKNOWN_COLOR);
  }

  _renderQuickPicks() {
    const picks = [...this.nodes]
      .sort((a, b) => (b.inSynapses + b.outSynapses) - (a.inSynapses + a.outSynapses))
      .slice(0, 6);
    this.panel.innerHTML = `
      <p class="panel-eyebrow">Curated map</p>
      <h2>Find a signal</h2>
      <p class="panel-intro">This map holds ${this.nodes.length.toLocaleString()} central neurons and ${this.edges.length.toLocaleString()} strong connections from the FlyWire FAFB v783 connectome. Search above, or start with one of the most connected neurons.</p>
      <div class="quick-picks">
        <h3>Most connected <span>synapses</span></h3>
        <div class="quick-list">
          ${picks.map((node) => `
            <button class="quick-pick" type="button" data-neuron-id="${escapeHtml(node.id)}">
              <span>${escapeHtml(node.name)}</span>
              <small>${(node.inSynapses + node.outSynapses).toLocaleString()}</small>
            </button>`).join("")}
        </div>
      </div>
      <p class="panel-note">Colors show predicted neurotransmitter. Amber edges are inputs to the selected neuron; mint edges are its outputs.</p>
    `;
    this.panel.querySelectorAll("[data-neuron-id]").forEach((button) => {
      button.addEventListener("click", () => {
        this.openNeuron(button.dataset.neuronId, { updateHash: true, center: true });
      });
    });
  }

  // ── selection ───────────────────────────────────────────────────────────
  async openNeuron(id, { updateHash = false, center = true } = {}) {
    if (!id || !/^\d{1,25}$/.test(String(id))) {
      this.onToast("That neuron ID isn't valid.", "error");
      return false;
    }
    await this.ensureLoaded();
    const seq = ++this.requestSeq;
    this.selectedNeuron = null;
    this.panel.innerHTML = `<div class="panel-loading"><span class="spinner" aria-hidden="true"></span>Loading neuron…</div>`;
    let detail;
    try {
      detail = await api.get(`/api/neurons/${encodeURIComponent(id)}`);
    } catch (error) {
      if (seq !== this.requestSeq) return false;
      this.selectedId = null;
      this.panel.innerHTML = `
        <p class="panel-eyebrow">Not found</p>
        <h2>Neuron unavailable</h2>
        <p class="panel-intro">${escapeHtml(error.message)}</p>
        <p class="panel-note">This curated map covers 649 central neurons from FlyWire FAFB v783. Other neurons exist in the full connectome but aren't shown here.</p>
      `;
      this.onToast(error.message, "error");
      return false;
    }
    if (seq !== this.requestSeq) return false;

    this.selectedId = id;
    this.selectedNeuron = detail.neuron;
    this._renderDetail(detail);
    if (center) this._focusNode(id);
    this._scheduleDraw();
    if (updateHash) this.onHashChange(id);
    return true;
  }

  clearSelection() {
    this.requestSeq += 1;
    this.selectedId = null;
    this.selectedNeuron = null;
    this.hoverIndex = -1;
    this._renderQuickPicks();
    this._scheduleDraw();
  }

  _renderDetail(detail) {
    const neuron = detail.neuron;
    const badges = [];
    if (neuron.superclass) badges.push(neuron.superclass);
    if (neuron.cellClass) badges.push(neuron.cellClass);
    if (neuron.cellSubclass) badges.push(neuron.cellSubclass);
    if (neuron.neurotransmitter) badges.push(neuron.neurotransmitter);
    if (neuron.side) badges.push(neuron.side);
    const rows = (list, direction) => list.map((row) => `
      <button class="conn-row" type="button" data-neuron-id="${escapeHtml(row.id)}">
        <span class="conn-main">
          <span class="conn-name">${escapeHtml(row.name)}</span>
          <span class="conn-sub">${escapeHtml([row.cellType, row.cellClass, row.side].filter(Boolean).join(" · ") || "neuron")}</span>
        </span>
        <span class="conn-weight">${row.synapses}</span>
      </button>`).join("");

    this.panel.innerHTML = `
      <p class="panel-eyebrow">Neuron${neuron.superclass ? ` · ${escapeHtml(neuron.superclass)}` : ""}</p>
      <h2>${escapeHtml(neuron.name)}</h2>
      <div class="neuron-sub">
        <span>Root ID</span>
        <button class="id-copy" type="button" data-copy="${escapeHtml(neuron.id)}">
          ${escapeHtml(neuron.id)}
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor"/><path d="M3 11V3h8" fill="none" stroke="currentColor"/></svg>
        </button>
      </div>
      <div class="badges">${badges.map((badge) => `<span class="badge">${escapeHtml(badge)}</span>`).join("")}</div>
      <p class="neuron-role">${escapeHtml(neuron.role)}</p>
      <div class="stat-grid">
        <div class="stat-box"><span>Outgoing</span><strong>${neuron.outDegree}</strong><small>${neuron.outSynapses} synapses</small></div>
        <div class="stat-box"><span>Incoming</span><strong>${neuron.inDegree}</strong><small>${neuron.inSynapses} synapses</small></div>
      </div>
      <div class="conn-section">
        <h3>Strongest outputs <span>synapses</span></h3>
        <div class="conn-list">${rows(detail.outgoing, "out") || `<p class="conn-empty">No outgoing connections on this board.</p>`}</div>
      </div>
      <div class="conn-section">
        <h3>Strongest inputs <span>synapses</span></h3>
        <div class="conn-list">${rows(detail.incoming, "in") || `<p class="conn-empty">No incoming connections on this board.</p>`}</div>
      </div>
      <p class="panel-note">Curated FlyWire FAFB v783 subset · CC BY 4.0. Connection counts are aggregated synapses, thresholded at 10.</p>
    `;
    this.panel.querySelectorAll("[data-neuron-id]").forEach((button) => {
      button.addEventListener("click", () => {
        this.openNeuron(button.dataset.neuronId, { updateHash: true, center: true });
      });
    });
    const copyButton = this.panel.querySelector("[data-copy]");
    if (copyButton) {
      copyButton.addEventListener("click", async () => {
        const value = copyButton.dataset.copy;
        try {
          await navigator.clipboard.writeText(value);
          this.onToast("Root ID copied.");
        } catch {
          this.onToast("Couldn't copy the ID.", "error");
        }
      });
    }
  }

  // ── search ──────────────────────────────────────────────────────────────
  _bindSearch() {
    const input = this.searchInput;
    input.addEventListener("input", () => {
      const query = input.value.trim();
      clearTimeout(this._searchTimer);
      if (!query) {
        this._hideSearch();
        return;
      }
      this._searchTimer = setTimeout(() => this._runSearch(query), 140);
    });
    input.addEventListener("focus", () => {
      if (this._results.length && input.value.trim()) this._showSearch();
    });
    input.addEventListener("keydown", (event) => {
      if (!this._results.length) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this._setActiveResult((this._activeResult + 1) % this._results.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        this._setActiveResult((this._activeResult - 1 + this._results.length) % this._results.length);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const index = this._activeResult >= 0 ? this._activeResult : 0;
        this._chooseResult(index);
      } else if (event.key === "Escape") {
        this._hideSearch();
      }
    });
    document.addEventListener("pointerdown", (event) => {
      if (this.searchWrap && !this.searchWrap.contains(event.target)) this._hideSearch();
    });
  }

  async _runSearch(query) {
    const seq = ++this._searchSeq;
    try {
      const payload = await api.get(`/api/neurons?q=${encodeURIComponent(query)}&limit=12`);
      if (seq !== this._searchSeq) return;
      this._results = payload.neurons || [];
      this._renderResults();
      this._showSearch();
    } catch (error) {
      if (seq !== this._searchSeq) return;
      this._results = [];
      this.searchResults.innerHTML = `<div class="search-empty">Search is unavailable right now.</div>`;
      this._showSearch();
    }
  }

  _renderResults() {
    if (!this._results.length) {
      this.searchResults.innerHTML = `<div class="search-empty">No neurons match “${escapeHtml(this.searchInput.value.trim())}”.</div>`;
      return;
    }
    this._activeResult = -1;
    this.searchResults.innerHTML = this._results.map((node, index) => `
      <button class="search-result" type="button" role="option" id="sr-${index}" aria-selected="false" data-index="${index}">
        <span class="sr-main">
          <span class="sr-name">${escapeHtml(node.name)}</span>
          <span class="sr-meta">${escapeHtml([node.cellType, node.cellClass, node.side].filter(Boolean).join(" · ") || node.superclass || "neuron")}</span>
        </span>
        <span class="sr-id">${escapeHtml(node.id.slice(-6))}</span>
      </button>`).join("");
    this.searchResults.querySelectorAll(".search-result").forEach((button) => {
      button.addEventListener("click", () => this._chooseResult(Number(button.dataset.index)));
    });
    this.searchInput.setAttribute("aria-expanded", "true");
  }

  _setActiveResult(index) {
    this._activeResult = index;
    this.searchResults.querySelectorAll(".search-result").forEach((button, i) => {
      button.classList.toggle("is-active", i === index);
      button.setAttribute("aria-selected", i === index ? "true" : "false");
    });
    this.searchInput.setAttribute("aria-activedescendant", `sr-${index}`);
  }

  async _chooseResult(index) {
    const node = this._results[index];
    if (!node) return;
    this.searchInput.value = node.name;
    this._hideSearch();
    await this.openNeuron(node.id, { updateHash: true, center: true });
  }

  _showSearch() {
    this.searchResults.hidden = false;
    this.searchInput.setAttribute("aria-expanded", "true");
  }

  _hideSearch() {
    this.searchResults.hidden = true;
    this.searchResults.innerHTML = "";
    this._results = [];
    this._activeResult = -1;
    this.searchInput.setAttribute("aria-expanded", "false");
    this.searchInput.removeAttribute("aria-activedescendant");
  }

  // ── camera / drawing ────────────────────────────────────────────────────
  _bindEvents() {
    this._bindSearch();
    this.canvas.addEventListener("pointerdown", (event) => this._onPointerDown(event));
    this.canvas.addEventListener("pointermove", (event) => this._onPointerMove(event));
    this.canvas.addEventListener("pointerup", (event) => this._onPointerUp(event));
    this.canvas.addEventListener("pointercancel", (event) => this._onPointerUp(event));
    this.canvas.addEventListener("pointerleave", () => {
      if (!this.pointers.size) this._setHover(-1, null);
    });
    this.canvas.addEventListener("wheel", (event) => this._onWheel(event), { passive: false });
    this.canvas.addEventListener("keydown", (event) => this._onKey(event));

    this.zoomInButton?.addEventListener("click", () => this._zoomBy(1.35));
    this.zoomOutButton?.addEventListener("click", () => this._zoomBy(1 / 1.35));
    this.zoomResetButton?.addEventListener("click", () => this._fitView());

    if (typeof ResizeObserver !== "undefined") {
      this._resizeObserver = new ResizeObserver(() => this._handleResize());
      this._resizeObserver.observe(this.wrap);
    }
    window.addEventListener("resize", () => this._handleResize());
  }

  _handleResize() {
    const w = this.wrap.clientWidth;
    const h = this.wrap.clientHeight;
    if (!w || !h) return;
    if (!this.hasFit) {
      this._fitView();
      return;
    }
    const oldFit = this.fitScale;
    this._computeFit();
    if (Math.abs(this.camera.scale - oldFit) < 1e-6) {
      this._fitView();
    } else {
      this._clampCamera();
      this._scheduleDraw();
    }
  }

  _computeFit() {
    const w = this.wrap.clientWidth;
    const h = this.wrap.clientHeight;
    const pad = 26;
    this.fitScale = Math.max(0.0001, Math.min((w - pad * 2) / WORLD_W, (h - pad * 2) / WORLD_H));
  }

  _fitView() {
    this._computeFit();
    this.camera = { cx: WORLD_W / 2, cy: WORLD_H / 2, scale: this.fitScale };
    this.hasFit = true;
    this._scheduleDraw();
  }

  _zoomBy(factor, center = null) {
    const w = this.wrap.clientWidth;
    const h = this.wrap.clientHeight;
    const point = center || { x: w / 2, y: h / 2 };
    const world = this._screenToWorld(point);
    this.camera.scale = Math.min(this.fitScale * 14, Math.max(this.fitScale * 0.8, this.camera.scale * factor));
    this.camera.cx = world.x - (point.x - w / 2) / this.camera.scale;
    this.camera.cy = world.y - (point.y - h / 2) / this.camera.scale;
    this._clampCamera();
    this._scheduleDraw();
  }

  _onWheel(event) {
    event.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const factor = Math.exp(-event.deltaY * 0.0012);
    this._zoomBy(factor, point);
  }

  _onKey(event) {
    const panStep = 42;
    const zoomStep = 1.25;
    switch (event.key) {
      case "ArrowLeft":
        this.camera.cx -= panStep / this.camera.scale;
        break;
      case "ArrowRight":
        this.camera.cx += panStep / this.camera.scale;
        break;
      case "ArrowUp":
        this.camera.cy -= panStep / this.camera.scale;
        break;
      case "ArrowDown":
        this.camera.cy += panStep / this.camera.scale;
        break;
      case "+":
      case "=":
        this._zoomBy(zoomStep);
        break;
      case "-":
      case "_":
        this._zoomBy(1 / zoomStep);
        break;
      case "0":
        this._fitView();
        break;
      default:
        return;
    }
    event.preventDefault();
    this._clampCamera();
    this._scheduleDraw();
  }

  _onPointerDown(event) {
    this.canvas.setPointerCapture?.(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 1) {
      this.dragging = true;
      this.dragMoved = false;
      this.dragDistance = 0;
    } else if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchState = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        scale: this.camera.scale,
        cam: { ...this.camera },
      };
      this.dragging = false;
    }
  }

  _onPointerMove(event) {
    // Keep the previous position for drag deltas before overwriting it.
    const previous = this.pointers.get(event.pointerId);
    if (previous) {
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (this.pointers.size === 2 && this.pinchState) {
      const [a, b] = [...this.pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const factor = distance / (this.pinchState.distance || 1);
      const rect = this.canvas.getBoundingClientRect();
      const point = { x: center.x - rect.left, y: center.y - rect.top };
      const world = this._screenToWorld(point, this.pinchState.cam);
      this.camera.scale = Math.min(this.fitScale * 14, Math.max(this.fitScale * 0.8, this.pinchState.cam.scale * factor));
      this.camera.cx = world.x - (point.x - this.canvas.clientWidth / 2) / this.camera.scale;
      this.camera.cy = world.y - (point.y - this.canvas.clientHeight / 2) / this.camera.scale;
      this.dragMoved = true;
      this._clampCamera();
      this._scheduleDraw();
      return;
    }
    if (this.dragging && this.pointers.size === 1 && previous) {
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      this.dragDistance = (this.dragDistance || 0) + Math.hypot(dx, dy);
      if (this.dragDistance > 4) this.dragMoved = true;
      this.camera.cx -= dx / this.camera.scale;
      this.camera.cy -= dy / this.camera.scale;
      this._clampCamera();
      this._scheduleDraw();
      return;
    }
    if (!this.pointers.size) {
      const rect = this.canvas.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const index = this._nodeAt(point);
      this._setHover(index, point);
    }
  }

  _onPointerUp(event) {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinchState = null;
    if (this.pointers.size === 1) {
      // One finger lifted after a pinch: continue panning with the remaining
      // pointer without treating the gesture as a click on a neuron.
      this.dragging = true;
      this.dragMoved = true;
    }
    if (!this.pointers.size) {
      if (this.dragging && !this.dragMoved) {
        const rect = this.canvas.getBoundingClientRect();
        const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        const index = this._nodeAt(point);
        if (index >= 0) {
          const node = this.nodes[index];
          this.openNeuron(node.id, { updateHash: true, center: false });
        }
      }
      this.dragging = false;
      this.dragMoved = false;
      this.dragDistance = 0;
    }
  }

  _nodeAt(point) {
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.nodes.length; i += 1) {
      const screen = this._worldToScreen(this.nodes[i]);
      const radius = this._nodeRadius();
      const d = Math.hypot(screen.x - point.x, screen.y - point.y);
      if (d <= radius + 6 && d < bestDist) {
        best = i;
        bestDist = d;
      }
    }
    return best;
  }

  _nodeRadius() {
    const zoom = this.camera.scale / this.fitScale;
    const base = 2.4 + Math.pow(Math.max(1, zoom), 0.45) * 0.8;
    return Math.min(8, base);
  }

  _setHover(index, point) {
    if (index !== this.hoverIndex) {
      this.hoverIndex = index;
      this._scheduleDraw();
    }
    this.canvas.style.cursor = index >= 0 ? "pointer" : "";
    this._updateTooltip(index, point);
  }

  _updateTooltip(index, point) {
    const tooltip = this.tooltip;
    if (!tooltip) return;
    if (index < 0 || !this.nodes[index]) {
      tooltip.hidden = true;
      tooltip.innerHTML = "";
      return;
    }
    const node = this.nodes[index];
    const meta = [node.cellType, node.cellClass, node.neurotransmitter, node.side]
      .filter(Boolean)
      .join(" · ");
    tooltip.innerHTML = `
      <strong>${escapeHtml(node.name)}</strong>
      <div class="tip-meta">${escapeHtml(meta)}</div>
      <div class="tip-id">${escapeHtml(node.id)} · ${(node.inSynapses + node.outSynapses).toLocaleString()} synapses</div>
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

  _worldToScreen(node) {
    return {
      x: this.canvas.clientWidth / 2 + (node.x - this.camera.cx) * this.camera.scale,
      y: this.canvas.clientHeight / 2 + (node.y - this.camera.cy) * this.camera.scale,
    };
  }

  _screenToWorld(point, cam = this.camera) {
    return {
      x: cam.cx + (point.x - this.canvas.clientWidth / 2) / cam.scale,
      y: cam.cy + (point.y - this.canvas.clientHeight / 2) / cam.scale,
    };
  }

  _clampCamera() {
    this.camera.cx = Math.min(WORLD_W + 60, Math.max(-60, this.camera.cx));
    this.camera.cy = Math.min(WORLD_H + 60, Math.max(-60, this.camera.cy));
  }

  _focusNode(id) {
    const node = this.byId.get(id);
    if (!node) return;
    const targetScale = Math.max(this.camera.scale, this.fitScale * 2.4);
    const target = { cx: node.x, cy: node.y, scale: targetScale };
    const start = { ...this.camera };
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 320;
    if (!duration) {
      this.camera = target;
      this._clampCamera();
      this._scheduleDraw();
      return;
    }
    const startAt = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      const t = Math.min(1, (now - startAt) / duration);
      this.camera.cx = start.cx + (target.cx - start.cx) * ease(t);
      this.camera.cy = start.cy + (target.cy - start.cy) * ease(t);
      this.camera.scale = start.scale + (target.scale - start.scale) * ease(t);
      this._clampCamera();
      this._scheduleDraw();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  _scheduleDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.draw();
    });
  }

  refresh() {
    this._handleResize();
    this._scheduleDraw();
  }

  draw() {
    if (!this.ready) return;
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

    const zoom = this.camera.scale / this.fitScale;
    const nodeRadius = this._nodeRadius();
    const selected = this.selectedId ? this.byId.get(this.selectedId) : null;
    const selectedNeighbors = new Set();
    if (selected) {
      const index = selected.index;
      for (const conn of this.adjOut.get(index) || []) selectedNeighbors.add(conn.to);
      for (const conn of this.adjIn.get(index) || []) selectedNeighbors.add(conn.from);
    }

    // Edges in weight buckets so we can batch strokes.
    const buckets = [[], [], []];
    for (const [fromIndex, toIndex, synapses] of this.edges) {
      const a = this.nodes[fromIndex];
      const b = this.nodes[toIndex];
      const sa = this._worldToScreen(a);
      const sb = this._worldToScreen(b);
      const margin = 60;
      if ((sa.x < -margin && sb.x < -margin) || (sa.x > w + margin && sb.x > w + margin) ||
          (sa.y < -margin && sb.y < -margin) || (sa.y > h + margin && sb.y > h + margin)) continue;
      const bucket = synapses >= 80 ? 2 : synapses >= 30 ? 1 : 0;
      buckets[bucket].push([sa, sb]);
    }
    const bucketStyle = [
      { color: "rgba(110, 205, 180, 0.08)", width: Math.max(0.4, 0.5 + zoom * 0.05) },
      { color: "rgba(110, 205, 180, 0.13)", width: Math.max(0.5, 0.7 + zoom * 0.06) },
      { color: "rgba(110, 205, 180, 0.2)", width: Math.max(0.6, 0.9 + zoom * 0.07) },
    ];
    buckets.forEach((bucket, i) => {
      if (!bucket.length) return;
      const style = bucketStyle[i];
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.width;
      ctx.beginPath();
      for (const [a, b] of bucket) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    });

    // Highlight selected node's incident edges.
    if (selected) {
      const selectedIndex = selected.index;
      const drawIncident = (conns, fromIsSelected, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (const conn of conns) {
          const otherIndex = fromIsSelected ? conn.to : conn.from;
          const a = this._worldToScreen(this.nodes[fromIsSelected ? selectedIndex : otherIndex]);
          const b = this._worldToScreen(this.nodes[fromIsSelected ? otherIndex : selectedIndex]);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
      };
      drawIncident(this.adjOut.get(selectedIndex) || [], true, "rgba(108, 245, 200, 0.85)");
      drawIncident(this.adjIn.get(selectedIndex) || [], false, "rgba(255, 207, 112, 0.7)");
    }

    // Nodes.
    const labels = [];
    for (let i = 0; i < this.nodes.length; i += 1) {
      const node = this.nodes[i];
      const screen = this._worldToScreen(node);
      if (screen.x < -20 || screen.x > w + 20 || screen.y < -20 || screen.y > h + 20) continue;
      const isSelected = selected && node.id === selected.id;
      const isHover = i === this.hoverIndex;
      const color = NEUROTRANSMITTER_COLORS[(node.neurotransmitter || "").toLowerCase()] || UNKNOWN_COLOR;
      const radius = isSelected ? nodeRadius * 1.8 : isHover ? nodeRadius * 1.4 : nodeRadius;
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.globalAlpha = isSelected || isHover ? 1 : selectedNeighbors.has(node.index) ? 0.95 : 0.82;
      ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (isSelected || isHover) {
        ctx.beginPath();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.4;
        ctx.arc(screen.x, screen.y, radius + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (zoom >= 2.6) labels.push({ node, screen, isSelected, isHover });
    }

    if (labels.length) {
      ctx.font = `500 11px "Instrument Sans", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const { node, screen, isSelected, isHover } of labels) {
        const text = node.name.length > 18 ? `${node.name.slice(0, 17)}…` : node.name;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(4, 12, 10, 0.85)";
        ctx.strokeText(text, screen.x, screen.y - nodeRadius - 10);
        ctx.fillStyle = isSelected || isHover ? "#ffffff" : "#dcefe6";
        ctx.fillText(text, screen.x, screen.y - nodeRadius - 10);
      }
    }
  }
}
