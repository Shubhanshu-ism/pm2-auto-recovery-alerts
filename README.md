# Phoenix

Phoenix is a resilient **health-monitoring and auto-recovery engine**. It continuously polls configured HTTP endpoints and can automatically SSH into a target host to start or restart PM2 processes when a service stays down past a failure threshold.

> **Full technical documentation:** [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) — architecture, data model, poller lifecycle, SSH recovery, alerting, deployment, and operational constraints as implemented today.

## Features

- **Health polling** — Sequential HTTP checks with per-target timeout, auth token header, priority ordering, and cycle jitter
- **Smart failure handling** — Consecutive-failure tracking, first-failure alerts, dependency (HTTP 503) vs full-down distinction
- **SSH auto-recovery** — Key or password auth; PM2 `describe` to choose start vs restart; post-recovery health verification
- **Flock alerting** — Webhook notifications for failures, escalations, and recoveries (FlockML-formatted)
- **Recovery telemetry** — Successful SSH recoveries recorded on the target document in MongoDB

## Why use Phoenix? (When PM2 isn't enough)

PM2 is excellent at restarting processes that crash (e.g. `process.exit(1)` or fatal uncaught exceptions). However, **PM2 cannot detect application-level zombie states.** 

You need Phoenix when:
* **Event Loop Blocked:** The Node.js process is technically "running", but it's frozen and cannot accept HTTP requests.
* **Database Deadlocks:** The API is up, but all connections to the database are stuck.
* **Memory Leaks:** The application is crawling and dropping requests, but hasn't OOM-crashed yet.

In these scenarios, PM2 thinks the process is perfectly healthy (`status: online`), but your users are getting timeouts. Phoenix actively pings the HTTP endpoints, detects these silent failures, and forcibly kicks PM2 over SSH to resolve the zombie state.

## How it works (short)

```
Boot → wait 5s → loop forever:
  jitter → load active HealthTargets from MongoDB
  for each target (priority ↓, sequence ↑):
    GET url with x-health-token
    if down: increment failures → at threshold: SSH + PM2 recovery → verify
    if 503: alert dependency issue (no SSH)
    if healthy after failures: native recovery alert
  sleep ~30s
```

**Important:** Failure state is **in-memory**. Run **one Phoenix process only** (do not use PM2 cluster mode).

## Getting started (Beginner Setup)

Phoenix can be run either directly on your local machine using Node.js, or inside isolated containers using Docker. 

### Method 1: Docker & Containerization (Easiest)
If you don't want to install databases or configure environments manually, Docker handles everything for you. 

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) on your machine.
2. Clone this repository and open the folder in your terminal.
3. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
4. Start the entire stack (Phoenix + MongoDB) in the background:
   ```bash
   docker-compose up -d
   ```
5. To view the live logs of the engine running:
   ```bash
   docker-compose logs -f
   ```
6. To shut everything down when you are finished:
   ```bash
   docker-compose down
   ```
*Note: SSH recovery from Docker requires mounting private keys (or using password auth). Default compose does not mount `~/.ssh`.*

### Method 2: Local Setup (Node.js)
If you prefer running the code directly on your machine without Docker:

1. Ensure you have **Node.js v18+** installed.
2. Ensure you have **MongoDB** installed and running locally on port 27017.
3. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
4. Copy the environment file and customize your variables (e.g. `API_KEY`):
   ```bash
   cp .env.example .env
   ```
5. Start the development server (auto-restarts on code changes):
   ```bash
   npm run dev
   ```

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTP port |
| `MONGODB_URI` | `mongodb://localhost:27017/phoenix` | MongoDB connection string |
| `FLOCK_WEBHOOK_URL` | — | Flock webhook; if unset, alerts are log-only |
| `NODE_ENV` | — | `production` enables file logs under `logs/` |
| `LOG_LEVEL` | `info` | Winston log level |
| `SSH_KEYS_DIR` | `~/.ssh/` | Override the default directory where SSH keys are loaded from |

## Configuring targets

Phoenix provides a secured HTTP API to manage your `HealthTarget` documents. 

