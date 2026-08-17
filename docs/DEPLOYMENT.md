# Deployment

## Prerequisites

- A DigitalOcean Droplet with Docker Engine and the Docker Compose plugin
- DNS `A` record for `spotify.komill.dev` pointing at the droplet
- A server-wide reverse proxy already running (Caddy or nginx) that terminates TLS
- Spotify dashboard redirect URI: `https://spotify.komill.dev/api/spotify/callback`

## Required env files

### Root `.env.docker`

```env
WEB_PORT=8081
DOMAIN=spotify.komill.dev
ACME_EMAIL=you@example.com
```

### Backend `backend/.env.production`

Copy `backend/.env.example` and set real values. **The server validates this file
at startup and refuses to boot if anything is missing, malformed, or still holds
a `REPLACE_WITH_…` placeholder.** A misconfigured server that never accepts
traffic is strictly better than one that accepts it and answers 500s.

```env
PORT=8888
NODE_ENV=production
MONGO_URL=mongodb+srv://…            # must be mongodb:// or mongodb+srv://
JWT_SECRET=…                          # 32+ chars in production
SPOTIFY_CLIENT_ID=…                   # all three Spotify vars, or none
SPOTIFY_CLIENT_SECRET=…
SPOTIFY_REDIRECT_URI=https://spotify.komill.dev/api/spotify/callback
FRONTEND_URL=https://spotify.komill.dev
TRUST_PROXY=2
```

Generate secrets with:

```bash
openssl rand -base64 48   # JWT_SECRET
openssl rand -hex 32      # TOKEN_ENCRYPTION_KEY (optional)
```

#### `TRUST_PROXY` — get this right

