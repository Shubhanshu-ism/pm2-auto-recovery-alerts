# Phoenix — Technical Documentation

> **Version:** 1.0.0  
> **Last updated:** 2026-07-10  
> **Source of truth:** this document describes the system as implemented in the codebase (branch `simplify_ssh` / current tree).

---

## 1. Overview

Phoenix is a **health-monitoring and auto-recovery engine**. It continuously polls HTTP health endpoints for configured services and, when a service stays down past a configurable failure threshold, can SSH into the host and run PM2 start/restart commands to bring the process back.

| Concern | How Phoenix handles it |
|--------|-------------------------|
| Discovery of what to monitor | MongoDB `HealthTarget` documents (`isActive: true`) |
| Health check | HTTP `GET` with optional timeout + `x-health-token` header |
| Failure counting | In-memory `FailureTracker` (per process) |
| Auto-recovery | SSH + PM2 start/restart via `node-ssh` |
| Alerting | Flock webhook (FlockML attachments) |
| Admin UI / CRUD API | **None** — targets are seeded directly in MongoDB |
| Public HTTP surface | Single liveness route: `GET /health` |

Phoenix is intentionally a focused engine: it does not expose an API to manage targets, does not run as a multi-process cluster, and does not persist failure counters across restarts.

---

## 2. High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                         Phoenix Process                          │
│                                                                  │
│  Express HTTP                    Background Health Poller        │
│  ┌─────────────┐                 ┌────────────────────────────┐  │
│  │ GET /health │                 │  boot delay (5s)           │  │
│  │ helmet      │                 │  loop forever:             │  │
│  │ request ID  │                 │    jitter → fetch targets  │  │
│  │ error handler│                │    evaluate → act          │  │
│  └─────────────┘                 │    sleep 30s               │  │
│                                  └───────────┬────────────────┘  │
│                                              │                   │
│                         ┌────────────────────┼────────────────┐  │
│                         ▼                    ▼                ▼  │
│                  FailureTracker         sshRecovery      Flock   │
│                  (in-memory Maps)       (node-ssh)       webhook │
└─────────────────────────┬────────────────────┬───────────────────┘
                          │                    │
                          ▼                    ▼
                   ┌─────────────┐      ┌─────────────┐
                   │  MongoDB   │      │ Target host │
                   │ HealthTarget│      │ SSH + PM2   │
                   └─────────────┘      └─────────────┘