### Setting your API Key
Before using the API, you must generate a secret key and add it to your `.env` file:
```env
API_KEY=your_super_secret_random_string_here
```
All API requests must include this key in the `X-API-Key` header.

### API Schema example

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

| Field | Notes |
|-------|--------|
| `token` | **Required.** Sent as `x-health-token` on every health request |
| `ssh.sshCredential` | Private key **filename** (e.g. `id_rsa`). By default searched in `~/.ssh/`, but can be overridden with `SSH_KEYS_DIR` env variable. |
| `ssh.sshPassword` | Optional; if set, used instead of key auth |
| `ssh.sshFailureThreshold` | Consecutive downs before SSH recovery (default `3`) |
| `priority` / `sequence` | Sort: higher priority first, then lower sequence |

Full field list and recovery telemetry fields: [docs/DOCUMENTATION.md §6](docs/DOCUMENTATION.md#6-data-model--healthtarget).

### Example: Creating a target via API
```bash
curl -X POST http://localhost:3000/api/targets \
  -H "X-API-Key: your_super_secret_random_string_here" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My Node.js Microservice",
    "url": "http://10.0.0.55:4000/health",
    "token": "shared-secret-token",
    "timeout": 5000,
    "priority": 1,
    "sequence": 1,
    "isActive": true,
    "ssh": {
      "enabled": true,
      "host": "10.0.0.55",
      "port": 22,
      "username": "deploy",
      "sshCredential": "id_rsa",
      "pm2AppName": "my-microservice",
      "projectPath": "/var/www/html/my-microservice",
      "startCommand": "pm2 start ecosystem.config.js",
      "restartCommand": "pm2 restart my-microservice",
      "sshFailureThreshold": 3
    }
  }'
```

## HTTP APIs

### Target Management API
*(Note: All `/api/targets` endpoints require the `X-API-Key` header).*

#### 1. List all targets (GET)
```bash
curl -X GET http://localhost:3000/api/targets \
  -H "X-API-Key: your_super_secret_random_string_here"
```

#### 2. Get a single target by ID (GET)
```bash
curl -X GET http://localhost:3000/api/targets/<TARGET_ID> \
  -H "X-API-Key: your_super_secret_random_string_here"
```

#### 3. Update a target (PUT)
Overrides the config fields.
```bash
curl -X PUT http://localhost:3000/api/targets/<TARGET_ID> \
  -H "X-API-Key: your_super_secret_random_string_here" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My Node.js Microservice (Updated)",
    "url": "http://10.0.0.55:4000/health",
    "token": "skip",
    "isActive": false,
    "ssh": {
      "enabled": false
    }
  }'
```

#### 4. Delete a target (DELETE)
Hard deletes a target permanently.
```bash
curl -X DELETE http://localhost:3000/api/targets/<TARGET_ID> \
  -H "X-API-Key: your_super_secret_random_string_here"
```

### Liveness API
Only the process liveness endpoint is exposed publicly:

```http
GET /health
```

```json
{
  "message": "API is working",
  "status": 200,
  "error": false,
  "data": {}
}
```

## Project layout

```
src/
  app.js                 # Express + bootstrap + graceful shutdown
  config/                # constants, DB, logger
  core/FailureTracker.js # in-memory failure counts & recovery locks
  cron/healthPoller.js   # poll loop, alerts, recovery orchestration
  models/HealthTarget.js # Mongoose schema
  utils/                 # SSH recovery, Flock, request ID, errors
docs/DOCUMENTATION.md    # Detailed technical documentation
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm start` | Run with Node |
| `npm run dev` | Nodemon |
| `npm run start:prod` | PM2 **single** process named `phoenix` |
| `npm run lint` | ESLint |

## Timing defaults (code constants)

| Constant | Value | Meaning |
|----------|-------|---------|
| Boot delay | 5s | Before first poll cycle |
| Poll interval | 30s | Between cycles |
| Jitter | 0–5s | Random delay per cycle start |
| Max consecutive failures | 10 | Target skipped until process restart if still failing |
| Recovery verify | 12 × 5s | Post-SSH health confirmation window |

See `src/config/constants.js` and [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

ISC — see [LICENSE](LICENSE).
