/**
 * Notify: send asks (a message, notification, approval or question) to enrolled destinations (devices, webhooks) and
 * get the answer back. This file only wires: auth, every feature, the guide, MCP and A2A.
 *
 * The same on every runtime: `worker.ts` passes D1 and the DeviceHub channel; tests pass `testDb()` and fakes.
 *
 * @example
 * const app = await createApp({ db: await testDb(), env: { API_KEYS }, outbound: { fetch: fakeFetch } })
 */
import { createRoute, z } from '@hono/zod-openapi'
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { FEATURES } from './features/index.js'
import { PAIRING_OPEN } from './features/pairing/index.js'
import type { Outbound } from './features/asks/lifecycle.js'
import { GUIDE_FILES } from './guide.gen.js'
import { accessOwner, createAgentApi, createOAuth, dbGuardStore, dbOAuthStore, fillTemplate, HAL_JSON, linksOf, LinksSchema, originOf, parseApiKeys, problemResponses, serveGuide, type Db } from './kit/index.js'
import { mountA2A } from './kit/a2a/index.js'
import { inProcess, mcpServerFactory, mountMcp, type McpPrompt } from './kit/mcp/index.js'

export type Env = { /** Node only: `cloudflare` or `1` when a proxy in front sets the client IP headers (see src/server.ts). */ TRUST_PROXY?: string; API_KEYS?: string; CALLBACK_SIGNING_KEY?: string; /** Browser origins allowed to call cross-origin (the notify-console app), comma-separated. */ CONSOLE_ORIGINS?: string; OAUTH_SIGNING_KEY?: string; ACCESS_TEAM?: string; ACCESS_AUD?: string; PUBLIC_HOST?: string }

export const VERSION = '0.1.0'
export const TOOLS = FEATURES.flatMap((feature) => feature.tools)

/** Paths that bring their own credential: the device socket (its token) and a webhook's answer URL (its delivery token). */
export const SELF_AUTHENTICATED = ['/api/devices/connect', '/api/deliveries/*', ...PAIRING_OPEN]

const INSTRUCTIONS = [
  'Notify reaches the owner on their devices and webhooks and brings the answer back.',
  'Order: list_destinations (pick `to`: an id or tag:<tag>) → create_ask with wait 30 → if still open, get_ask with wait 30 until answered or expired.',
  'Keep title ≤ 40 and actions ≤ 12 characters. The guide: /llms.txt.',
].join(' ')

/** The skill folder for MCP: the Skills extension, and each playbook as a prompt. */
const mcpSkills = async (origin: string) => {
  const files = Object.fromEntries(Object.entries(GUIDE_FILES).filter(([path]) => path.startsWith('skills/')).map(([path, text]) => [path.slice('skills/'.length), fillTemplate(text, { origin }).text]))
  const prompts: McpPrompt[] = Object.entries(files).flatMap(([path, text]) => {
    const name = path.match(/^notify\/references\/([\w-]+)\.md$/)?.[1]
    return name ? [{ name, title: text.match(/^# (.+)$/m)?.[1] ?? name, description: text.split('\n').find((line) => line && !line.startsWith('#')) ?? name, text: () => text }] : []
  })
  return { prompts, skills: await SkillsExtension.load(memorySkillFiles(files), { cacheHint: { ttlMs: 3_600_000, cacheScope: 'private' } }) }
}

export const createApp = async ({ db, env, outbound = { fetch: (input, init) => fetch(input, init) } }: { db: Db; env: Env; outbound?: Partial<Outbound> }) => {
  const access = env.ACCESS_TEAM && env.ACCESS_AUD ? { team: env.ACCESS_TEAM, audience: env.ACCESS_AUD } : undefined
  const oauthStore = await dbOAuthStore(db)
  const oauth = env.OAUTH_SIGNING_KEY ? createOAuth({ name: 'Notify', signingKey: env.OAUTH_SIGNING_KEY, store: oauthStore, owner: access ? accessOwner(access) : async () => null }) : undefined
  const guards = await dbGuardStore(db)
  const app = createAgentApi({
    title: 'Notify',
    version: VERSION,
    description: [
      'Send an **ask** (a message, notification, approval or yes/no question) to enrolled **destinations** (ESP32 devices, webhooks) and get the answer back. The first answer from any destination wins.',
      '',
      '- **Start:** `GET /api/destinations` for ids and tags, then `POST /api/asks?wait=30`.',
      '- **Auth:** `Authorization: Bearer <key>`, or an OAuth token the owner approves.',
      '- **Agent guide:** [/llms.txt](/llms.txt). **MCP:** `/mcp`. **A2A:** `/.well-known/agent-card.json`.',
    ].join('\n'),
    tags: FEATURES.map((feature) => feature.tag),
    auth: { realm: 'notify', keys: parseApiKeys(env.API_KEYS), access, open: SELF_AUTHENTICATED },
    oauth,
    corsOrigins: (env.CONSOLE_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
    // In the database, so every Worker isolate shares Idempotency-Key answers and rate windows
    guards: { store: guards },
  })
  const context = { db, guards, outbound: { fetch: outbound.fetch ?? ((input, init) => fetch(input, init)), devices: outbound.devices, callbackKey: env.CALLBACK_SIGNING_KEY ?? outbound.callbackKey } satisfies Outbound }
  for (const feature of FEATURES) await feature.register(app, context)

  app.openapi(
    createRoute({
      method: 'get', path: '/api', operationId: 'getRoot', tags: ['Meta'], summary: 'Where to start',
      description: 'The collections of this API with their links: start here and follow `_links`.',
      responses: { 200: { description: 'The collections.', content: { [HAL_JSON]: { schema: z.object({ name: z.string(), version: z.string(), _links: LinksSchema }).openapi('Root', { description: 'The API’s collections and guide.' }) } } }, ...problemResponses(401) },
    }),
    (c) => c.json({ name: 'Notify', version: VERSION, _links: linksOf(originOf(c), { self: '/api', destinations: '/api/destinations', asks: '/api/asks', guide: '/llms.txt', openapi: '/openapi.json' }) }, 200),
  )

  // guide/ as a module (`pnpm guide` writes it), so it serves the same on Workers, which can't read a folder
  serveGuide(app, { files: GUIDE_FILES, vars: () => ({}), full: ['llms.txt', 'agents/*', 'skills/*'] })
  const callApi = inProcess(app)
  const { prompts, skills } = await mcpSkills(env.PUBLIC_HOST && env.PUBLIC_HOST !== 'localhost' ? `https://${env.PUBLIC_HOST}` : 'http://localhost:8787')
  const factory = mcpServerFactory({ info: { name: 'notify', title: 'Notify', version: VERSION }, instructions: INSTRUCTIONS, tools: TOOLS, prompts, skills, callApi, waitMs: 35_000 })
  mountMcp(app, { factory, allowedHostnames: [env.PUBLIC_HOST ?? 'localhost', 'localhost', '127.0.0.1'] })
  mountA2A(app, {
    info: { name: 'Notify', description: 'Asks the owner a question, approval or notification on their devices and returns the answer.', version: VERSION },
    skills: [{ tool: TOOLS.find((tool) => tool.name === 'create_ask')!, text: 'title', tags: ['notify', 'approval', 'human-in-the-loop'], examples: ['{"to":["tag:desk"],"kind":"approval","title":"Deploy reelandsheet?","wait":30}'] }],
    callApi,
    store: oauthStore,
    oauth: Boolean(oauth),
    waitMs: 35_000,
  })
  return app
}
