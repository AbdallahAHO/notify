# Notify

An agent-ready HTTP API (Cloudflare Workers, or Node + SQLite in Docker) that sends **asks** (a message, notification, approval or question) to
enrolled **destinations** (ESP32 devices over WebSockets, webhooks) and brings the answer back. Built on
[agent-api-kit](https://github.com/AbdallahAHO/agent-api-kit) 1.5.0 (the standard: its `docs/STANDARD.md`). Callers:
agents over HTTP, MCP (`/mcp`) or A2A (`/a2a`), n8n, scripts.

## Commands

`pnpm install` · `pnpm dev` (`wrangler dev --ip 0.0.0.0 --port 8787`, local D1 and Durable Objects; `/docs`,
`/llms.txt`, `/mcp`) · `pnpm dev:node` / `pnpm start` (the Node build, `src/server.ts`, SQLite in `.state/`) ·
`pnpm test` (Node project + workerd project) · `pnpm typecheck` · `pnpm guide` (after editing `guide/`) ·
`pnpm migrations` (after adding a migration step) · `pnpm run deploy` (never `pnpm deploy`: guide, migrations,
`wrangler d1 migrations apply --remote`, `wrangler deploy`) · `pnpm run setup [-- --dry-run] [--domain h] [--account id]`
(never `pnpm setup`, pnpm's own command: a cloner's one-command Cloudflare bootstrap, `scripts/setup.ts`) ·
`docker compose up` (the Node build, state in a volume).

Local secrets: copy `.dev.vars.example` to `.dev.vars`. A key for yourself:
`node -e "const c=require('node:crypto');const k='ntf_'+c.randomBytes(24).toString('base64url');console.log(k, c.createHash('sha256').update(k).digest('hex'))"`
→ the key goes to the client, `name:<hash>` into `API_KEYS`.

## Layout

| Path | What |
|---|---|
| `src/app.ts` | the wiring only: auth (open paths for the self-authenticated device and answer URLs), features, `GET /api`, guide, MCP (tools, prompts, skills), A2A over `create_ask` |
| `src/worker.ts`, `wrangler.jsonc` | Workers entry: D1 → `openDb(drizzle(env.DB))` → `createApp` with the DeviceHub channel; device upgrades go straight to `src/devices/cloudflare/connect.ts`; exports `DeviceHub` |
| `src/server.ts`, `Dockerfile`, `docker-compose.yml`, `container/entrypoint.sh` | Node entry: SQLite file → `createApp` with the Node hub, one port for HTTP and device sockets; `startServer` is what tests run; the entrypoint passes only the env the API reads (add new vars there) |
| `src/devices/connect.ts` | the upgrade checks both transports make (426 without upgrade, 401 for an unknown or revoked token) |
| `src/devices/node/hub.ts` | the Node transport: a `ws` hub in-process, same protocol (ping/pong, 2 sockets, 4000/4001) |
| `src/devices/session.ts` | runtime-neutral device conversation: frames owed on connect, what a device line means (acks, status), the next queued asks once a slot frees |
| `src/devices/cloudflare/` | the Workers transport (root `tsc` excludes it): `hub.ts` the `DeviceHub` Durable Object (hibernation API only, socket cap), `connect.ts` the upgrade route (token by hash → 401/426), `channel.ts` the lifecycle's `DeviceChannel` over DO stubs |
| `src/features/destinations/` | devices and webhooks: enroll (token or secret shown once), list (`tag`, `kind`, `online`), rename/retag, revoke (closes the socket with 4001) |
| `src/features/asks/` | asks + deliveries; `lifecycle.ts` is the one place that sends, takes acks, finishes (first final ack wins by a conditional update), retracts, expires and calls back, used by handlers and the DO alike |
| `src/features/pairing/` | the device code flow (`docs/device-protocol.md` "Pairing over Wi-Fi"): start (open, 10/h per IP), poll (device secret; token minted at collection, once, then 410), approve (API key, 30/h); codes and secrets stored hashed |
| `src/features/index.ts` | `FEATURES` and the `Feature` shape; `register` gets `{ db, guards, outbound }` |
| `src/kit/` | the copied kit (`kit.json`); module READMEs say what each is for |
| `guide/` → `src/guide.gen.ts` | the agent guide (`llms.txt`, `agents/*.md`, `skills/notify/`); endpoint and tool lists are generated placeholders |
| `docs/device-protocol.md` | the device ↔ server contract (v1), shared with the buddy-kit firmware. Change it only by bumping `v`, in step with the firmware |
| `test/api.test.ts` | kit checks (`lintOpenApi`, `guideGaps`, `guideRoutes`, `toolRoutes`, `toolsRun`), guide module freshness, the `.accept(` guard |
| `test/workers/` | workerd: the whole device loop over a real WebSocket, reconnect, socket cap, inbox of 4, revoke, 401/426; pairing (flow, expiry, wrong secret, reuse, rate limit) |
| `test/node-devices.test.ts` | the same device loop against the Node hub over a real port |
| `test/setup.test.ts` | the pure parts of `scripts/setup.ts` (config read/patch, output parsing, the plan) |
| `.github/workflows/` | `ci.yml` (typecheck, Node and workerd tests on PRs and main), `deploy.yml` (on `v*` tags or by hand: tests, then `pnpm run deploy` with repo secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`); actions pinned by SHA |

## Rules and gotchas

- Only a feature's `repo.ts` queries the database, inside the DO too. Durable Object storage holds nothing: state is D1.
- WebSockets only through `ctx.acceptWebSocket` (hibernation); a test fails on any other `.accept(`. Per-socket state
  lives in `serializeAttachment`, never class fields (lost on hibernation). Heartbeat `ping`/`pong` is a runtime
  auto-response and never wakes the object.
- Handlers don't read `c.env` or assume `c.executionCtx`: MCP and A2A call routes in-process without them. Bindings
  come in through `createApp({ outbound })`; slow sends use `waitUntil` when there is one, else are awaited.
- Waits (`?wait=`, 0–30 s) poll D1 about once a second in the Worker (CPU billed, not wall time); no DO for waits.
- Expiry is lazy (on read, list, ack, device reconnect); the `expired` callback fires then, not at the deadline.
- Length limits are in the zod schemas (400 `bad_request` naming the field); cross-field rules (actions per kind,
  `to` matching nothing) are 422 `unprocessable`.
- A migration step never changes once shipped; add a step and run `pnpm migrations`.
- Node: `src/server.ts` overwrites `cf-connecting-ip` with the socket address (or the proxy's value when `TRUST_PROXY`
  is `cloudflare`/`1`) before the app sees the request, so per-IP limits can't be reset with a forged header.
- `pnpm dev` hangs on `localhost:8787` if another `workerd` already holds that port (`lsof -iTCP:8787`).

## Seams (for the Node twin, the console, and cloners)

- **Device transport.** The lifecycle talks to devices only through `DeviceChannel` (`push(destinationId, frames)`
  for notify and retract frames, `close`, `online`), passed into `createApp({ outbound: { devices } })`. Inbound,
  a transport calls `deviceSession(db, outbound)`: `connected(id)` → frames to send, `received(id, line)` → acks
  applied, frames to send back. Routes and handlers never import a transport. Two exist: `src/devices/cloudflare/`
  (a Durable Object per device) and `src/devices/node/` (one in-process `ws` hub). The Node hub keeps sockets in
  memory, so the Node build runs as a single instance.
- **Console (notify-console, another repo).** `CONSOLE_ORIGINS` (comma-separated) feeds `createAgentApi`'s
  `corsOrigins`. It polls `GET /api/asks?updatedSince=<previous asOf>` (each list answers `asOf`) and reads
  destinations and asks with their delivery states; no SSE.
- **Cloning (public repo).** The owner's values live in `wrangler.jsonc` only: `account_id`, the D1 `database_id`,
  and the commented `routes` custom domain (`notify.aaho.cloud`). `pnpm run setup` rewrites all three for a cloner
  (`--account`/`CLOUDFLARE_ACCOUNT_ID`, the database it creates, `--domain` or workers.dev) and sets `PUBLIC_HOST`; by
  hand, edit those lines and set `PUBLIC_HOST`. Nothing in `src/` names the owner's account or domain.

## Deploying

- Cloudflare: `pnpm run setup` once (creates D1, rewrites `wrangler.jsonc`, deploys, sets secrets), then
  `pnpm run deploy` (not `pnpm deploy`, pnpm's own command) with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
  in the environment. CI deploys a `v*` tag (or a manual run) with the same two repo secrets (`.github/workflows/deploy.yml`).
- Docker / Coolify: `docker compose up -d` (Node + SQLite, one instance; see README).
- The maintainer's production runbook (accounts, tokens, tags) lives outside this repo; nothing here depends on it.