```

### Runtime model

1. Process starts → loads `.env` → connects MongoDB.
2. Starts the health poller (non-blocking background loop).
3. Starts Express on `PORT` (default `3000`).
4. On `SIGTERM`: closes MongoDB connection, then HTTP server, then exits.

### Critical constraint: single process only

`FailureTracker` stores consecutive-failure counts and “recovery in progress” locks **only in memory**. The poller file documents this explicitly:

> Phoenix must run as a single process (not PM2 cluster mode).

If you run multiple instances against the same DB, each process has its own counters and may trigger concurrent SSH recoveries for the same target.

---

## 3. Project Structure

```
phoenix/
├── src/
│   ├── app.js                      # Entry: Express app + process bootstrap
│   ├── config/
│   │   ├── constants.js            # Timeouts, intervals, limits (SSOT)
│   │   ├── db.js                   # Mongoose connect
│   │   └── logger.js               # Winston logger
│   ├── core/
│   │   └── FailureTracker.js       # In-memory failure + recovery locks
│   ├── cron/
│   │   └── healthPoller.js         # Main polling loop + recovery orchestration
│   ├── models/
│   │   └── HealthTarget.js         # Mongoose schema
│   └── utils/
│       ├── errorHandler.js         # Express global error middleware
│       ├── flockNotifier.js        # Flock webhook alerts
│       ├── requestLogger.js        # Request ID + AsyncLocalStorage
│       └── sshRecovery.js          # SSH connect + PM2 start/restart
├── docs/
│   └── DOCUMENTATION.md            # This file
├── Dockerfile
├── docker-compose.yml
├── package.json
├── .env.example
├── README.md
├── CONTRIBUTING.md
└── LICENSE
```

| Path | Role |
|------|------|
| `src/app.js` | HTTP server, middleware stack, graceful shutdown, starts poller |
| `src/cron/healthPoller.js` | Observe → decide → alert → recover lifecycle |
| `src/core/FailureTracker.js` | Failure counts, recovery lock, incident IDs |
| `src/utils/sshRecovery.js` | SSH auth, PM2 status, start/restart execution |
| `src/utils/flockNotifier.js` | Alert formatting and delivery |
| `src/models/HealthTarget.js` | Target config + recovery telemetry fields |
| `src/config/constants.js` | All tunable timing/threshold constants |

---

## 4. Dependencies

### Runtime (`package.json`)

| Package | Purpose in Phoenix |
|---------|-------------------|
| `express` | Minimal HTTP API |
| `helmet` | Security headers |
| `mongoose` | MongoDB ODM for `HealthTarget` |
| `axios` | Health pings + Flock webhook POST |
| `node-ssh` | SSH sessions for recovery |
| `winston` | Structured logging |
| `uuid` | Request IDs when client does not send `x-request-id` |
| `dotenv` | Environment loading |

### Dev tooling

ESLint (Airbnb base + Prettier), Prettier, nodemon for `npm run dev`.

### Scripts

| Script | Command | Notes |
|--------|---------|-------|
| `start` | `node src/app.js` | Production-style single process |
| `dev` | `nodemon src/app.js` | Local development |
| `start:prod` | `pm2 start src/app.js --name phoenix` | **Fork mode only** — do not use PM2 cluster |
| `lint` / `lint:fix` | ESLint | |
| `test` | Placeholder (exits 1) | No automated tests yet |

---

## 5. Configuration

### 5.1 Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3000` (`DEFAULT_PORT`) | HTTP listen port |
| `MONGODB_URI` | No | `mongodb://localhost:27017/phoenix` | Mongo connection string |
| `FLOCK_WEBHOOK_URL` | No | — | If unset, alerts are logged only (`sent: false`) |
| `NODE_ENV` | No | — | `production` enables file log transports; `development` includes error stacks in HTTP responses |
| `LOG_LEVEL` | No | `info` | Winston log level |

`.env.example` currently shows:

```env
PORT=3030
MONGODB_URI=mongodb://localhost:27017/phoenix
FLOCK_WEBHOOK_URL=https://api.flock.com/hooks/sendMessage/group_id_from_dev_flock
NODE_ENV=development
```

Docker Compose overrides to `PORT=3000` and `MONGODB_URI=mongodb://mongo:27017/phoenix`.

### 5.2 Application constants (`src/config/constants.js`)

These are **code constants**, not env vars. Change them by editing the file and redeploying.

| Constant | Value | Meaning |
|----------|-------|---------|
| `DEFAULT_PORT` | `3000` | Fallback if `PORT` unset |
| `BOOT_DELAY_MS` | `5_000` | Delay after start before first poll cycle |
| `POLL_INTERVAL_MS` | `30_000` | Wait between full poll cycles |
| `JITTER_CEILING_MS` | `5_000` | Random 0–5000 ms delay at the start of each cycle |
| `MAX_CONSECUTIVE_FAILURES` | `10` | After this many consecutive downs, target is **skipped** until process restart or native recovery resets count (see §7.4) |
| `RECOVERY_POLL_INTERVAL_MS` | `5_000` | Interval between post-SSH verify pings |
| `RECOVERY_POLL_MAX_ATTEMPTS` | `12` | Max verify attempts (~60s window) |
| `SSH_READY_TIMEOUT_MS` | `10_000` | SSH connection ready timeout |

---

## 6. Data Model — `HealthTarget`

Mongoose model: `HealthTarget` → collection name **`healthtargets`** (Mongoose default pluralization).

### 6.1 Schema fields

#### Monitoring config

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `name` | String | Yes | — | Human-readable service name (used in logs/alerts) |
| `url` | String | Yes | — | Full health-check URL (e.g. `http://10.0.0.55:4000/health`) |
| `token` | String | **Yes** | — | Sent as header `x-health-token` on every ping |
| `timeout` | Number | No | `5000` | Axios request timeout (ms) |
| `priority` | Number | No | `10` | Sort key: **higher first** |
| `sequence` | Number | No | `1` | Secondary sort: **lower first** (tie-break after priority) |
| `isActive` | Boolean | No | `true` | Only active targets are polled |

