/**
 * Every feature of the app, one folder each (`agent-api-kit feature <name>` makes one and lists it here):
 *   schema.ts    Drizzle tables + the SQL migration steps
 *   repo.ts      the only file with queries
 *   routes.ts    OpenAPI contracts (createRoute)
 *   handlers.ts  request → repo → HAL answer, errors as problems
 *   tools.ts     MCP tools over the routes
 *   index.ts     the feature: register, tools, sample tool arguments for the tests
 */
import type { OpenAPIHono } from '@hono/zod-openapi'
import type { Db, GuardStore } from '../kit/index.js'
import type { McpTool } from '../kit/mcp/index.js'
import type { Outbound } from './asks/lifecycle.js'
import { feature as destinations } from './destinations/index.js'
import { feature as asks } from './asks/index.js'
import { feature as pairing } from './pairing/index.js'
// kit:imports

/** What every feature is registered with: the database, the shared guard state, and the way out (devices, fetch). */
export type FeatureContext = { db: Db; guards: GuardStore; outbound: Outbound }

export type Feature = {
  name: string
  /** The OpenAPI tag its routes carry. */
  tag: { name: string; description: string }
  /** Its tables as SQL steps, in order (also written to `migrations/` for D1 by `pnpm migrations`). */
  migrations: readonly string[]
  /** Migrates its tables, then registers its routes. */
  register: (app: OpenAPIHono, context: FeatureContext) => Promise<void>
  tools: McpTool[]
  /** Sample arguments for each of its tools (making what they need through the API), for `toolsRun`. */
  samples: (request: (path: string, init?: RequestInit) => Promise<Response>) => Promise<Record<string, Record<string, unknown>>>
}

export const FEATURES: Feature[] = [
  destinations,
  asks,
  pairing,
  // kit:features
]
