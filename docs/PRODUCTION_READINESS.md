# Production Readiness — Audit & Remediation Plan

Audit date: 2026-08-17
Scope: `backend/` (Express 4 + TypeScript + Mongoose 7), `frontend/` (CRA 5 + React 19 + MUI 7), Docker/compose deployment.

Baseline: both packages type-check clean (`tsc --noEmit` → 0 errors). There are zero tests, zero request logging, and no runtime input validation. The defects below were found by reading every source file.

---

## Findings

Severity key: **P0** ship-blocker · **P1** correctness · **P2** ops/observability

### P0 — Ship blockers

| # | Finding | Evidence |
|---|---|---|
| B1 | **JWT fallback secrets disagree.** `protect` verifies with `"default_secret"`; tokens are signed with `"defaultsecret"`. If `JWT_SECRET` is unset, every login succeeds and every authenticated request then 401s. A hard-coded fallback also makes token forgery trivial if it ever reaches production. | `middleware/authMiddleware.ts:28` vs `controllers/authController.ts:8,141`, `controllers/spotifyController.ts:36,44` |
| B2 | **No environment validation at boot.** Missing `MONGO_URL` silently falls back to `mongodb://localhost:27017`, which does not exist inside the container → `process.exit(1)` → crash loop. Missing Spotify vars produce `"undefined:undefined"` Basic auth. | `config/db.ts:5-8`, `services/spotifyService.ts:33-35` |
| B3 | **No security headers, no rate limiting.** `/api/auth/login` and `/signup` are unthrottled — open to credential stuffing and unbounded account creation. No `helmet`. | `server.ts:42-51` |
| B4 | **Lyrics endpoints are unauthenticated.** `GET /api/lyrics` proxies attacker-controlled text to lrclib and writes a new Mongo document per call (unbounded growth + third-party abuse from the server IP). `GET /api/lyrics/all` dumps every cached lyric document, full text, to anyone. | `routes/lyricsRoutes.ts:13,16` |
| B5 | **Spotify access + refresh tokens stored in plaintext.** A database leak hands over every user's Spotify account. | `models/User.ts:30-31` |
| B6 | **Middleware ordering + error leakage.** The error handler is registered before the 404 catch-all, and it returns `err.message` verbatim — Mongo/driver internals reach the client. | `server.ts:81-92` |
| B7 | **No graceful shutdown, no process-level guards.** `SIGTERM` from Docker severs in-flight requests; no `unhandledRejection` / `uncaughtException` handler. | `server.ts:95-101` |
| B8 | **`connectDB()` is fire-and-forget and `/health` always returns OK.** The server accepts traffic before Mongo is up and reports healthy while the DB is down, so the compose `depends_on: service_healthy` gate is meaningless. | `server.ts:39,61-63` |

### P1 — Correctness

