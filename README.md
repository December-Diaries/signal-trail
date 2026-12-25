# Signal Trail

**A daily connectome puzzle and explorer built on real FlyWire fruit-fly brain data.**

**Live:** [signal-trail.sivaprakash.space](https://signal-trail.sivaprakash.space/) · **Source:** [December-Diaries/signal-trail](https://github.com/December-Diaries/signal-trail)

Signal Trail turns a curated slice of the adult *Drosophila* connectome into a small daily puzzle: find the route through real neurons whose **weakest link is strongest**. One official run per day is scored by the server, and a full explorer lets you wander the underlying 649-neuron circuit.

It is a complete fullstack portfolio project: an offline Python data pipeline, a Cloudflare Worker API with server-authoritative scoring and sessions, a D1 database, a dependency-free vanilla JS frontend, and an integration test suite. It runs within the Cloudflare Workers Free and D1 Free tiers for normal usage and has no build step.

![Signal Trail — daily connectome puzzle](docs/play.jpg)

## Screenshots

| Daily puzzle | Result + board maximum revealed |
| --- | --- |
| ![Daily puzzle board](docs/play.jpg) | ![Locked official result](docs/result.jpg) |
| **Connectome explorer** | **Mobile board** |
| ![Connectome explorer](docs/explorer.jpg) | ![Mobile board](docs/play-mobile.jpg) |

More in [`docs/`](docs/): a completed trail ready to send ([`trail.jpg`](docs/trail.jpg)) and a neuron deep dive ([`explorer-detail.jpg`](docs/explorer-detail.jpg)).

## How it plays

Each day the board shows a directed subgraph of **14–17 real neurons** and **21–26 real connections** from the fruit-fly central brain. Every arrow is a connection and its label is the aggregated synapse count; the green neuron is the start and the amber one is the target.

- Follow arrows from the start to the target.
- You may not visit a neuron twice.
- A board has a **hop cap**: 6 (easy), 7 (medium) or 8 (hard).
- Your score is the **weakest link** on your trail — the minimum synapse count among its edges. A single weak edge caps the whole signal.
- **Higher strength wins.** Ties go to fewer hops, then the earlier submission.

That makes each board a maximum-bottleneck ("widest") path problem with a hop budget, not a shortest-path problem. Boards are built to reward that distinction:

- Shortest trails are 2–3 hops but their bottlenecks are only 22–55 synapses.
- Optimal trails take 5–6 hops and reach 37–66.
- The second-best route is only 3–11 synapses below the optimum, and strong-looking **bait edges** lead away from the backbone.
- The board maximum (`optimal_strength`, `optimal_hops`) is not sent to the browser until your official run is locked, so you commit without knowing how close you are.

**One official send per day.** You can undo, clear, and branch back to any earlier neuron freely while building. Once you press **Send Signal**, the server re-validates every hop against D1, recomputes strength and hops, and locks your attempt. The result card then reveals the board maximum and your rank. A free **Practice board** mode opens afterward so you can keep exploring routes without changing your official score.

Guests get an anonymous session automatically; signing in with GitHub (optional) attaches a name and avatar to the same player. Leaderboards rank that day's official signals by strength, then hops, then time. The full trail builder is also available as a keyboard/screen-reader list under the board.

## Data and attribution

Signal Trail is built on **FlyWire FAFB v783** data for the adult *Drosophila melanogaster* brain:

- **Connectivity:** [FlyWire Whole-brain Connectome Connectivity Data](https://zenodo.org/records/10676866) (Zenodo, DOI [10.5281/zenodo.10676866](https://doi.org/10.5281/zenodo.10676866)), file `proofread_connections_783.feather`, licensed **CC BY 4.0**.
- **Annotations:** [flyconnectome/flywire_annotations](https://github.com/flyconnectome/flywire_annotations), Supplemental file 1 (neuron annotations), pinned at commit `a83b277`.
- **Papers:** Dorkenwald et al., *Neuronal wiring diagram of an adult brain*, Nature 634, 124–138 (2024), [doi:10.1038/s41586-024-07558-y](https://doi.org/10.1038/s41586-024-07558-y); Schlegel et al., *Whole-brain annotation and multi-connectome cell typing of Drosophila*, Nature 634, 139–152 (2024), [doi:10.1038/s41586-024-07686-5](https://doi.org/10.1038/s41586-024-07686-5).

### How the dataset was curated

The pipeline (`pipeline/build_data.py`) is deterministic:

1. Keep proofread annotations (`status` empty) and the `central` superclass.
2. Sum `syn_count` per directed `(pre, post)` pair across neuropils, dropping self-connections.
3. Keep connections with **≥ 10 synapses**. Rank neurons by total on-threshold synapses, keep the top 650, and drop any neuron whose partners all fall outside the set → **649 neurons**, **13,381 connections**, **635,799 synapses**.
4. Derive readable display names from `cell_type` (with `L`/`R`/`C` side and number suffixes when needed) and role captions from `cell_class`.
5. Search deterministic candidate boards (seeded RNG) with shortcut, bait, bypass and chord decoys; score them for bottleneck quality, decoy balance and layout readability; pick **14 boards**: 4 easy (6-hop cap), 5 medium (7-hop cap) and 5 hard (8-hop cap), with limited node overlap between boards.
6. Lay each board out on a 1000×700 stage (NetworkX spring layout with deterministic seeds plus overlap/crossing scoring).

The seed and explorer are aggregated and simplified for play. Neuron names are display names, some anatomical detail is collapsed, and synapse counts are summed across neuropils. This is an exploratory puzzle built from open data — not a scientific analysis, a complete brain map, or a claim about how these circuits actually compute. FlyWire attribution to the FlyWire Consortium is required by CC BY 4.0 and is shown in the app footer, `/api/config` and `public/data/manifest.json`.

## Architecture

```
Browser — vanilla ES modules + Canvas (no framework, no build step)
   │  static assets: public/ (Workers Static Assets, strict CSP via public/_headers)
   ▼
Cloudflare Worker — Hono
   ├─ /api/today          today's board, session, own official attempt
   ├─ /api/today/submit   server-side validation, scoring and one-shot lock
   ├─ /api/leaderboard    ranked official signals + "you"
   ├─ /api/neurons        search + neuron detail for the explorer
   └─ /api/auth/*         GitHub OAuth (optional), local dev login, logout
   ▼
Cloudflare D1 (SQLite)
   neurons · connections · puzzle_pool · puzzle_nodes · puzzle_edges
   players · sessions · attempts · rate_limits
```

### Daily rotation

- `PUZZLE_EPOCH` defaults to `2026-01-01` (UTC). The day number is the whole UTC days since the epoch; Puzzle # = day number + 1.
- `slot = dayNumber mod puzzleCount` (positive modulo), so the 14 boards rotate by UTC day.
- `nextResetAt` is the next UTC midnight. There is **no cron job**: the board is resolved lazily on request from D1.

### Server-authoritative gameplay

- `POST /api/today/submit` validates each hop against the day's board edges in D1, checks start/target, no repeats, hop cap and board membership, then computes `strength = min(edge synapses)` and `hops` itself. The client's score is never trusted.
- `attempts` has `UNIQUE(day, player_id)`. The insert uses `ON CONFLICT DO NOTHING`, so concurrent or repeated sends cannot overwrite the official run; a repeat returns `409 already_submitted` with the locked attempt.
- Practice mode is client-side only and never calls submit. The board maximum is included only in an `attempt` payload after lock (or in the leaderboard "you" entry).
- Ranking is computed in SQL by strength descending, hops ascending, then submission time and id.

### Identity, privacy and safety

- **Sessions:** opaque 256-bit tokens in an `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS), valid 60 days and stored only as SHA-256 hashes in `sessions`. A guest player is created on first `GET /api/today`.
- **GitHub OAuth (optional):** OAuth state cookie checked with timing-safe comparison; scope `read:user`. An anonymous guest is upgraded in place so their attempts follow them. If the GitHub account is already a player, the session switches to that player instead of creating a duplicate. No account can overwrite another account's linked identity, and logging out deletes an unused anonymous player.
- **Dev login:** `POST /api/auth/dev` works only when `ALLOW_DEV_LOGIN=true` and `APP_ENV !== "production"`. It is disabled by default in production.
- **Rate limits:** fixed-window counters in D1 keyed by an opaque SHA-256 hash of the client IP (the IP itself is never stored): submit 20 / 10 min, new guest session 40 / hour, auth routes 30 / hour. Rejections return `429` with `Retry-After`.
- **CSRF/origin checks:** any non-GET `/api/*` request carrying an `Origin` must match the exact request origin (or `PUBLIC_ORIGIN`, compared by scheme + host + port). Otherwise `403 bad_origin`, with `Cache-Control: no-store`.
- **Headers:** static files get a strict self-only CSP and hardening headers from [`public/_headers`](public/_headers) (`default-src 'self'`, no `unsafe-inline`, `frame-ancestors 'none'`, COOP/CORP, `nosniff`, `no-referrer`, Permissions-Policy). API responses get `secureHeaders()` and `Cache-Control: no-store`. The markup contains no inline scripts, `<style>` blocks or inline event handlers; dynamic UI updates use CSSOM and external modules only. Static responses also send `Cache-Control: public, max-age=0, must-revalidate, no-transform`, which opts out of zone-level edge HTML rewriting (for example, Cloudflare Web Analytics beacon injection) so the self-only CSP stays intact on custom domains.
- **Input limits:** submit bodies are JSON objects with `path` arrays of 2–12 trimmed IDs; leaderboard limits are integers 1–100; neuron search limits are 1–50; search queries are capped at 60 characters. Errors share one shape: `{"ok":false,"error":{"code":"…","message":"…"}}`.

### Frontend

- Vanilla ES modules in `public/js/`: `api.js` (fetch wrapper + escaping), `board.js` (Canvas puzzle board, hit testing, label overlap avoidance), `explorer.js` (pan/zoom/pinch explorer + search/detail), `app.js` (routing, screens, identity, leaderboard, toasts).
- The explorer loads an immutable, content-hash-named overview JSON from `public/data/` (`manifest.json` points at `overview.<hash>.json`). Search and neuron detail are API-backed and deep-linkable at `#explorer/<rootId>`.
- The daily board rotates 90° on portrait canvases so its labels stay readable, and the mobile layout orders board → puzzle/action → result → rules → leaderboard.
- Fonts (Bricolage Grotesque, Instrument Sans, IBM Plex Mono) are self-hosted woff2 files under the SIL Open Font License; see [`public/fonts/OFL.txt`](public/fonts/OFL.txt).

## Project layout

```
.
├── .github/workflows/ci.yml     CI: npm ci, syntax check, tests, pipeline py_compile
├── LICENSE                      MIT (code; data and fonts keep their own licenses)
├── README.md
├── docs/                        README screenshots
├── migrations/0001_initial.sql  D1 schema
├── package.json
├── pipeline/
│   ├── build_data.py            full data pipeline + puzzle copy
│   ├── candidate_engine.py      deterministic puzzle candidate search
│   ├── layout.py                board layout + scoring
│   ├── requirements.txt         Python package versions
│   ├── annotations-repo/        git-ignored input clone
│   ├── raw/                     git-ignored input data
│   └── out/                     git-ignored analysis output + caches
├── public/
│   ├── _headers                 static CSP + hardening headers
│   ├── index.html               app shell / screens
│   ├── styles.css               visual system
│   ├── og.png                   1200×630 social card
│   ├── favicon.svg
│   ├── data/                    manifest.json + overview.<hash>.json (generated)
│   ├── fonts/                   self-hosted woff2 + OFL.txt
│   └── js/                      api.js, app.js, board.js, explorer.js
├── scripts/check-syntax.mjs     node --check over src/ + public/js/
├── seed/seed.sql                generated D1 seed (re-runnable puzzle content)
├── src/
│   ├── index.js                 Worker entry: /api/* → Hono, else static assets
│   ├── app.js                   Hono app, origin check, headers, routes
│   ├── lib/                     attempts, board, crypto, game, rate-limit, serialize, session, time
│   └── routes/                  auth, leaderboard, meta, neurons, today
├── tests/                       vitest integration + unit tests
├── vitest.config.js             Workers/D1 test bindings from migrations + seed
└── wrangler.jsonc               Worker + static assets + D1 config
```

## Run locally

**Prerequisites:** Node.js 20+ (developed on Node 24) and npm. Python 3.14 is only needed if you regenerate the dataset.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:reset:local     # applies migrations to local D1 and loads seed/seed.sql
npm run dev                # wrangler dev on http://localhost:8787
```

`wrangler.jsonc` ships with a placeholder `database_id`; that is fine for local development, which uses Wrangler's local D1 state in `.wrangler/` (git-ignored). `.dev.vars` is ignored too and overrides the `wrangler.jsonc` vars during `wrangler dev` (so local development stays on `APP_ENV=development` and the local origin even after `wrangler.jsonc` is switched to production values); commit neither local secrets nor `.wrangler/`.

### Local accounts

- **Guest:** just visit the app. The first `GET /api/today` creates an anonymous player and session cookie.
- **Dev login:** `.dev.vars.example` sets `ALLOW_DEV_LOGIN=true`, which shows an Account menu with test sign-in. Or call the endpoint directly:

  ```bash
  curl -i -X POST http://localhost:8787/api/auth/dev \
    -H 'Content-Type: application/json' \
    -d '{"login":"demo-player"}'
  ```

  Logins must be 2–21 lowercase letters, digits or hyphens. Dev login is ignored when `APP_ENV=production`.

### Optional GitHub OAuth

1. Create a GitHub OAuth App with homepage `http://localhost:8787` and callback URL `http://localhost:8787/api/auth/github/callback`.
2. Put `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.dev.vars`.
3. Keep `PUBLIC_ORIGIN=http://localhost:8787` (from `wrangler.jsonc` or `.dev.vars`). OAuth redirects back to `/?linked=github` or `/?auth_error=<reason>`.

### Useful scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start Wrangler dev server (Worker + static assets + local D1) |
| `npm run db:reset:local` | Delete local D1 state, apply migrations, load `seed/seed.sql` |
| `npm run db:migrate:local` / `db:seed:local` | Apply migrations / load seed separately |
| `npm run db:migrate:remote` / `db:seed:remote` | Same against the remote D1 database |
| `npm test` | Run the Vitest suite |
| `npm run check` | `node --check` syntax pass over server + frontend modules |
| `npm run deploy` | `wrangler deploy` (after configuring production config) |

## API

All endpoints are under `/api` and return JSON with `Cache-Control: no-store` (plus Hono secure headers). `GET`/`HEAD`/`OPTIONS` need no origin header; browser `POST`s are origin-checked.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness + D1 reachability check |
| `GET` | `/api/config` | Public flags (GitHub auth on/off, dev login on/off), epoch, attribution |
| `GET` | `/api/today` | Today's board, puzzle metadata, current player, own locked attempt if any. Creates a guest session when missing. Does **not** include the board maximum unless the attempt is locked. |
| `POST` | `/api/today/submit` | Body `{ "path": ["<startId>", "…", "<targetId>"] }`. Validates and scores server-side, locks the first accepted run (`201`); `409 already_submitted` returns the existing attempt; invalid paths return `400` with a specific code (`path_too_short`, `too_many_hops`, `invalid_path`, `wrong_start`, `wrong_target`, `repeated_neuron`, `outside_board`, `not_connected`). |
| `GET` | `/api/leaderboard` | Optional `day=YYYY-MM-DD` (real date ≤ today, default today) and `limit=1..100` (default 25). Returns ranked entries, `totalPlayers`, and `you` with your attempt and the revealed maximum if you played. |
| `GET` | `/api/neurons` | Optional `q` (≤ 60 chars) and `limit=1..50` (default 12). Empty `q` lists most-connected neurons; search is literal, case-insensitive substring matching over ID/name/type fields with exact-ID and prefix ranking. |
| `GET` | `/api/neurons/:id` | Neuron detail plus up to 12 strongest outgoing and 12 strongest incoming connections. IDs are numeric FlyWire root IDs (kept as strings because they exceed JS's safe integer range). |
| `GET` | `/api/auth/github` | Start GitHub OAuth (`302` to GitHub; rate-limited). |
| `GET` | `/api/auth/github/callback` | Exchange code, fetch GitHub profile, link/switch session, redirect to `/?linked=github` or `/?auth_error=…`. |
| `POST` | `/api/auth/dev` | Local-only test sign-in: optional `{ "login": "demo-player" }` (rate-limited). |
| `POST` | `/api/auth/logout` | Clear the session cookie and session row; delete the player if it was an unused anonymous one. |

Example:

```bash
curl -s http://localhost:8787/api/today | jq '{day, puzzleNumber, slot: .puzzle.slot, title: .puzzle.title, maxHops: .puzzle.maxHops}'
```

Rate limits (per hashed client IP, fixed windows in D1): submit 20 / 600 s, new session 40 / 3600 s, auth 30 / 3600 s. A limited response is `429` with `Retry-After` seconds. Unknown API routes return a JSON `404 not_found`; unexpected failures return `500 internal_error` without stack details.

## Regenerating the data

Inputs are not committed (the connectivity file is ~852 MB). Fetch them into the git-ignored paths the pipeline expects:

```bash
# Annotations (Supplemental file 1) pinned to the version used for the curated seed
git clone https://github.com/flyconnectome/flywire_annotations.git pipeline/annotations-repo
git -C pipeline/annotations-repo checkout a83b277

# Proofread connectivity (FlyWire FAFB v783)
mkdir -p pipeline/raw
curl -L -o pipeline/raw/proofread_connections_783.feather \
  'https://zenodo.org/records/10676866/files/proofread_connections_783.feather?download=1'

# Python environment (pinned versions in pipeline/requirements.txt)
python3 -m venv pipeline/.venv
pipeline/.venv/bin/pip install -r pipeline/requirements.txt

# Run from the repo root (takes several minutes)
pipeline/.venv/bin/python pipeline/build_data.py
```

Outputs:

- `seed/seed.sql` — clears and reloads puzzle content (`neurons`, `connections`, `puzzle_pool`, `puzzle_nodes`, `puzzle_edges`); 14,601 rows total (649 + 13,381 + 14 + 222 + 335). It does not touch `players`, `sessions`, `attempts` or `rate_limits`. Apply it to a fresh database (or clear `attempts` first) because `attempts.slot` references `puzzle_pool.slot`.
- `public/data/overview.<sha256-12>.json` + `public/data/manifest.json` — explorer dataset and content-hash pointer.
- `pipeline/out/selection.json` and `pipeline/out/puzzles.json` — analysis reports (git-ignored).

The candidate search uses seeded RNG and deterministic layout seeds, so the same inputs reproduce the same boards. The copy (titles/blurbs) lives in `PUZZLE_COPY` in `pipeline/build_data.py`; if a candidate changes, give it a new title instead of falling back to a generic one. To apply regenerated files locally, run `npm run db:reset:local` or `npm run db:seed:local`.

## Tests and CI

```bash
npm test          # 7 test files, 51 tests — runs in ~5s
npm run check     # syntax check for server + browser modules
```

The suite uses Vitest with `@cloudflare/vitest-plugin` so tests run against real Workers/D1 bindings via Miniflare. `vitest.config.js` reads `migrations/` and parses `seed/seed.sql` into test bindings; `tests/setup.js` applies migrations and seed once per test file, and each test file resets the mutable tables (`attempts`, `sessions`, `players`, `rate_limits`) before every test.

Coverage includes:

- **Rules:** time helpers and daily slot rotation; edge scoring, path validation and tie-break ordering for crafted boards.
- **Daily flow:** guest session creation, board shape and hidden maximum before submit, official scoring/locking, repeat submission `409`, revealed optimal stats, and practice-friendly state.
- **Leaderboard:** ranking order, ties by hops/created time, own placement, day/limit validation and past-day queries.
- **Neurons:** dataset counts, search ranking and wildcard/long-query handling (no `LIKE` pattern limits), ID validation and detail relations.
- **Auth:** dev login gating, validation, logout, OAuth config redirects, state handling, and identity linking/switch rules.
- **Security:** `/api/health` and `/api/config` contents, JSON 404s, origin rejection with `bad_origin`, API and frontend headers/CSP assertions, no inline handlers/scripts, and D1 rate-limit behavior including `Retry-After` and opaque bucket hashes.

CI (`.github/workflows/ci.yml`) runs on pushes to `main` and pull requests: Node 22, `npm ci`, `npm run check`, `npm test`, then `python3 -m py_compile` over the pipeline.

## Deploying to Cloudflare

Everything runs on the Workers Free plan (static assets + Worker) and D1 Free; there is no queue, cron or extra service. To go live:

1. **Authenticate Wrangler** with access to your Cloudflare account: `npx wrangler login` (or set `CLOUDFLARE_API_TOKEN` in CI).
2. **Create the D1 database** and copy the returned `database_id` into `wrangler.jsonc`:

   ```bash
   npx wrangler d1 create signal-trail-db
   ```

3. **Set production vars** in `wrangler.jsonc`: `APP_ENV` to `"production"`, `PUBLIC_ORIGIN` to your deployed origin (for example `https://signal-trail.<your-subdomain>.workers.dev` or a custom domain), and keep `PUZZLE_EPOCH` as desired. Do **not** set `ALLOW_DEV_LOGIN` in production. Your local `.dev.vars` (from `.dev.vars.example`) overrides these back to development values for `wrangler dev`; after changing the `database_id`, run `npm run db:reset:local` once if you want a fresh local database under the new id.
4. **(Optional) Configure GitHub OAuth** for the production domain: create/update the OAuth App callback to `https://<your-origin>/api/auth/github/callback`, add `GITHUB_CLIENT_ID` to `wrangler.jsonc` vars and store the secret with `npx wrangler secret put GITHUB_CLIENT_SECRET` (if Wrangler wants the Worker to exist first, run this right after step 6 and redeploy).
5. **Create the schema and seed remote D1** (fresh database, before launch):

   ```bash
   npm run db:migrate:remote
   npm run db:seed:remote
   ```

6. **Deploy:**

   ```bash
   npm run deploy
   ```

7. **Smoke-test:**

   ```bash
   curl -s https://<your-origin>/api/health
   curl -s https://<your-origin>/api/today | jq '{title: .puzzle.title, nodes: (.puzzle.nodes | length)}'
   curl -s -D - -o /dev/null https://<your-origin>/ | grep -i 'content-security-policy\|x-frame-options'
   ```

Before a public launch, also update the `og:url` / `og:image` meta tags in `public/index.html` to absolute production URLs if you want rich previews on social sites, and add the live link to your portfolio. The current `public/og.png` is ready to serve at `/og.png`.

### Free-tier notes

- **D1 storage/writes:** the seed inserts 14,601 rows, which fits comfortably within D1's free daily write allowance. Each new guest costs a few row writes (player, session, rate-limit bucket); each official signal adds one `attempts` row. Practice mode costs no writes.
- **Workers requests/CPU:** the Worker only serves API routes; static files (HTML/CSS/JS/fonts/data/og image) are served by Workers Static Assets. D1 queries are small and indexed. At daily-puzzle scale, traffic sits well inside Workers Free and D1 Free quotas; check Cloudflare's current limits page for exact plan numbers.
- **No cron:** the daily switch happens on request, so there is nothing scheduled to maintain.
- **Seeding is not idempotent for gameplay data:** re-running `seed/seed.sql` after players exist should be treated as a content migration; clear `attempts` first or reseed a fresh database.

## Limitations and notes

- **14 curated boards rotate daily** (a deterministic slot per UTC day) instead of generating a fresh slice of the connectome each midnight. Adding boards means regenerating or extending `puzzle_pool` with more slots; the selection formula handles any count.
- **No archive UI in v1.** The API accepts a past `day` for the leaderboard, but the app always shows today's board. There is no replay of previous official boards.
- **One official run per player per day** is enforced by the schema and cannot be reset from the UI. Practice is unlimited and local.
- **Guest identity is cookie-based.** Clearing cookies loses access to that guest identity; linking GitHub is the way to keep a persistent named identity.
- **Display names and roles are approximations** derived from annotations, and synapse counts are aggregated proofread values. Explorer coordinates and colors are for orientation, not anatomical claims.
- **The app is exploratory.** It is not affiliated with or endorsed by the FlyWire Consortium, and it should not be used for scientific conclusions.
- **Browsers:** modern evergreen browsers with Canvas 2D, CSS `aspect-ratio`, ES modules and `crypto.subtle`. No Internet Explorer support. A reduced-motion preference is respected where practical via CSS.

## License and credits

- **Code:** [MIT](LICENSE) © 2026 Sivaprakash.
- **Data:** FlyWire FAFB v783 connectivity and annotations, **CC BY 4.0** — attribution to the FlyWire Consortium; see [Data and attribution](#data-and-attribution).
- **Fonts:** Bricolage Grotesque, Instrument Sans and IBM Plex Mono under the **SIL Open Font License 1.1**; license text in [`public/fonts/OFL.txt`](public/fonts/OFL.txt).

Built by [Sivaprakash](https://sivaprakash.space) as a fullstack portfolio project. Source: [github.com/December-Diaries/signal-trail](https://github.com/December-Diaries/signal-trail).
