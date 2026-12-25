/**
 * App shell: routing, identity, daily puzzle flow, leaderboard, toasts.
 */
import { api, escapeHtml, safeUrl } from "./api.js";
import { PuzzleBoard } from "./board.js";
import { Explorer } from "./explorer.js";

const els = {
  tabs: document.querySelectorAll("[data-view-link]"),
  playView: document.getElementById("view-play"),
  explorerView: document.getElementById("view-explorer"),
  identityButton: document.getElementById("identity-button"),
  identityMenu: document.getElementById("identity-menu"),
  identityAvatar: document.getElementById("identity-avatar"),
  identityLabel: document.getElementById("identity-label"),
  playError: document.getElementById("play-error"),
  playErrorTitle: document.getElementById("play-error-title"),
  playErrorMessage: document.getElementById("play-error-message"),
  playRetry: document.getElementById("play-retry"),
  playLayout: document.getElementById("play-layout"),
  puzzleEyebrow: document.getElementById("puzzle-eyebrow"),
  metaNumber: document.getElementById("meta-number"),
  metaReset: document.getElementById("meta-reset"),
  boardCanvas: document.getElementById("board-canvas"),
  boardWrap: document.getElementById("board-wrap"),
  boardTooltip: document.getElementById("board-tooltip"),
  practiceBanner: document.getElementById("practice-banner"),
  exitPractice: document.getElementById("exit-practice"),
  boardMode: document.getElementById("board-mode"),
  trailStrip: document.getElementById("trail-strip"),
  btnUndo: document.getElementById("btn-undo"),
  btnClear: document.getElementById("btn-clear"),
  accessibleOptions: document.getElementById("accessible-options"),
  accessibleTrail: document.getElementById("accessible-trail"),
  difficultyChip: document.getElementById("difficulty-chip"),
  budgetChip: document.getElementById("budget-chip"),
  puzzleTitle: document.getElementById("puzzle-title"),
  puzzleBlurb: document.getElementById("puzzle-blurb"),
  hudStrength: document.getElementById("hud-strength"),
  hudHops: document.getElementById("hud-hops"),
  hudMaxHops: document.getElementById("hud-max-hops"),
  hopPips: document.getElementById("hop-pips"),
  hudHint: document.getElementById("hud-hint"),
  btnSend: document.getElementById("btn-send"),
  btnSendLabel: document.getElementById("btn-send-label"),
  sendFineprint: document.getElementById("send-fineprint"),
  resultCard: document.getElementById("result-card"),
  leaderboardList: document.getElementById("leaderboard-list"),
  lbSummary: document.getElementById("lb-summary"),
  lbRefresh: document.getElementById("btn-refresh-board"),
  identityCta: document.getElementById("identity-cta"),
  explorerSearch: document.getElementById("explorer-search"),
  searchResults: document.getElementById("search-results"),
  searchWrap: document.querySelector(".search-wrap"),
  explorerCanvas: document.getElementById("explorer-canvas"),
  explorerWrap: document.getElementById("explorer-wrap"),
  explorerTooltip: document.getElementById("explorer-tooltip"),
  explorerPanel: document.getElementById("neuron-panel"),
  explorerLoading: document.getElementById("explorer-loading"),
  explorerLegend: document.getElementById("explorer-legend"),
  explorerStats: document.getElementById("explorer-stats"),
  explorerHint: document.getElementById("explorer-hint"),
  zoomIn: document.getElementById("zoom-in"),
  zoomOut: document.getElementById("zoom-out"),
  zoomReset: document.getElementById("zoom-reset"),
  toastStack: document.getElementById("toast-stack"),
};

const state = {
  view: "play",
  today: null,
  attempt: null,
  player: null,
  config: null,
  practiceMode: false,
  leaderboard: null,
  countdownTimer: null,
  countdownExpired: false,
  board: null,
  explorer: null,
};