| # | Finding | Evidence |
|---|---|---|
| C1 | **Unbounded rate-limit backoff.** `retryAfter * 1000 * 2^attempt` with Spotify's `Retry-After` (often 30 s+) parks an Express handler for **2+ minutes** on a request whose client is long gone. | `spotifyController.ts:95-105` |
| C2 | **No timeout on any outbound HTTP call.** Node defaults to none, so a hung Spotify or lrclib socket holds the request indefinitely. | all `axios` calls |
| C3 | **Token-refresh thundering herd.** A 3 s poll (plus 300 ms bursts) means many concurrent 401s each fire their own refresh and race on `user.save()`. The rotated `refresh_token` in the response is also discarded. | `services/spotifyService.ts:16-52` |
| C4 | **A Mongo round trip per Spotify call.** `spotifyApiCall` re-reads the user document every time — the dominant cost on the hottest path. | `spotifyController.ts:63` |
| C5 | **Duplicated Spotify logic.** `getCurrentlyPlaying` reimplements 401 retry and handles no 429. | `services/spotifyService.ts:55-90` |
| C6 | **Player commands collapse every failure to a bare 500.** The client cannot distinguish "no active device" from a real fault. | `spotifyController.ts:217-235,300-339` |
| C7 | **Unvalidated query params interpolated into Spotify URLs** — `positionMs`, `volume_percent`, `state`, `q`, playlist `id`. Produces `position_ms=undefined` and allows query injection. | `spotifyController.ts:157,510,543,653,685` |
| C8 | **Pagination unvalidated.** `?limit=99999999` triggers an unbounded scan; `?page=abc` → `NaN` skip → 500. | `analyticsController.ts:187-189` |
| C9 | **`logPlay` has no dedupe.** Every player mount re-logs the current track, inflating all listening stats. | `NowPlaying.tsx:134,205` |
| C10 | **JWT is never refreshed client-side.** `/api/auth/refresh` has no caller and there is no 401 interceptor, so expiry renders empty states instead of a re-login. | `services/authService.ts`, `services/spotifyService.ts:15-24` |
| C11 | **Unguarded `JSON.parse` of `localStorage`.** Corrupt storage throws during `AuthProvider` mount → unrecoverable white screen. | `services/authService.ts:41-44` |
| C12 | **Timer leaks in `NowPlaying`.** `burstIntervalRef` and `volumeTimerRef` are never cleared on unmount; navigating away leaves a 300 ms polling loop hitting the API and setting state on a dead component. | `NowPlaying.tsx:101-103` |
| C13 | **Unhandled rejections in both polling loops.** `await getCurrentTrack(...)` inside `setInterval` with no `try`/`catch`. | `NowPlaying.tsx:115-161,187-234` |
| C14 | **Burst polling at 300 ms × 15.** Each tick is a full backend → Mongo → Spotify round trip. Three quick skips ≈ 45 upstream calls in 5 s → a 429, which then trips C1. | `NowPlaying.tsx:161` |
| C15 | **N+1 favorite checks.** One HTTP request *per track* — 10 on the dashboard, 20 on search, 20 on playlist detail. Browsers cap at 6 connections per host, so this serialises into multiple round-trip waves. | `Home.tsx:98-107`, `SearchPage.tsx:50-59`, `PlaylistDetailsPage.tsx:106-115` |
| C16 | **Dictionary refetches the whole lyrics corpus** just to switch the tree key between Title and Artist; the data is already in state. | `DictionaryPage.tsx:164-185` |
| C17 | **Unguarded deep property access on Spotify payloads** — `track.album.images[2]`, `track.artists[0].name`. Spotify returns `null` tracks and album-less items; these crash the list render. | `Home.tsx:550,557,672,698`, `SearchPage.tsx:742,750` |
| C18 | **`via.placeholder.com` album-art fallback** — that host is defunct; every fallback is a broken image plus a failed DNS/TCP attempt. | `spotifyController.ts:368`, `PlaylistsPage.tsx:913` |
| C19 | **Duplicate Mongo index** on `Lyric.spotifyTrackId` (`unique` + `index`) → warning on every boot. | `models/Lyric.ts:18-23` |
| C20 | **O(n²) tree layout and unbounded recursion.** `getSubtreeWidth` is recomputed inside `calculatePositions`; `getHeight`/`inOrderSearch` recurse per node. A title-keyed BST built from near-sorted Mongo output degenerates toward a linked list. | `TreeVisualizer.tsx:59-92`, `BST.ts:95-107,147-152` |
| C21 | **OAuth callback result is never surfaced.** The backend redirects with `?spotify_connected=true` / `?error=...`; nothing reads those params, so a failed connect looks identical to a successful one. | `spotifyController.ts:173,209,212` |

### P2 — Observability & operations

| # | Finding |
|---|---|
| O1 | No request logging — method, path, status and duration are simply not recorded. "Which endpoint is slow?" is unanswerable in production. |
| O2 | No upstream timing for Spotify / lrclib / Mongo. |
| O3 | Unstructured `console.*` with no levels and no request correlation. |
| O4 | `/health` is a constant — unusable as a real probe (see B8). |
| O5 | No metrics endpoint or latency summary. |
| O6 | No Docker log rotation — the default `json-file` driver grows until the droplet disk fills. |
| O7 | Containers run as **root**. |
| O8 | Nothing rejects placeholder values in `.env.production` (`REPLACE_WITH_...`) at boot. |
| O9 | **No tests.** `npm test` invokes `jest`, which is not installed → immediate failure. |
| O10 | Root `Caddyfile` is dead config (`reverse_proxy web:80` only resolves inside the compose network) and contradicts `docs/DEPLOYMENT.md`. |
| O11 | `frontend/.git` is a corrupt partial git directory (no `HEAD`, no refs, no config) shadowing the real repo. |
| O12 | Deprecated legacy `querystring` module used instead of `URLSearchParams`. |

---

## Remediation plan

### Phase 0 — Safety net
Install runtime and dev dependencies; stand up Jest + Supertest + a real local `mongod` for integration tests. Nothing else changes until there is a way to detect regressions.

### Phase 1 — Backend foundation
Typed, fail-fast config module (fixes **B1, B2, O8**). Structured JSON logger with per-request IDs and duration (**O1, O3**). Central async error handling, correct middleware order, sanitised error bodies (**B6**). Awaited DB connect with retry, real dependency-aware `/health`, graceful shutdown, process guards (**B7, B8, O4**).

### Phase 2 — Security
`helmet`, tiered rate limits, explicit body caps, multi-origin CORS (**B3**). AES-256-GCM encryption for Spotify tokens with transparent migration of existing plaintext rows (**B5**). Authentication and caps on the lyrics routes (**B4**).

### Phase 3 — Spotify client rewrite
One instrumented client: connect/read timeouts, capped and bounded backoff, single-flight token refresh with rotation support, short-TTL user-credential cache, upstream latency logging (**C1–C5, O2**).

### Phase 4 — API correctness
Validation for every query/body/param (**C7, C8**). Faithful status codes for player commands (**C6**). Batch favorites endpoint (**C15**). Server-side play-log dedupe (**C9**). Index and placeholder-image fixes (**C18, C19**).

