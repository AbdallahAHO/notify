# notify

Ask a human from any agent. notify sends an **ask** (a message, a notification, an approval or a question with up to
four buttons) to enrolled **destinations**: small ESP32 desk devices that hold a WebSocket, and webhooks. The first
answer from any of them wins, and the ask is withdrawn everywhere else. Agents get the answer back over HTTP, MCP or
A2A, in one call (`POST /api/asks?wait=30`) or by callback.

```bash
curl -X POST "$NOTIFY/api/asks?wait=30" -H "Authorization: Bearer $NOTIFY_API_KEY" -H 'content-type: application/json' \
  -d '{"to":["tag:desk"],"kind":"approval","title":"Deploy reelandsheet?","body":"3 commits behind main"}'
# → {"id":"ask_…","status":"answered","answer":"Approve","answeredBy":"dst_…", …}
```

It runs on Cloudflare Workers (D1 + a hibernating Durable Object per device) or self-hosted on Node + SQLite (Docker),
from the same code. Devices run the buddy-kit firmware; the wire format is
[docs/device-protocol.md](docs/device-protocol.md).

## Quickstart: Cloudflare

Needs a Cloudflare account (check Cloudflare's current plan limits for D1 and Durable Objects) and Node ≥ 22.16
with pnpm.

```bash
git clone https://github.com/AbdallahAHO/notify && cd notify && pnpm install
pnpm run setup -- --dry-run                                   # the plan; runs and changes nothing
CLOUDFLARE_ACCOUNT_ID=<your account id> pnpm run setup        # or add --domain notify.example.com
```

`pnpm run setup` (not `pnpm setup`, which is pnpm's own command) checks your wrangler login or
`CLOUDFLARE_API_TOKEN`, writes your `account_id` into `wrangler.jsonc`, creates the D1 database and writes its id,
serves on your workers.dev subdomain or `--domain`, applies migrations and deploys, then sets `API_KEYS` and
`CALLBACK_SIGNING_KEY`. It prints your API key once. Run it again any time: finished steps are skipped.

**Deploy button.** Cloudflare's [deploy button](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
provisions D1 and Durable Objects from `wrangler.jsonc` and runs `pnpm run deploy` (which applies the migrations), and
it prompts for the secrets in `.dev.vars.example`. It needs a public repo, and this one pins its owner's `account_id`:
fork it, delete the `account_id` line, and use the button with your fork's URL. Not tested end to end yet; `pnpm run
setup` is the supported path.

`[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/<you>/notify)`

## Quickstart: Docker (self-hosted, Coolify)

```bash
node -e "const c=require('node:crypto');const k='ntf_'+c.randomBytes(24).toString('base64url');console.log(k, c.createHash('sha256').update(k).digest('hex'))"
# keep the key; the hash goes into API_KEYS
API_KEYS=owner:<hash> CALLBACK_SIGNING_KEY=$(openssl rand -hex 32) docker compose up -d
curl localhost:8787/api/health
```

One container, one port (8787) for the API and the device sockets, state in the `notify-state` volume
(`/state/state.sqlite`). On Coolify, deploy the repo with the compose file and set the same variables; the container
passes only the variables it reads (`container/entrypoint.sh`). Put TLS in front (Coolify does) and give devices
`wss://<host>/api/devices/connect`.

## Use it

- **Agents:** read `<host>/llms.txt`. MCP: `<host>/mcp` with `Authorization: Bearer <key>` (tools `create_ask`,
  `get_ask`, `list_asks`, `cancel_ask`, `list_destinations`, `get_destination`, `approve_pairing`). A2A:
  `<host>/.well-known/agent-card.json`. Docs: `<host>/docs`.
- **Devices:** pair over Wi-Fi: the device shows a code, you approve it with `POST /api/devices/pair/approve`
  (`{"code":"K7M-4QX","name":"Desk","tags":["desk"]}`), and it fetches its token. Or enroll by hand with
  `POST /api/destinations {"kind":"device"}` and write the token to the device over USB.
- **Webhooks:** `POST /api/destinations {"kind":"webhook","url":…}`; each ask is POSTed there with an `answerUrl` to
  POST the answer back to.

## Architecture

```
agents ─HTTP/MCP/A2A─▶ app (Hono, agent-api-kit) ─▶ features: destinations · asks (+ deliveries) · pairing
                                         │                         │ repos: the only queries (Drizzle)
                                         │                         ▼
                                         │              D1 (Workers) │ SQLite file (Node)
                                         ▼
                        asks lifecycle: send · ack · first-final-wins · retract · expire · signed callback
                             │ DeviceChannel                          │ signed POSTs
                             ▼                                        ▼
         Workers: DeviceHub Durable Object per device       webhooks, callbackUrl
         Node:    in-process ws hub
                             ▲ docs/device-protocol.md (notify / retract frames, delivered/seen/answered acks)
                          ESP32 devices
```

- `src/features/<name>/` — one folder per feature (schema, repo, routes, handlers, MCP tools).
- `src/features/asks/lifecycle.ts` — everything after an ask is written; used by the HTTP handlers and the device
  transports alike.
- `src/devices/session.ts` — what device frames mean, runtime-neutral; `src/devices/cloudflare/` and
  `src/devices/node/` are the two transports. `src/worker.ts` and `src/server.ts` are the two entries.
- `guide/` — the agent guide; endpoint and tool lists in it are generated from the code.

## Security

- **Keys are hashed.** The service stores only SHA-256 hashes: API keys (`API_KEYS=name:sha256,…`), device tokens,
  pairing secrets and codes, and per-delivery answer tokens. A lost key is replaced, never recovered.
- **Credentials are shown once:** a device token (to the device, at enrollment or when it collects it after
  pairing), a webhook's signing secret (at enrollment), a new API key (by `pnpm run setup`).
- **Signatures:** every webhook POST (asks and retracts) carries `X-Notify-Signature: sha256=<hex HMAC-SHA256 of the
  raw body>` with that webhook's secret; callbacks are signed the same way with `CALLBACK_SIGNING_KEY`. Verify before
  trusting either.
- **Limits:** 60 asks an hour per key, 10 pairing starts an hour per IP, 30 pairing approvals an hour per key.
  Pairing codes are single-use and live 10 minutes. Revoking a device closes its socket (code 4001) and its token
  stops working.
- **No open browser access by default:** cross-origin calls are allowed only from `CONSOLE_ORIGINS`.
- **Client IPs can't be spoofed.** Unauthenticated limits (pairing starts) key on the client IP. On Workers it comes
  from Cloudflare's edge. Self-hosted, the server uses the socket's address and ignores client-sent
  `cf-connecting-ip` / `x-forwarded-for`, unless `TRUST_PROXY` says a proxy sets them: `cloudflare` (Cloudflare
  Tunnel) or `1` (Traefik/Coolify; the last `x-forwarded-for` hop). Set it only when a proxy really is in front.

Report security issues privately to the maintainer rather than in a public issue.

## Development

```bash
pnpm install
pnpm dev          # wrangler dev on 0.0.0.0:8787 (local D1 + Durable Objects); copy .dev.vars.example to .dev.vars
pnpm dev:node     # the Node build on :8787 with a SQLite file in .state/
pnpm test         # Node (incl. the Node device hub) and workerd (incl. the Durable Object) projects
pnpm typecheck
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the rules; [AGENTS.md](AGENTS.md) is the map for coding agents.

## License

MIT © Abdallah Othman