#### Nested `ssh` object

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `ssh.enabled` | Boolean | `false` | If false, threshold breach alerts “SSH Recovery Disabled” and does not SSH |
| `ssh.host` | String | — | SSH hostname/IP |
| `ssh.port` | Number | `22` | SSH port |
| `ssh.username` | String | — | SSH user |
| `ssh.sshCredential` | String | — | **Filename only** of private key under `~/.ssh/` (e.g. `id_rsa`) |
| `ssh.sshPassword` | String | — | If set, password auth is used instead of key |
| `ssh.pm2AppName` | String | — | PM2 process name for `pm2 describe` |
| `ssh.projectPath` | String | — | Optional `cd` before start/restart command |
| `ssh.startCommand` | String | — | Used when app is **not** managed by PM2 |
| `ssh.restartCommand` | String | — | Used when app **is** managed by PM2 |
| `ssh.sshFailureThreshold` | Number | `3` | Consecutive downs required before recovery attempt |

#### Recovery telemetry (written by engine after successful SSH recovery)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `lastRecoveryAt` | Date | `null` | When last successful SSH recovery completed |
| `lastRecoveryMethod` | String enum | `null` | Only `'ssh'` or `null` today |
| `lastRecoveryReason` | String | `null` | Failure reason that triggered recovery |
| `lastRecoveryDurationMs` | Number | `null` | Wall time from recovery start to verify success |
| `lastRecoveryId` | String | `null` | Incident ID (`INC-YYYYMMDD-HHMMSS`) |
| `sshRecoveryCount` | Number | `0` | Incremented on each successful SSH recovery |

Timestamps: Mongoose `createdAt` / `updatedAt` enabled.

### 6.2 Example document (matches current schema)

```json
{
  "name": "My Node.js Microservice",
  "url": "http://10.0.0.55:4000/health",
  "token": "shared-secret-token",
  "timeout": 5000,
  "isActive": true,
  "priority": 1,
  "sequence": 1,
  "ssh": {
    "enabled": true,
    "host": "10.0.0.55",
    "port": 22,
    "username": "deploy",
    "sshCredential": "id_rsa",
    "pm2AppName": "my-microservice",
    "projectPath": "/var/www/my-microservice",
    "startCommand": "pm2 start ecosystem.config.js",
    "restartCommand": "pm2 restart my-microservice",
    "sshFailureThreshold": 3
  }
}
```

**Notes:**

- `token` is **required** by the schema; inserts without it fail validation.
- Prefer key-based auth: place the private key at `~/.ssh/<sshCredential>` on the machine running Phoenix (container or host user home).
- Password auth: set `ssh.sshPassword`; if present, key is not used.
- There is no CRUD API — insert/update via MongoDB shell, Compass, or an external admin tool.

### 6.3 Poll ordering

Active targets are loaded as:

```js
HealthTarget.find({ isActive: true }).sort({ priority: -1, sequence: 1 })
```

Higher priority first; same priority → lower `sequence` first. Targets are processed **sequentially** in that order within a cycle (not in parallel).

---

## 7. Health Polling Lifecycle

Implementation: `src/cron/healthPoller.js`.

### 7.1 Loop structure

```
startHealthPoller()
  └─ setTimeout(BOOT_DELAY_MS = 5s)
       └─ while (true)
            ├─ sleep random jitter [0, JITTER_CEILING_MS)
            ├─ fetch active HealthTargets
            ├─ tracker.cleanup(active IDs)
            ├─ for each target (serial):
            │    ├─ skip if failure count >= MAX_CONSECUTIVE_FAILURES (10)
            │    ├─ skip if tracker.isRecovering(id)
            │    ├─ result = evaluateHealth(target)
            │    └─ processHealthResult(target, result)
            └─ sleep POLL_INTERVAL_MS (30s)
```

Approximate cycle period: **30s + 0–5s jitter** (plus time spent polling/recovering). Boot waits an extra 5s before the first cycle.

### 7.2 Observe: `evaluateHealth` / `pingTarget`