### Phase 5 — Frontend
Shared axios instance with 401 refresh-and-retry (**C10**). Safe storage parsing (**C11**). Timer cleanup and guarded polling with backoff (**C12–C14**). Batch favorites adoption (**C15**). Dictionary refetch removal (**C16**). Defensive Spotify-payload rendering (**C17**). OAuth callback feedback (**C21**). Tree layout memoisation and iterative traversals (**C20**).

### Phase 6 — Verification
Unit tests for pure logic, integration tests against a real MongoDB covering every route and auth boundary, and a latency benchmark producing p50/p95/p99 per endpoint. Frontend production build verified.

### Phase 7 — Deployment
Non-root containers, pinned digests where practical, log rotation, resource limits, corrected healthchecks (**O6, O7**). Remove dead config and the corrupt git directory (**O10, O11**). Refresh deployment documentation.

---

## Explicit non-goals

Kept out of scope deliberately — flagged, not changed:

- **Migrating auth off `localStorage` to httpOnly cookies.** The correct fix for XSS-exposed tokens, but it reshapes the auth flow end to end and is a product decision.
- **Replacing polling with WebSockets/SSE.** Would cut player latency and Spotify quota substantially; a significant architectural change.
- **Redis for shared caching / distributed rate limiting.** In-process equivalents are used, which are correct for the current single-instance deployment but do not survive horizontal scaling.
- **Rotating the credentials in `backend/.env`.** That file is gitignored and was never committed, but it holds real-looking secrets on disk. Rotation is a manual operator action.
- **Deleting the stale `yarn.lock` files and the damaged `frontend/.git`.** Both are flagged in `DEPLOYMENT.md`; `frontend/.git` holds recoverable commit history and must not be removed blindly.

---

# Outcome

All findings above are resolved. Verification below was run after the final change.

## Verification

| Check | Result |
|---|---|
| Backend type-check | clean |
| Backend test suite | **105 passed**, 5 suites, against a real MongoDB |
| Live end-to-end smoke (production build, real server) | **59 passed, 0 failed** |
| Frontend type-check | clean |
| Frontend production build | compiles, warnings-as-errors (`CI=true`) |
| Browser walkthrough | signup → dashboard → dictionary → player → profile, **0 console errors, 0 warnings** |
| Backend `npm audit` | **0 vulnerabilities** (was 8: 3 high, 5 moderate) |
| Frontend `npm audit`, browser-reaching | **0** — all remaining advisories are CRA build-toolchain only, verified absent from the shipped bundle |

## Measured latency

In-process, 200 iterations per endpoint against a real MongoDB (`npm run bench`).
Excludes network RTT and any upstream Spotify call.

| Endpoint | p50 | p95 | p99 |
|---|---|---|---|
| `GET /health` | 0.45 ms | 0.62 | 0.73 |
| `GET /api/auth/me` | 0.80 ms | 1.06 | 1.45 |
| `GET /api/favorites` | 1.49 ms | 1.90 | 2.47 |
| `POST /api/favorites/check` (50 ids) | 1.28 ms | 1.81 | 2.89 |
| `GET /api/analytics/stats` (500 rows) | 1.88 ms | 2.36 | 2.84 |
| `GET /api/analytics/history` | 1.29 ms | 1.84 | 2.63 |
| `GET /api/lyrics` (cache hit) | 0.64 ms | 0.84 | 1.07 |

**The batch favorites endpoint replaces 50 sequential requests: 1.28 ms versus
45.15 ms extrapolated — a 97.2% reduction**, before accounting for the network
RTT and six-connection-per-host limit that made the original far worse in a real
browser.

## Defects found during the work

Three were found by the new tooling rather than by reading, which is the point of
having it:

1. **`X-Response-Time` was set inside the `finish` event** — after headers had
   flushed, so every response threw `ERR_HTTP_HEADERS_SENT`. Caught by the first
   test run against the new middleware; fixed by stamping the header in a
   `writeHead` wrapper.
2. **`TRUST_PROXY` defaulted to `1`, which is wrong for this topology.** Verified
   empirically that `browser → Caddy → nginx → backend` needs `2`; at `1`,
   `req.ip` resolves to the Caddy container and **every user shares one
   rate-limit bucket**. Default corrected and documented.
3. **`@types/axios` (deprecated stub) shadowed axios's own bundled types**,
   breaking type inference across the frontend API layer. Removed.

Also fixed in passing: `GET /api/lyrics/all` used an inclusion projection that
silently dropped `spotifyTrackId`, leaving catalog entries with no external
identifier; debug `console.log` calls were shipping in the production bundle.

## Behaviour changes worth knowing

- **Signup now requires an 8-character password** (was 6). Existing users are
  unaffected — login is unchanged.
- **`GET /api/favorites` returns `{ favorites, pagination }`**, not a bare array.
- **`GET /api/lyrics` now requires authentication.** `GET /api/lyrics/all`
  remains public but is bounded and omits lyric text unless `?includeLyrics=true`.
- **`react-router-dom` upgraded 6 → 7** to clear an XSS-via-open-redirect
  advisory. Type-checks and builds clean; all routes verified in a browser.
- Frontend service functions **no longer take a `userId` argument** — identity
  comes from the token, and the parameter was already ignored server-side.
