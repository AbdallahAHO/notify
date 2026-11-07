# Contributing

Thanks for helping. Small, focused pull requests land fastest.

## Setup

```bash
pnpm install
cp .dev.vars.example .dev.vars   # API_KEYS needs a name:sha256 pair; README shows how to make one
pnpm test && pnpm typecheck      # both must pass before a PR
```

## How the code is laid out

[AGENTS.md](AGENTS.md) is the map: one folder per feature under `src/features/`, repos are the only place that
queries the database, handlers never touch runtime bindings, and the device transports (`src/devices/cloudflare/`,
`src/devices/node/`) share `src/devices/session.ts`. Read it before a structural change.

## Rules

- **Tests with the change.** A route or tool change keeps `test/api.test.ts` green (`lintOpenApi`, `toolsRun`, guide
  checks). Device behaviour is tested on both transports: `test/workers/devices.test.ts` and `test/node-devices.test.ts`.
- **Migrations are append-only.** Never edit a shipped step; add a new one to the feature's list and run
  `pnpm migrations`.
- **The guide is generated where it can be.** Edit `guide/`, run `pnpm guide`, commit both.
- **The device protocol is a contract** with the firmware. A change to `docs/device-protocol.md` bumps `v` and needs
  a matching firmware change.
- Conventional Commits (`feat:`, `fix:`, `docs:`, …), imperative and lowercase.

## Reporting

Bugs and features: open an issue with the call you made and the problem `code`/`detail` you got. Security issues:
contact the maintainer privately instead.
