/** Asks: the feature as the app registers it (routes and tables), its MCP tools, and sample tool arguments. */
import type { MiddlewareHandler } from 'hono'
import { migrate, rateLimit } from '../../kit/index.js'
import { destinationsRepo } from '../destinations/repo.js'
import type { Feature } from '../index.js'
import { asksHandlers } from './handlers.js'
import { askLifecycle } from './lifecycle.js'
import { asksRepo } from './repo.js'
import { PATH, routes, TAG } from './routes.js'
import { ASKS_MIGRATIONS } from './schema.js'
import { asksTools } from './tools.js'

/** Asks a sender (API key) may send per hour. */
export const ASKS_PER_HOUR = 60

export const feature: Feature = {
  name: 'asks',
  tag: { name: TAG, description: 'Messages, notifications, approvals and questions sent to destinations, and their answers.' },
  migrations: ASKS_MIGRATIONS,
  register: async (app, { db, guards, outbound }) => {
    await migrate(db, 'asks', ASKS_MIGRATIONS)
    const limit = rateLimit({ policy: 'asks', limit: ASKS_PER_HOUR, windowSeconds: 3600, store: guards })
    app.use(PATH, ((c, next) => (c.req.method === 'POST' ? limit(c, next) : next())) as MiddlewareHandler)
    const handle = asksHandlers(asksRepo(db), destinationsRepo(db), askLifecycle(db, outbound))
    app.openapi(routes.create, handle.create)
    app.openapi(routes.list, handle.list)
    app.openapi(routes.get, handle.get)
    app.openapi(routes.cancel, handle.cancel)
    app.openapi(routes.answer, handle.answer)
  },
  tools: asksTools,
  samples: async (request) => {
    const { id: destination } = (await (await request('/api/destinations', { method: 'POST', body: JSON.stringify({ kind: 'device', name: 'Sample ask target', tags: ['sample-asks'] }) })).json()) as { id: string }
    const { id } = (await (await request(PATH, { method: 'POST', body: JSON.stringify({ to: [destination], kind: 'question', title: 'Sample?', actions: ['Yes', 'No'] }) })).json()) as { id: string }
    return {
      create_ask: { to: ['tag:sample-asks'], kind: 'approval', title: 'Ship it?' },
      get_ask: { id },
      list_asks: { status: 'open' },
      cancel_ask: { id },
    }
  },
}