// ── utilities ─────────────────────────────────────────────────────────────
function toast(message, tone = "default") {
  const node = document.createElement("div");
  node.className = `toast${tone === "error" ? " is-error" : ""}`;
  node.textContent = message;
  els.toastStack.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

function showNode(node, visible) {
  if (!node) return;
  if (visible) node.removeAttribute("hidden");
  else node.setAttribute("hidden", "");
}

function showView(view) {
  state.view = view;
  showNode(els.playView, view === "play");
  showNode(els.explorerView, view === "explorer");
  els.tabs.forEach((tab) => {
    const isActive = tab.dataset.viewLink === view;
    tab.classList.toggle("is-active", isActive);
    if (isActive) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  document.title = view === "explorer"
    ? "Explorer — Signal Trail"
    : "Signal Trail — a daily connectome puzzle";
  if (view === "explorer") {
    // Explorer canvas may have been hidden while sizing; refresh now that it's visible.
    requestAnimationFrame(() => state.explorer?.refresh());
  }
}

async function handleRoute() {
  const hash = window.location.hash || "#play";
  if (hash.startsWith("#explorer")) {
    showView("explorer");
    try {
      await state.explorer.ensureLoaded();
    } catch (error) {
      // Explorer already surfaced the error in its own panel.
      return;
    }
    const id = hash.slice("#explorer".length).replace(/^\//, "");
    if (id) {
      await state.explorer.openNeuron(id, { updateHash: false, center: true });
    } else {
      state.explorer.clearSelection();
    }
    state.explorer.refresh();
  } else {
    showView("play");
  }
}

function updateHashForNeuron(id) {
  const target = `#explorer/${id}`;
  if (window.location.hash !== target) {
    history.pushState(null, "", target);
  }
}

// ── identity ──────────────────────────────────────────────────────────────
function renderIdentity() {
  const player = state.player;
  const config = state.config;
  const githubEnabled = Boolean(config?.githubAuthEnabled);
  const devEnabled = Boolean(config?.devLoginEnabled);
  const avatarUrl = player?.avatarUrl ? safeUrl(player.avatarUrl) : "";

  if (player && !player.isAnonymous && player.githubLogin) {
    els.identityLabel.textContent = player.githubLogin;
    els.identityAvatar.classList.remove("is-guest");
    els.identityAvatar.innerHTML = avatarUrl
      ? `<img src="${escapeHtml(avatarUrl)}" alt="" />`
      : escapeHtml(player.githubLogin.slice(0, 1).toUpperCase());
  } else {
    els.identityLabel.textContent = "Guest";
    els.identityAvatar.classList.add("is-guest");
    els.identityAvatar.textContent = "G";
  }

  const menu = els.identityMenu;
  const items = [];
  if (player && !player.isAnonymous && player.githubLogin) {
    items.push(`<p class="menu-title">Signed in</p>`);
    items.push(`<p class="menu-note">Your signals are saved under <strong>${escapeHtml(player.githubLogin)}</strong> across devices.</p>`);
    if (githubEnabled) {
      items.push(`<a class="menu-item" href="/api/auth/github"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a7 7 0 00-2.2 13.65c.35.06.48-.15.48-.33v-1.2c-1.95.42-2.36-.94-2.36-.94-.32-.8-.78-1.02-.78-1.02-.64-.44.05-.43.05-.43.7.05 1.08.72 1.08.72.63 1.08 1.65.77 2.05.59.06-.46.25-.77.45-.95-1.56-.18-3.2-.78-3.2-3.47 0-.77.27-1.4.72-1.89-.07-.18-.31-.9.07-1.87 0 0 .59-.19 1.92.72a6.6 6.6 0 013.5 0c1.33-.91 1.92-.72 1.92-.72.38.97.14 1.69.07 1.87.45.49.72 1.12.72 1.89 0 2.7-1.64 3.29-3.2 3.47.26.22.49.65.49 1.32v1.96c0 .18.13.39.49.33A7 7 0 008 1z" fill="currentColor"/></svg>Switch account</a>`);
    }
    items.push(`<button class="menu-item is-danger" type="button" id="menu-signout">Sign out</button>`);
  } else {
    items.push(`<p class="menu-title">Guest player</p>`);
    items.push(`<p class="menu-note">You're playing as a guest. Signals still count, but a GitHub name keeps them recognizable.</p>`);
    if (githubEnabled) {
      items.push(`<a class="menu-item" href="/api/auth/github"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a7 7 0 00-2.2 13.65c.35.06.48-.15.48-.33v-1.2c-1.95.42-2.36-.94-2.36-.94-.32-.8-.78-1.02-.78-1.02-.64-.44.05-.43.05-.43.7.05 1.08.72 1.08.72.63 1.08 1.65.77 2.05.59.06-.46.25-.77.45-.95-1.56-.18-3.2-.78-3.2-3.47 0-.77.27-1.4.72-1.89-.07-.18-.31-.9.07-1.87 0 0 .59-.19 1.92.72a6.6 6.6 0 013.5 0c1.33-.91 1.92-.72 1.92-.72.38.97.14 1.69.07 1.87.45.49.72 1.12.72 1.89 0 2.7-1.64 3.29-3.2 3.47.26.22.49.65.49 1.32v1.96c0 .18.13.39.49.33A7 7 0 008 1z" fill="currentColor"/></svg>Continue with GitHub</a>`);
    }
    if (devEnabled) {
      items.push(`
        <form id="dev-login-form" class="dev-login">
          <label for="dev-login-input">Dev sign-in (local only)</label>
          <div class="dev-login-row">
            <input id="dev-login-input" type="text" value="demo-player" autocomplete="off" spellcheck="false" />
            <button class="btn btn-secondary btn-small" type="submit">Sign in</button>
          </div>
        </form>`);
    }
    if (!githubEnabled && !devEnabled) {
      items.push(`<p class="menu-note">Sign-in isn't configured on this deployment. Guest scores still count.</p>`);
    }
  }
  menu.innerHTML = items.join("");

  const signOut = menu.querySelector("#menu-signout");
  signOut?.addEventListener("click", async () => {
    closeIdentityMenu();
    await signOutPlayer();
  });
  const devForm = menu.querySelector("#dev-login-form");
  devForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const login = devForm.querySelector("input").value.trim() || "demo-player";
    closeIdentityMenu();
    try {
      await api.post("/api/auth/dev", { login });
      await loadToday({ silent: true });
      await loadLeaderboard();
      toast(`Signed in as ${login}.`);
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function openIdentityMenu() {
  els.identityMenu.hidden = false;
  els.identityButton.setAttribute("aria-expanded", "true");
}

function closeIdentityMenu() {
  els.identityMenu.hidden = true;
  els.identityButton.setAttribute("aria-expanded", "false");
}

function toggleIdentityMenu() {
  if (els.identityMenu.hidden) openIdentityMenu();
  else closeIdentityMenu();
}

async function signOutPlayer() {
  try {
    await api.post("/api/auth/logout");
    state.practiceMode = false;
    await loadToday({ silent: true });
    await loadLeaderboard();
    toast("Signed out. A fresh guest session started.");
  } catch (error) {
    toast(error.message, "error");
  }
}

// ── today / puzzle ────────────────────────────────────────────────────────
async function loadToday({ silent = false } = {}) {
  if (!silent) {
    showNode(els.playLayout, false);
    showNode(els.playError, false);
    els.puzzleTitle.textContent = "Loading today's circuit…";
    els.puzzleBlurb.textContent = "";
  }
  try {
    const [config, payload] = await Promise.all([
      state.config ? Promise.resolve(state.config) : api.get("/api/config"),
      api.get("/api/today"),
    ]);
    state.config = config;
    state.today = payload;
    state.attempt = payload.attempt;
    state.player = payload.player;
    state.practiceMode = false;
    renderIdentity();
    renderToday();
    renderLeaderboardSummary();
    startCountdown();
    await loadLeaderboard();
  } catch (error) {
    console.error("today load failed", error);
    if (!silent) {
      els.playErrorTitle.textContent = "Couldn't load today's circuit.";
      els.playErrorMessage.textContent = error.message;
      showNode(els.playError, true);
      showNode(els.playLayout, false);
      els.puzzleTitle.textContent = "Circuit unavailable";
    }
    toast(error.message, "error");
  }
}

function renderToday() {
  const { puzzle, player, attempt } = state.today;
  showNode(els.playError, false);
  showNode(els.playLayout, true);
  els.puzzleEyebrow.textContent = `Daily circuit · ${state.today.day}`;
  els.metaNumber.textContent = `#${state.today.puzzleNumber}`;
  els.difficultyChip.textContent = puzzle.difficulty;
  els.difficultyChip.dataset.difficulty = puzzle.difficulty;
  els.budgetChip.textContent = `${puzzle.maxHops} hop cap · ${puzzle.nodeCount} neurons`;
  els.puzzleTitle.textContent = puzzle.title;
  els.puzzleBlurb.textContent = puzzle.blurb;
  state.board.setPuzzle(puzzle);
  if (attempt) {
    state.board.setMode("review", attempt.path);
  }
  renderBoardUi(state.board.getState());
  renderResultCard();
  renderIdentityCta();
}

function renderBoardUi(boardState) {
  if (!boardState?.ready) return;
  const isPractice = boardState.mode === "practice";
  const isReview = boardState.mode === "review";

  els.hudStrength.textContent = boardState.strength ?? "—";
  els.hudStrength.classList.toggle("is-empty", boardState.strength === null);
  els.hudHops.textContent = boardState.hops;
  els.hudMaxHops.textContent = boardState.maxHops;
  renderHopPips(boardState);

  // Hint copy
  const optimal = state.attempt ? {
    strength: state.attempt.optimalStrength,
    hops: state.attempt.optimalHops,
  } : null;
  if (isReview) {
    els.hudHint.textContent = "Official signal locked. Switch to practice in the result card to keep exploring.";
    els.hudHint.className = "hud-hint";
  } else if (isPractice && boardState.complete) {
    if (optimal && boardState.strength === optimal.strength && boardState.hops === optimal.hops) {
      els.hudHint.textContent = "Practice: you matched the board maximum exactly.";
      els.hudHint.className = "hud-hint is-good";
    } else if (optimal && boardState.strength === optimal.strength) {
      els.hudHint.textContent = `Practice: top strength matched — try it in ${optimal.hops} hops.`;
      els.hudHint.className = "hud-hint is-good";
    } else if (optimal) {
      els.hudHint.textContent = `Practice: ${optimal.strength - (boardState.strength ?? 0)} synapses short of the ${optimal.strength} maximum.`;
      els.hudHint.className = "hud-hint is-warn";
    }
  } else if (boardState.complete) {
    els.hudHint.textContent = `Signal ready — ${boardState.hops} hops, weakest link ${boardState.strength}. Send when you're sure.`;
    els.hudHint.className = "hud-hint is-good";
  } else if (boardState.hops >= boardState.maxHops) {
    els.hudHint.textContent = "Hop cap reached. Undo or clear to find a stronger route.";
    els.hudHint.className = "hud-hint is-warn";
  } else if (boardState.hops === 0) {
    els.hudHint.textContent = "Start at the green neuron. Follow arrows and keep the weakest link as strong as you can.";
    els.hudHint.className = "hud-hint";
  } else {
    const current = boardState.trail[boardState.trail.length - 1];
    const node = state.today.puzzle.nodes.find((n) => n.id === current);
    els.hudHint.textContent = `At ${node?.name ?? "the current neuron"} — ${boardState.maxHops - boardState.hops} hop(s) left.`;
    els.hudHint.className = "hud-hint";
  }

  // Board mode tag
  els.boardMode.textContent = isReview ? "Official signal locked" : isPractice ? "Practice mode" : "Building trail";
  els.boardMode.className = `board-mode${isPractice ? " is-practice" : isReview ? " is-locked" : ""}`;

  // Practice banner
  showNode(els.practiceBanner, isPractice);

  // Buttons
  els.btnUndo.disabled = !boardState.canUndo;
  els.btnClear.disabled = !boardState.canClear;
  const canSend = boardState.complete && boardState.mode === "build";
  els.btnSend.disabled = !canSend;
  showNode(els.btnSend, !isReview && !isPractice);
  showNode(els.sendFineprint, !isReview && !isPractice);
  els.btnSendLabel.textContent = state.attempt ? "Signal sent" : "Send Signal";

  renderTrailStrip(boardState);
  renderAccessibleBoard(boardState);
}

function renderHopPips(boardState) {
  const pips = [];
  for (let i = 0; i < boardState.maxHops; i += 1) {
    const filled = i < boardState.hops;
    const current = filled && i === boardState.hops - 1 && boardState.hops >= boardState.maxHops && !boardState.complete;
    pips.push(`<i class="pip${filled ? " is-filled" : ""}${current ? " is-current" : ""}"></i>`);
  }
  els.hopPips.innerHTML = pips.join("");
}

function renderTrailStrip(boardState) {
  const nodes = state.today.puzzle.nodes;
  const chips = [];
  boardState.trail.forEach((id, index) => {
    const node = nodes.find((n) => n.id === id);
    const name = node?.name ?? id;
    const classes = ["trail-chip"];
    if (index === 0) classes.push("is-start");
    if (id === state.today.puzzle.targetId) classes.push("is-target");
    if (boardState.weakestIndex >= 0 && index === boardState.weakestIndex + 1) classes.push("is-weakest");
    chips.push(`<span class="${classes.join(" ")}" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`);
    if (index < boardState.trail.length - 1) {
      const weight = state.board.edgeWeight(id, boardState.trail[index + 1]);
      const isWeakest = boardState.weakestIndex === index;
      chips.push(`<span class="trail-edge${isWeakest ? " is-weakest" : ""}" title="${weight ?? "?"} synapses">${weight ?? "?"}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6M7 3l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`);
    }
  });
  els.trailStrip.innerHTML = chips.join("");
}

function renderAccessibleBoard(boardState) {
  const puzzle = state.today.puzzle;
  const nodesById = new Map(puzzle.nodes.map((n) => [n.id, n]));
  const name = (id) => nodesById.get(id)?.name ?? id;
  const options = [];
  if (boardState.mode === "review") {
    els.accessibleOptions.innerHTML = `<p class="accessible-choice-note">Official signal locked. Use the result card to switch to practice mode.</p>`;
  } else if (boardState.complete) {
    els.accessibleOptions.innerHTML = `<p class="accessible-choice-note">Trail complete. Undo, clear, or jump back to an earlier neuron to change it.</p>`;
  } else if (boardState.hops >= boardState.maxHops) {
    els.accessibleOptions.innerHTML = `<p class="accessible-choice-note">Hop limit reached. Undo or clear to keep exploring.</p>`;
  } else {
    const current = boardState.currentId;
    const outgoing = puzzle.edges
      .filter((edge) => edge.from === current && !boardState.trail.includes(edge.to))
      .sort((a, b) => b.synapses - a.synapses);
    if (!outgoing.length) {
      els.accessibleOptions.innerHTML = `<p class="accessible-choice-note">No unvisited outgoing edges from ${escapeHtml(name(current))}.</p>`;
    } else {
      els.accessibleOptions.innerHTML = outgoing.map((edge) => `
        <button class="accessible-option" type="button" data-target="${escapeHtml(edge.to)}">
          → ${escapeHtml(name(edge.to))} <b>${edge.synapses}</b>
        </button>`).join("");
      els.accessibleOptions.querySelectorAll("[data-target]").forEach((button) => {
        button.addEventListener("click", () => state.board.addNode(button.dataset.target));
      });
    }
  }

  const trailItems = boardState.trail.map((id, index) => {
    const isLast = index === boardState.trail.length - 1;
    const weight = index > 0 ? state.board.edgeWeight(boardState.trail[index - 1], id) : null;
    const button = !isLast && boardState.mode !== "review"
      ? `<button type="button" data-jump="${index}">${escapeHtml(name(id))}</button>`
      : escapeHtml(name(id));
    return `<li>${button}${weight !== null ? ` <span class="at-edge">${weight} synapses</span>` : ""}</li>`;
  });
  els.accessibleTrail.innerHTML = trailItems.join("");
  els.accessibleTrail.querySelectorAll("[data-jump]").forEach((button) => {
    button.addEventListener("click", () => state.board.jumpTo(Number(button.dataset.jump)));
  });
}

// ── submit / result ───────────────────────────────────────────────────────
async function submitTrail() {
  const boardState = state.board.getState();
  if (!boardState.complete || boardState.mode !== "build") return;
  els.btnSend.disabled = true;
  els.btnSend.classList.add("is-sending");
  els.btnSendLabel.textContent = "Sending…";
  try {
    const payload = await api.post("/api/today/submit", { path: boardState.trail });
    state.attempt = payload.attempt;
    state.board.setMode("review", state.attempt.path);
    renderBoardUi(state.board.getState());
    renderResultCard();
    renderIdentityCta();
    await loadLeaderboard();
    toast("Signal sent. Practice is open.");
  } catch (error) {
    if (error.code === "already_submitted" && error.payload?.attempt) {
      state.attempt = error.payload.attempt;
      state.board.setMode("review", state.attempt.path);
      renderBoardUi(state.board.getState());
      renderResultCard();
      renderIdentityCta();
      await loadLeaderboard();
      toast("You already sent today's official signal.");
    } else {
      toast(error.message, "error");
      renderBoardUi(state.board.getState());
    }
  } finally {
    els.btnSend.classList.remove("is-sending");
  }
}

function enterPractice() {
  state.practiceMode = true;
  state.board.setMode("practice", [state.today.puzzle.startId]);
  renderBoardUi(state.board.getState());
  renderResultCard();
}

function exitPractice() {
  state.practiceMode = false;
  state.board.setMode("review", state.attempt?.path ?? [state.today.puzzle.startId]);
  renderBoardUi(state.board.getState());
  renderResultCard();
}

function renderResultCard() {
  const attempt = state.attempt;
  const card = els.resultCard;
  if (!attempt) {
    showNode(card, false);
    card.innerHTML = "";
    return;
  }
  showNode(card, true);
  const matchedBest = attempt.strength === attempt.optimalStrength && attempt.hops === attempt.optimalHops;
  const matchedStrength = attempt.strength === attempt.optimalStrength;
  const headline = matchedBest
    ? "Board maximum matched — optimal in strength and hops."
    : matchedStrength
      ? `Top strength matched. The cleanest route does it in ${attempt.optimalHops} hops.`
      : `${attempt.optimalStrength - attempt.strength} synapses short of the ${attempt.optimalStrength} maximum.`;

  const practiceBlock = state.practiceMode ? renderPracticeBlock() : "";
  const actions = [];
  actions.push(`<button class="btn btn-secondary" type="button" id="btn-share">Copy result</button>`);
  actions.push(state.practiceMode
    ? `<button class="btn btn-primary" type="button" id="btn-toggle-practice">Back to official result</button>`
    : `<button class="btn btn-primary" type="button" id="btn-toggle-practice">Practice board</button>`);

  card.innerHTML = `
    <p class="result-eyebrow">Official signal locked</p>
    <div class="result-score"><strong>${attempt.strength}</strong><span>synapses at the weakest link</span></div>
    <div class="result-meta">
      <span class="result-stat"><b>${attempt.hops}</b> hops</span>
      <span class="result-stat is-rank"><b>#${attempt.rank}</b> of ${attempt.totalPlayers}</span>
      <span class="result-stat">Board max <b>${attempt.optimalStrength}</b></span>
    </div>
    <p class="result-rank">${escapeHtml(headline)}</p>
    ${practiceBlock}
    <div class="result-actions">${actions.join("")}</div>
  `;
  card.querySelector("#btn-share")?.addEventListener("click", shareResult);
  card.querySelector("#btn-toggle-practice")?.addEventListener("click", () => {
    if (state.practiceMode) exitPractice();
    else enterPractice();
  });
}

function renderPracticeBlock() {
  const boardState = state.board.getState();
  const optimal = state.attempt;
  const strength = boardState.strength;
  const hops = boardState.hops;
  let line;
  if (!boardState.complete) {
    line = "Practice mode — trace a route and see how close you get.";
  } else if (strength === optimal.optimalStrength && hops === optimal.optimalHops) {
    line = "Practice: matched the board maximum exactly.";
  } else if (strength === optimal.optimalStrength) {
    line = `Practice: top strength matched in ${hops} hops (optimal ${optimal.optimalHops}).`;
  } else {
    line = `Practice: ${strength} synapses in ${hops} hops — ${optimal.optimalStrength - strength} short of the maximum.`;
  }
  return `
    <div class="practice-box${strength === optimal.optimalStrength ? " is-optimal" : ""}">
      <span class="practice-label">Practice trail</span>
      <p>${escapeHtml(line)}</p>
    </div>
  `;
}

async function shareResult() {
  const attempt = state.attempt;
  if (!attempt) return;
  const origin = window.location.origin;
  const text = `Signal Trail #${state.today.puzzleNumber} — ${attempt.strength} synapses in ${attempt.hops} hops, rank #${attempt.rank} of ${attempt.totalPlayers}. Can you find a stronger route through the fly brain? ${origin}`;
  try {
    await navigator.clipboard.writeText(text);
    toast("Result copied to clipboard.");
  } catch {
    toast("Couldn't copy the result.", "error");
  }
}

// ── leaderboard ───────────────────────────────────────────────────────────
async function loadLeaderboard() {
  if (!state.today) return;
  els.lbRefresh?.classList.add("is-spinning");
  try {
    const payload = await api.get(`/api/leaderboard?day=${state.today.day}&limit=25`);
    state.leaderboard = payload;
    renderLeaderboard();
  } catch (error) {
    els.lbSummary.textContent = "Leaderboard unavailable.";
    toast(error.message, "error");
  } finally {
    els.lbRefresh?.classList.remove("is-spinning");
  }
}

function renderLeaderboardSummary() {
  const lb = state.leaderboard;
  if (!lb) {
    els.lbSummary.textContent = "Loading signals…";
    return;
  }
  const attempt = state.attempt;
  if (!lb.totalPlayers) {
    els.lbSummary.textContent = "No signals sent yet today. Be the first.";
  } else if (attempt) {
    els.lbSummary.textContent = `${lb.totalPlayers} player${lb.totalPlayers === 1 ? "" : "s"} today · you're #${attempt.rank} with ${attempt.strength} synapses.`;
  } else {
    els.lbSummary.textContent = `${lb.totalPlayers} signal${lb.totalPlayers === 1 ? "" : "s"} sent today.`;
  }
}

function renderLeaderboard() {
  const lb = state.leaderboard;
  if (!lb) return;
  renderLeaderboardSummary();
  if (!lb.entries.length) {
    els.leaderboardList.innerHTML = `<li class="lb-empty">No signals yet today. Send yours to appear here.</li>`;
    return;
  }
  const rows = lb.entries.map((entry) => {
    const avatar = entry.avatarUrl ? safeUrl(entry.avatarUrl) : "";
    const initials = entry.isGuest ? "G" : (entry.login || "?").slice(0, 1).toUpperCase();
    return `
      <li class="lb-row${entry.isYou ? " is-you" : ""}" data-rank="${entry.rank}">
        <span class="lb-rank">${entry.rank}</span>
        <span class="lb-avatar">${avatar ? `<img src="${escapeHtml(avatar)}" alt="" />` : escapeHtml(initials)}</span>
        <span class="lb-name${entry.isGuest ? " is-guest" : ""}">${entry.isGuest ? "Guest" : escapeHtml(entry.login)}${entry.isYou ? `<span class="lb-you-tag">you</span>` : ""}</span>
        <span class="lb-strength">${entry.strength}</span>
        <span class="lb-hops" title="${entry.hops} hops">${entry.hops}h</span>
      </li>`;
  });
  let footer = "";
  const you = lb.you;
  const inEntries = lb.entries.some((entry) => entry.isYou);
  if (you && !inEntries) {
    footer = `<li class="lb-you-footer">You: #${you.rank} · ${you.strength} synapses · ${you.hops} hops</li>`;
  }
  els.leaderboardList.innerHTML = rows.join("") + footer;
}

function renderIdentityCta() {
  const player = state.player;
  const githubEnabled = Boolean(state.config?.githubAuthEnabled);
  const devEnabled = Boolean(state.config?.devLoginEnabled);
  if (player && !player.isAnonymous && player.githubLogin) {
    els.identityCta.innerHTML = `<span>Signed in as <strong>${escapeHtml(player.githubLogin)}</strong>.</span><span class="cta-actions"><button class="btn btn-quiet" type="button" id="cta-signout">Sign out</button></span>`;
    els.identityCta.querySelector("#cta-signout")?.addEventListener("click", signOutPlayer);
    return;
  }
  let message;
  if (githubEnabled) {
    message = `Want your name on the board? <strong>Sign in with GitHub</strong> to keep your rank.`;
  } else if (devEnabled) {
    message = `Local dev: use the account menu to test sign-in.`;
  } else {
    message = `Playing as guest. Guest scores still count.`;
  }
  els.identityCta.innerHTML = `<span>${message}</span><span class="cta-actions"><button class="btn btn-quiet" type="button" id="cta-open-identity">Account</button></span>`;
  els.identityCta.querySelector("#cta-open-identity")?.addEventListener("click", openIdentityMenu);
}

// ── countdown ─────────────────────────────────────────────────────────────
function startCountdown() {
  clearInterval(state.countdownTimer);
  state.countdownExpired = false;
  const target = Date.parse(state.today.nextResetAt);
  const tick = () => {
    const remaining = target - Date.now();
    if (remaining <= 0) {
      els.metaReset.textContent = "00:00:00";
      if (!state.countdownExpired) {
        state.countdownExpired = true;
        clearInterval(state.countdownTimer);
        setTimeout(() => loadToday({ silent: true }), 1500);
      }
      return;
    }
    const totalSeconds = Math.floor(remaining / 1000);
    const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0");
    const seconds = String(totalSeconds % 60).padStart(2, "0");
    els.metaReset.textContent = `${hours}:${minutes}:${seconds}`;
  };
  tick();
  state.countdownTimer = setInterval(tick, 1000);
}

// ── init ──────────────────────────────────────────────────────────────────
function bindEvents() {
  els.tabs.forEach((tab) => {
    tab.addEventListener("click", (event) => {
      // Hash links already route; just avoid full reload.
    });
  });
  els.identityButton.addEventListener("click", toggleIdentityMenu);
  document.addEventListener("pointerdown", (event) => {
    if (!els.identityMenu.hidden && !els.identityMenu.contains(event.target) && !els.identityButton.contains(event.target)) {
      closeIdentityMenu();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.identityMenu.hidden) closeIdentityMenu();
  });
  els.playRetry.addEventListener("click", () => loadToday());
  els.btnSend.addEventListener("click", submitTrail);
  els.btnUndo.addEventListener("click", () => state.board.undo());
  els.btnClear.addEventListener("click", () => state.board.clear());
  els.exitPractice.addEventListener("click", exitPractice);
  els.lbRefresh.addEventListener("click", loadLeaderboard);

  window.addEventListener("hashchange", handleRoute);
  window.addEventListener("popstate", handleRoute);
}

function init() {
  state.board = new PuzzleBoard({
    canvas: els.boardCanvas,
    wrap: els.boardWrap,
    tooltip: els.boardTooltip,
    onChange: (boardState) => {
      renderBoardUi(boardState);
      if (state.attempt && state.practiceMode) renderResultCard();
    },
    onNotice: (message) => {
      els.hudHint.textContent = message;
      els.hudHint.className = "hud-hint is-warn";
    },
  });
  state.explorer = new Explorer({
    canvas: els.explorerCanvas,
    wrap: els.explorerWrap,
    tooltip: els.explorerTooltip,
    searchInput: els.explorerSearch,
    searchResults: els.searchResults,
    searchWrap: els.searchWrap,
    panel: els.explorerPanel,
    loading: els.explorerLoading,
    legend: els.explorerLegend,
    stats: els.explorerStats,
    hint: els.explorerHint,
    zoomIn: els.zoomIn,
    zoomOut: els.zoomOut,
    zoomReset: els.zoomReset,
    onHashChange: updateHashForNeuron,
    onToast: toast,
  });
  bindEvents();
  showView("play");
  handleRoute();
  loadToday();
}

init();