```http
GET {healthTarget.url}
Headers: x-health-token: {healthTarget.token}
Timeout: healthTarget.timeout (ms)
```

| Outcome | Condition | Result status |
|---------|-----------|---------------|
| Success | HTTP response without throw | `healthy` |
| Dependency issue | HTTP **503** with response body | `dependency_down` (+ `responseData`) |
| Down | Timeout, other HTTP errors, network errors | `down` (+ structured `failureReason`) |

Failure reason mapping (`toFailureReason`):

| Axios condition | Domain reason |
|-----------------|---------------|
| `error.code === 'ECONNABORTED'` | `Timeout after {timeout}ms` |
| `error.response` present | `HTTP {status}` |
| `error.request` only | `Unreachable` |
| Other | `error.message` |

`evaluateHealth` is side-effect free: it does not mutate tracker state or send alerts.

### 7.3 Act: `processHealthResult`

#### Status: `healthy` → `handleHealthy`

- If prior failure count > 0: log `healthTarget.recovered_natively`, send ✅ Flock alert, **reset** failure count.
- Else: log `healthTarget.healthy` only (no alert).

#### Status: `dependency_down` → `handleDependencyDown`

Meaning: the process answered with **503** — treated as “node is alive, dependency is bad.”

- If failure count was **0**: log + send ⚠️ dependency alert (includes response JSON).
- Always **reset** failure count (does not escalate to SSH).
- Does **not** treat ongoing 503s as consecutive failures for recovery.

#### Status: `down` → `handleTargetDown`

1. Increment failure count.
2. Log `healthTarget.down` with count + reason.
3. On **first** failure only: send ⚠️ “Failure Detected” alert.
4. If `ssh.sshFailureThreshold` is defined **and** count ≥ threshold → `attemptSSHRecovery`.

Note: `sshFailureThreshold` defaults to `3` on the schema. If a document somehow has `ssh` without threshold, Mongoose default applies on create; existing documents without the field would leave `sshThreshold` as `undefined` and skip recovery (the check is `sshThreshold !== undefined`).

### 7.4 Skip rules

| Condition | Behavior |
|-----------|----------|
| `failureCount >= 10` | Target skipped for remaining cycles; **no further pings** while count stays ≥ 10 |
| Recovery lock active | Target skipped until `finally` in `attemptSSHRecovery` clears the lock |

**Implication of max failures:** once a target hits 10 consecutive downs without a successful `healthy` result processed, Phoenix stops polling it. Because it is no longer polled, it cannot “recover natively” into a healthy handler either. Clearing this requires:

- process restart (in-memory counts wiped), or
- removing the target from the active set and re-adding after restart, or
- code change / manual intervention.

Successful SSH recovery resets the counter. Native recovery only works if the target is still being polled (count &lt; 10).

### 7.5 Tracker cleanup

After each fetch, `tracker.cleanup(activeIds)` removes failure/recovery state for IDs no longer in the active set (deleted or deactivated targets). Prevents unbounded Map growth.

---

## 8. SSH Recovery Flow

Implementation: `attemptSSHRecovery` in `healthPoller.js` + `executeSSHRecovery` in `sshRecovery.js`.

### 8.1 Orchestration (`attemptSSHRecovery`)

```
if !ssh.enabled
  → alert "SSH Recovery Disabled" / return

incidentId = tracker.startRecovery(id)   // locks target
try
  alert "Escalating to SSH Recovery" + incidentId
  result = executeSSHRecovery(target, incidentId)

  if !result.success
    → alert aborted with stage + reason
    → return (failure count NOT reset)

  recovered = verifyRecovery(target)     // up to 12 × 5s pings
  if recovered
    → recordRecovery(...) to MongoDB
    → tracker.reset(id)
    → alert success
  else
    → alert "PM2 restarted but app didn't recover"
finally
  tracker.endRecovery(id)                // unlock
```

**Recovery lock:** while recovering, the main poller skips that target so overlapping recoveries for the same ID do not start. Other targets continue to be polled in the same cycle (recovery is awaited inline, so the cycle blocks until recovery finishes).

### 8.2 Incident IDs