Express resolves `req.ip` by walking back this many hops through
`X-Forwarded-For`, and **rate limiting keys on the result**. Set it too low and
every user collapses into a single bucket (the nearest proxy's IP), so one
active user throttles everyone. Set it too high and a client can forge
`X-Forwarded-For` to escape their own limit.

| Topology | Value |
|---|---|
| browser → Caddy → nginx → backend (**this stack**) | `2` |
| browser → nginx → backend | `1` |
| backend exposed directly | `0` |

#### `TOKEN_ENCRYPTION_KEY` — optional

Spotify access and refresh tokens are encrypted with AES-256-GCM before being
written to MongoDB. When this variable is unset the key is derived from
`JWT_SECRET`, which means **rotating `JWT_SECRET` invalidates every stored
Spotify token** and all users must reconnect. Set an explicit key to decouple
the two.

Rows written before this change hold plaintext and keep working; each is
re-written encrypted the next time that user's token refreshes.

### Frontend `frontend/.env.production`

```env
REACT_APP_API_BASE_URL=/api
```

## Deploy

```bash
cd /path/to/Spotify
docker compose --env-file .env.docker build
docker compose --env-file .env.docker up -d
```

The stack binds only to `127.0.0.1:8081`. It does not manage TLS or public ports.

## Reverse proxy

Add to the server-wide Caddy (see the repo-root `Caddyfile` for a fuller
reference including logging and timeouts):

```caddy
spotify.komill.dev {
  encode gzip zstd
  reverse_proxy 127.0.0.1:8081
}
```

To use a different private port, change `WEB_PORT` in `.env.docker`.

## Health endpoints

| Endpoint | Purpose | Behaviour |
|---|---|---|
| `GET /health` | Liveness | Always 200 while the process is up. Never reports dependencies, so an orchestrator does not restart a healthy process because the database blinked. |
| `GET /health/ready` | Readiness | 200 only when MongoDB is connected; 503 otherwise. This is what the container healthcheck and `depends_on: service_healthy` gate on. |
| `GET /metrics` | Latency & error rates | **Requires a session token.** Per-route and per-upstream p50/p95/p99, error rate, memory, uptime. |

## Verify

```bash
docker compose ps
docker compose logs --tail=100 backend
curl -s http://127.0.0.1:8081/health/ready | jq
curl -s https://spotify.komill.dev | head -5
```

Expected in the backend logs (structured JSON, one object per line):

```json
{"level":"info","message":"MongoDB connected","host":"…","database":"…"}
{"level":"info","message":"server listening","port":8888,"environment":"production"}
```

Every request emits a line carrying `requestId`, `method`, `path`, `status` and
`durationMs`. Anything slower than 1s is logged at `warn` as `slow request`.
Responses carry `X-Request-Id` and `X-Response-Time` for correlation.

## Observability

Find the slowest endpoints:

```bash
TOKEN=$(curl -sX POST https://spotify.komill.dev/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"…","password":"…"}' | jq -r .token)

curl -s https://spotify.komill.dev/metrics -H "Authorization: Bearer $TOKEN" \
  | jq '.latency | to_entries | sort_by(-.value.p95Ms) | .[:10]'
```

Series are named `http <METHOD> <route>` for inbound requests and
`spotify …` / `lyrics …` for upstream calls, so a slow endpoint can be
attributed to our own handler or to a third party. Metrics are per-process and
in-memory — they reset on restart, and with multiple replicas each must be
scraped separately.

Trace one request end to end:

```bash
docker compose logs backend | grep '"requestId":"<id>"'
```

## Update after code changes

```bash
git pull
docker compose --env-file .env.docker build
docker compose --env-file .env.docker up -d
```

Deploys are zero-downtime for in-flight requests: the backend traps `SIGTERM`,
stops accepting connections, drains open requests, then closes the database
connection (with a 10s force-exit ceiling).

## Local development

```bash
# Backend — needs a local mongod or an Atlas URL in backend/.env
cd backend && npm install && npm run dev

# Frontend
cd frontend && npm install && npm start
```

### Tests

```bash
cd backend
npm run verify        # typecheck + full suite
npm test              # 105 integration tests
npm run bench         # per-endpoint p50/p95/p99
```

The suite starts a throwaway `mongod` on a random port automatically, so
MongoDB must be installed and on `PATH`. To run against an existing instance:

```bash
TEST_MONGO_URL=mongodb://127.0.0.1:27017/spotify-test npm test
```

## Operational notes

- **Containers run unprivileged** (`node` and `nginx` users) with
  `no-new-privileges`. nginx listens on 8080 so no step needs root.
- **Logs rotate** at 10 MB × 5 files for the backend, × 3 for web. Without this
  the default json-file driver grows until it fills the droplet's disk.
- **Rate limits are in-process.** Correct for this single-replica deployment;
  scaling horizontally requires a shared store (Redis) or the limits multiply by
  the replica count.
- **Memory limits** are 512 MB backend / 256 MB web.

## Security posture

- Passwords hashed with bcrypt (cost 12); the hash is `select: false` and never
  leaves the database.
- Spotify tokens encrypted at rest with AES-256-GCM.
- Session tokens and Spotify OAuth `state` carry distinct purpose claims, so a
  `state` value cannot be replayed as a session token.
- Rate limits: 10 logins / 15 min / IP, 5 signups / hour / IP, 240 player calls
  and 120 general API calls per minute per user. IPv6 clients are keyed by /64
  so they cannot rotate addresses within their own allocation to escape a limit.
- `helmet` sets CSP, HSTS (production), `nosniff` and `no-referrer`;
  `x-powered-by` is disabled.
- Error responses never include stack traces or driver internals in production.
- Request bodies capped at 100 KB by the app and 256 KB at nginx.

## Known follow-ups

Deliberately out of scope; each is a judgement call rather than a defect:

1. **Auth tokens live in `localStorage`** and are therefore readable by any XSS.
   Moving to httpOnly cookies is the correct fix but reshapes the auth flow end
   to end and requires CSRF protection.
2. **CRA 5 build toolchain** carries known advisories in `react-scripts`
   dependencies (webpack, svgo, workbox, the dev server). None reach the shipped
   browser bundle — verified — but migrating to Vite would clear them and
   substantially cut build time.
3. **The player polls.** Server-Sent Events would cut both latency and Spotify
   quota use considerably.
4. **Two lockfiles per package.** `yarn.lock` and `package-lock.json` coexist in
   both `backend/` and `frontend/`. They are currently *consistent* (both
   resolve express 4.22.2, and both carry the dependencies added here), so
   nothing is broken today — but keeping two in sync by hand is a standing
   hazard, and only `package-lock.json` is authoritative: the Dockerfiles and
   every script use `npm ci`. Recommend deleting the `yarn.lock` files, or
   committing to yarn everywhere — not both.
5. **`frontend/.git` is a damaged git directory** containing real commit history
   (40 objects, a reflog with actual commits) but no `HEAD`, refs or config. It
   is not the active repository and is excluded from the Docker build. Do not
   delete it blindly — recover it with
   `git --git-dir=frontend/.git fsck --lost-found` first if that history matters.
