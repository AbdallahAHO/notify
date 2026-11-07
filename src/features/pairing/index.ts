/** Pairing: a device without a cable gets its token through a code the owner approves (device code flow, RFC 8628 style). */
import type { MiddlewareHandler } from 'hono'
import { migrate, rateLimit } from '../../kit/index.js'
import { destinationsRepo } from '../destinations/repo.js'
import type { Feature } from '../index.js'
import { pairingHandlers } from './handlers.js'
import { pairingRepo } from './repo.js'
import { APPROVALS_PER_HOUR, PATH, routes, STARTS_PER_HOUR, TAG } from './routes.js'
import { PAIRING_MIGRATIONS } from './schema.js'
import { pairingTools } from './tools.js'

/** Paths the device calls without an API key (the poll carries its own secret). */
export const PAIRING_OPEN = [PATH, `${PATH}/prq_*`]

export const feature: Feature = {
  name: 'pairing',
  tag: { name: TAG, description: 'Enroll a device over Wi-Fi: it shows a code, the owner approves it, the device collects its token.' },
  migrations: PAIRING_MIGRATIONS,
  register: async (app, { db, guards, outbound }) => {
    await migrate(db, 'pairing', PAIRING_MIGRATIONS)
    const starts = rateLimit({ policy: 'pair-start', limit: STARTS_PER_HOUR, windowSeconds: 3600, store: guards })
    const approvals = rateLimit({ policy: 'pair-approve', limit: APPROVALS_PER_HOUR, windowSeconds: 3600, store: guards })
    app.use(PATH, ((c, next) => (c.req.method === 'POST' ? starts(c, next) : next())) as MiddlewareHandler)
    app.use(`${PATH}/approve`, ((c, next) => (c.req.method === 'POST' ? approvals(c, next) : next())) as MiddlewareHandler)
    const handle = pairingHandlers(pairingRepo(db), destinationsRepo(db), outbound.devices)
    app.openapi(routes.start, handle.start)
    app.openapi(routes.approve, handle.approve)
    app.openapi(routes.poll, handle.poll)
  },
  tools: pairingTools,
  samples: async (request) => {
    const { code } = (await (await request(PATH, { method: 'POST', body: JSON.stringify({ model: 'Sample device' }) })).json()) as { code: string }
    return { approve_pairing: { code, name: 'Paired by a tool', tags: ['sample'] } }
  },
}