Generated by `FailureTracker._generateIncidentId()`:

```
INC-YYYYMMDD-HHMMSS
```

Example: `INC-20260710-143052`.

Used in logs, Flock messages, and persisted as `lastRecoveryId` on success.

### 8.3 SSH execution stages (`executeSSHRecovery`)

| Stage | What happens |
|-------|----------------|
| `validation` | Input validation (host, username, safe `pm2AppName` / credential / path / port) |
| `ssh_connect` | Connect with password **or** private key at `~/.ssh/{sshCredential}` |
| `pm2_status` | `pm2 describe {pm2AppName}` (shell profile sourced first) |
| `restart` | Run `restartCommand` or `startCommand` |
| `disconnect` / `success` | Dispose session; return success |
| (any stage on error) | Catch returns `{ success: false, stage, reason }` |

Shell prefix applied to remote commands:

```bash
source ~/.zshrc 2>/dev/null || source ~/.bashrc 2>/dev/null || true;
```

This ensures `pm2` is on `PATH` for non-interactive SSH sessions when the user’s shell profile defines it.

#### Auth selection

```
if sshPassword set → password auth
else → privateKeyPath = $HOME/.ssh/{sshCredential}
       missing file → fail: "SSH Key not found at ..."
```

#### PM2 status decision

| `pm2 describe` outcome | Behavior |
|------------------------|----------|
| Empty / “not found” / “doesn't exist” / “process or namespace” | Treat as **not managed** → use `startCommand`, recovery type `START` |
| Output contains status `errored` | **Abort** recovery: crash-loop / errored state (manual intervention) |
| Managed and not errored | Use `restartCommand`, recovery type `RESTART` |
| `pm2 describe` throws | Treated as not managed (warn logged) |

#### Command execution

```bash
# with projectPath:
source ...; cd "{projectPath}" && {startCommand|restartCommand}

# without projectPath:
source ...; {startCommand|restartCommand}
```

Non-zero exit code → failure with stderr snippet (up to 500 chars).

SSH session is always disposed in `finally`.

### 8.4 Input validation (security)

`validateInput` enforces:

| Field | Rule |
|-------|------|
| `pm2AppName` | Required; regex `^[a-zA-Z0-9_-]+$` |
| `sshCredential` | If present: same safe name regex (no path traversal) |
| `projectPath` | If present: `^[/a-zA-Z0-9_\- ]+$` |
| `port` | If present: number 1–65535 |
| `host`, `username` | Required |

This reduces injection risk when values from MongoDB are interpolated into remote shell commands.

### 8.5 Post-recovery verification (`verifyRecovery`)

After SSH reports success:

1. Wait 5s, then `pingTarget`.
2. Repeat up to **12** attempts (~60s).
3. First successful HTTP response → verified.
4. All fail → recovery considered failed (SSH may have run, but app health never came up).

### 8.6 Telemetry persistence (`recordRecovery`)

On verified success only:

```js
{
  lastRecoveryAt: now,
  lastRecoveryMethod: 'ssh',
  lastRecoveryReason: <failureReason that triggered recovery>,
  lastRecoveryDurationMs: Date.now() - startTime,
  lastRecoveryId: incidentId,
  $inc: { sshRecoveryCount: 1 }
}
```

### 8.7 Return shape of `executeSSHRecovery`

Success:

```js
{ success: true, stage: 'success', recoveryType: 'START' | 'RESTART' }
```

Failure:

```js
{ success: false, stage: '<stage>', reason: '<message>' }
```

> **Note:** Flock success/failure messages may mention `result.diagnosticsPath`. In the current `simplify_ssh` implementation, diagnostic file collection was removed; `diagnosticsPath` is not set on return values (alerts may show `undefined` / `None`).

---

## 9. FailureTracker (In-Memory State)

File: `src/core/FailureTracker.js`.

| Structure | Key | Value |
|-----------|-----|--------|
| `_failures` | `healthTargetId` (string) | consecutive failure count |
| `_recovering` | `healthTargetId` | `{ startedAt, incidentId }` |

### API

