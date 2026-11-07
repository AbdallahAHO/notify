# Notify

An agent-ready HTTP API on Cloudflare Workers that sends **asks** (a message, notification, approval or question) to
enrolled **destinations** (ESP32 devices over WebSockets, webhooks) and brings the answer back. Built on
[agent-api-kit](https://github.com/AbdallahAHO/agent-api-kit) 1.5.0 (the standard: its `docs/STANDARD.md`). Callers:
agents over HTTP, MCP (`/mcp`) or A2A (`/a2a`), n8n, scripts.

## Commands

`pnpm install` · `pnpm dev` (`wrangler dev --ip 0.0.0.0 --port 8787`, local D1 and Durable Objects; `/docs`,
`/llms.txt`, `/mcp`) · `pnpm test` (Node project + workerd project) · `pnpm typecheck` · `pnpm guide` (after editing
`guide/`) · `pnpm migrations` (after adding a migration step) · `pnpm run deploy` (never `pnpm deploy`: guide,
migrations, `wrangler d1 migrations apply --remote`, `wrangler deploy`).

Local secrets: copy `.dev.vars.example` to `.dev.vars`. A key for yourself:
`node -e "const c=require('node:crypto');const k='ntf_'+c.randomBytes(24).toString('base64url');console.log(k, c.createHash('sha256').update(k).digest('hex'))"`
→ the key goes to the client, `name:<hash>` into `API_KEYS`.

## Layout

| Path | What |
|---|---|
| `src/app.ts` | the wiring only: auth (open paths for the self-authenticated device and answer URLs), features, `GET /api`, guide, MCP (tools, prompts, skills), A2A over `create_ask` |
| `src/worker.ts`, `wrangler.jsonc` | Workers entry: D1 → `openDb(drizzle(env.DB))` → `createApp` with the DeviceHub channel; device upgrades go straight to `src/devices/connect.ts`; exports `DeviceHub` |
| `src/devices/session.ts` | runtime-neutral device conversation: frames owed on connect, what a device line means (acks, status), the next queued asks once a slot frees |
| `src/devices/cloudflare/` | the Workers transport (root `tsc` excludes it): `hub.ts` the `DeviceHub` Durable Object (hibernation API only, socket cap), `connect.ts` the upgrade route (token by hash → 401/426), `channel.ts` the lifecycle's `DeviceChannel` over DO stubs |
| `src/features/destinations/` | devices and webhooks: enroll (token or secret shown once), list (`tag`, `kind`, `online`), rename/retag, revoke (closes the socket with 4001) |
| `src/features/asks/` | asks + deliveries; `lifecycle.ts` is the one place that sends, takes acks, finishes (first final ack wins by a conditional update), retracts, expires and calls back, used by handlers and the DO alike |
| `src/features/index.ts` | `FEATURES` and the `Feature` shape; `register` gets `{ db, guards, outbound }` |
| `src/kit/` | the copied kit (`kit.json`); module READMEs say what each is for |
| `guide/` → `src/guide.gen.ts` | the agent guide (`llms.txt`, `agents/*.md`, `skills/notify/`); endpoint and tool lists are generated placeholders |
| `docs/device-protocol.md` | the device ↔ server contract (v1), shared with the buddy-kit firmware. Change it only by bumping `v`, in step with the firmware |
| `test/api.test.ts` | kit checks (`lintOpenApi`, `guideGaps`, `guideRoutes`, `toolRoutes`, `toolsRun`), guide module freshness, the `.accept(` guard |
| `test/workers/` | workerd: the whole device loop over a real WebSocket, reconnect, socket cap, revoke, 401/426 |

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
- `pnpm dev` hangs on `localhost:8787` if another `workerd` already holds that port (`lsof -iTCP:8787`).

## Seams (for the Node twin, the console, and cloners)

- **Device transport.** The lifecycle talks to devices only through `DeviceChannel` (`push(destinationId, frames)`
  for notify and retract frames, `close`, `online`), passed into `createApp({ outbound: { devices } })`. Inbound,
  a transport calls `deviceSession(db, outbound)`: `connected(id)` → frames to send, `received(id, line)` → acks
  applied, frames to send back. Routes and handlers never import `src/devices/cloudflare/`. A Node + SQLite build
  (Docker/Coolify) adds `src/server.ts` (`openDb('file:…')`, `createApp`, an HTTP server) and `src/devices/node/`: a
  `ws` hub holding sockets per destination in a Map, doing the upgrade check of `cloudflare/connect.ts`, answering
  `ping` with `pong`, the 2-socket cap, and implementing `DeviceChannel` in-process.
- **Console (notify-console, another repo).** `CONSOLE_ORIGINS` (comma-separated) feeds `createAgentApi`'s
  `corsOrigins`. It polls `GET /api/asks?updatedSince=<previous asOf>` (each list answers `asOf`) and reads
  destinations and asks with their delivery states; no SSE.
- **Cloning (public repo).** The owner's values live in `wrangler.jsonc` only: `account_id`, the D1 `database_id`,
  and the commented `routes` custom domain (`notify.aaho.cloud`). A cloner swaps those three (or drops `account_id`
  to use their wrangler login) and sets `PUBLIC_HOST`; nothing in `src/` names the owner's account or domain.

## Prod checklist (needs the owner's go-ahead; nothing below has run)

Escalay account `8767944cf017742f142dba58aea8858d` is pinned in `wrangler.jsonc`. Scripts are the aaho-infra KB's.

1. [ ] Infisical project: `scripts/infisical.sh project-create notify prod`.
2. [ ] Deploy token: `scripts/cf-token.sh mint "notify · Workers deploy notify.aaho.cloud" --perm "Workers Scripts Write" --perm "D1 Write" --account Escalay --with-zone aaho.cloud --zone-perm "Workers Routes Write" --zone-perm "Zone Read" --store notify prod /deploy CLOUDFLARE_API_TOKEN`, and `echo -n 8767944cf017742f142dba58aea8858d | scripts/infisical.sh set notify prod /deploy CLOUDFLARE_ACCOUNT_ID`. Record it in KB `aaho/cloudflare-tokens.md`.
3. [ ] D1: `scripts/infisical.sh run notify prod /deploy -- npx wrangler d1 create notify-db`; put its id in `wrangler.jsonc`.
4. [ ] Secrets: per-client keys `API_KEY_<CLIENT>` in Infisical `notify/prod`; `API_KEYS` (hashes) and `CALLBACK_SIGNING_KEY` via `wrangler secret put` (wrapped in `infisical.sh run notify prod /deploy --`). `PUBLIC_HOST=notify.aaho.cloud`.
5. [ ] Uncomment the `routes` custom domain in `wrangler.jsonc`.
6. [ ] Deploy: `scripts/infisical.sh run notify prod /deploy -- pnpm run deploy`.
7. [ ] Tag: `scripts/cf-assets.sh adopt ~/Developer/personal/notify --project notify --owner abdallah`, then `scripts/cf-assets.sh tag Escalay d1_database <notify-db uuid from wrangler.jsonc> data=irreplaceable` (by uuid: tagging D1 by name silently makes a second, orphan tag set).
8. [ ] Check: `scripts/cf-assets.sh check` is green; `curl https://notify.aaho.cloud/api/health`; a device connects to `wss://notify.aaho.cloud/api/devices/connect`.