| Method | Behavior |
|--------|----------|
| `increment(id)` | count++ ; return new count |
| `reset(id)` | delete failure entry |
| `getCount(id)` | current count or 0 |
| `isFirstFailure(id)` | count === 1 |
| `shouldRecover(id, threshold)` | count ≥ threshold |
| `isRecovering(id)` | recovery lock present |
| `startRecovery(id)` | set lock + generate incident ID |
| `endRecovery(id)` | clear lock |
| `cleanup(activeIds)` | drop state for inactive/missing IDs |

State is **lost on process restart**. After restart, all targets start at failure count 0.

---

## 10. Alerting (Flock)

File: `src/utils/flockNotifier.js`.

### Delivery

- `POST` to `process.env.FLOCK_WEBHOOK_URL`.
- Payload: main `text`, `notification` (push text), and `attachments` with FlockML view.
- Returns `{ sent: true|false }`. Missing webhook or HTTP error → `sent: false` (errors logged).

### Severity styling (emoji heuristic)

| Signal in message | Status text | Color |
|-------------------|-------------|-------|
| contains `✅` | System Recovered | green `#00c853` |
| contains `⚠️` or `🔧` | System Warning | orange `#ffb300` |
| else | Critical Alert | red `#d50000` |

Markdown-ish `**bold**` and newlines are converted to FlockML (`<strong>`, `<br/>`) after XML escaping.

### When alerts fire (as implemented)

| Event | Example tone |
|-------|----------------|
| First consecutive down | ⚠️ Failure Detected |
| HTTP 503 dependency (first observation after healthy) | ⚠️ Dependency Issue |
| Threshold hit, SSH off | ❌ SSH Recovery Disabled |
| SSH recovery starts | 🔧 Escalating… + incident ID |
| SSH exec fails | ❌ SSH Recovery Aborted |
| Verify succeeds | ✅ SSH Recovery Successful |
| Verify fails | ❌ SSH Recovery Failed |
| Comes back without SSH | ✅ RECOVERED naturally |
| Healthy with no prior failures | No alert |

---

## 11. HTTP API

Phoenix exposes almost no HTTP surface. It is not a management API.

### `GET /health`

Liveness for Phoenix itself (load balancers / k8s / compose healthchecks).

**Response `200`:**

```json
{
  "message": "API is working",
  "status": 200,
  "error": false,
  "data": {}
}
```

### Middleware stack

1. `helmet()`
2. `express.json()` / `express.urlencoded({ extended: true })`
3. `logIncomingRequests` — sets `req.id` and response header `x-request-id` (from client header or new UUID); binds AsyncLocalStorage for logger correlation
4. Routes
5. `globalErrorCatcher` — JSON error body; stack only when `NODE_ENV === 'development'`

### Process-level safety

- `uncaughtException` / `unhandledRejection` → log and `process.exit(1)`
- `SIGTERM` → close MongoDB, close HTTP server, exit 0

---

## 12. Logging

File: `src/config/logger.js` (Winston).

| Environment | Transports |
|-------------|------------|
| Non-production | Colorized console |
| `NODE_ENV=production` | Console + rotating files under `logs/error.log` and `logs/combined.log` (10 MB × 5 files each) |

- Default meta: `{ service: 'phoenix-engine' }`
- Level: `LOG_LEVEL` or `info`
- Request IDs injected from AsyncLocalStorage when present
- Structured events in poller/SSH use object logs, e.g. `{ event: 'healthTarget.down', ... }`

`logs/` is gitignored.

---

## 13. Deployment

### 13.1 Local

```bash
# Prerequisites: Node.js 18+, MongoDB
cp .env.example .env
# edit MONGODB_URI, FLOCK_WEBHOOK_URL, PORT
npm install
npm run dev    # or npm start
```

Ensure SSH private keys exist at `~/.ssh/<sshCredential>` for targets using key auth.

### 13.2 Docker Compose

```bash
cp .env.example .env   # set FLOCK_WEBHOOK_URL at minimum
docker-compose up -d
```

Services:

| Service | Image / build | Ports | Notes |
|---------|---------------|-------|-------|
| `phoenix` | build `Dockerfile` (`node:18-alpine`) | `3000:3000` | `npm ci --only=production`, `npm start` |
| `mongo` | `mongo:6` | `27017:27017` | volume `mongo-data` |

**SSH keys in Docker:** the image does not mount host `~/.ssh` by default. For real recovery from containers you must mount keys (or use password auth) and ensure the container user home resolves key paths correctly — not configured out of the box.

### 13.3 PM2 (`npm run start:prod`)

```bash
pm2 start src/app.js --name phoenix
```

Use **one instance** (fork mode). Do **not** enable cluster mode.

---

## 14. End-to-End Scenario Walkthrough

Assume `sshFailureThreshold: 3`, poll every ~30s.

| Cycle | Target response | Failure count | Actions |
|-------|-----------------|---------------|---------|
| 1 | Timeout | 1 | ⚠️ First-failure alert |
| 2 | Timeout | 2 | Log only |
| 3 | Timeout | 3 | 🔧 SSH recovery → PM2 restart → verify pings → ✅ or ❌; lock during recovery |
| Later | 200 OK before max | 0 | If count was &gt; 0 and no SSH: ✅ natural recovery alert |
| Ongoing | 503 | 0 | ⚠️ dependency alert once when transitioning from zero failures; no SSH |
| Down × 10 | still down | 10 | Subsequent cycles **skip** until restart |

---

## 15. Operational Constraints & Limitations

Documented as **current behavior**, not a wishlist:

1. **Single process** — shared nothing for failure state; multi-replica unsafe for recovery.
2. **No management API** — all target CRUD is out-of-band MongoDB.
3. **In-memory counters** — restart clears failure history and unlocks all recoveries.
4. **Max consecutive failures (10)** can permanently silence a target until process restart.
5. **Serial polling** — one slow/hanging target (up to its timeout) delays others in the same cycle; SSH recovery further blocks the cycle.
6. **SSH recovery assumes PM2** — start/restart commands are free-form strings but status logic is PM2-specific (`pm2 describe`).
7. **Errored PM2 state aborts auto-recovery** — intentional (crash loop); needs manual fix.
8. **Diagnostics paths** referenced in some alerts are not populated after the simplify-SSH refactor.
9. **No automated tests** — `npm test` is a stub.
10. **Secrets in MongoDB** — `token`, optional `sshPassword` stored as plain fields; protect DB access accordingly.
11. **Docker + SSH keys** require extra volume/config not present in default compose.
12. **Flock-only alerting** — no Slack/PagerDuty/email adapters in tree.

---

## 16. Module Reference (Quick)

| Export | Module | Consumers |
|--------|--------|-----------|
| Express `app` + `start()` | `src/app.js` | `npm start` / nodemon |
| `connectDB` | `src/config/db.js` | app bootstrap |
| constants | `src/config/constants.js` | poller, SSH, app |
| `logger` | `src/config/logger.js` | everywhere |
| `FailureTracker` | `src/core/FailureTracker.js` | poller (singleton instance) |
| `startHealthPoller` | `src/cron/healthPoller.js` | app bootstrap |
| `HealthTarget` | `src/models/HealthTarget.js` | poller |
| `sendFlockAlert` | `src/utils/flockNotifier.js` | poller |
| `executeSSHRecovery`, `validateInput` | `src/utils/sshRecovery.js` | poller |
| `logIncomingRequests`, `asyncLocalStorage` | `src/utils/requestLogger.js` | app, logger |
| `globalErrorCatcher` | `src/utils/errorHandler.js` | app |

---

## 17. License & Contributing

- License: **ISC** (see `LICENSE`).
- Contributions: fork from `main`, lint with `npm run lint`, open PRs; see `CONTRIBUTING.md`.

---

## 18. Glossary

| Term | Meaning |
|------|---------|
| HealthTarget | MongoDB document defining one monitored endpoint + optional SSH recovery config |
| Failure count | Consecutive `down` results for a target in the current process lifetime |
| Incident ID | Timestamp-based ID for one SSH recovery attempt |
| Native recovery | Service returns healthy without Phoenix SSH intervention |
| Dependency down | Target returns HTTP 503 (alive but reporting dependency failure) |
| Recovery verify | Post-SSH health pings confirming the app actually came back |
| Jitter | Random delay to avoid thundering-herd alignment of poll cycles |
