/** Destinations: the feature as the app registers it (routes and tables), its MCP tools, and sample tool arguments. */
import { migrate } from '../../kit/index.js'
import { asksRepo } from '../asks/repo.js'
import type { Feature } from '../index.js'
import { destinationsHandlers } from './handlers.js'
import { destinationsRepo } from './repo.js'
import { PATH, routes, TAG } from './routes.js'
import { DESTINATIONS_MIGRATIONS } from './schema.js'
import { destinationsTools } from './tools.js'

export const feature: Feature = {
  name: 'destinations',
  tag: { name: TAG, description: 'Where asks go: devices (ESP32s holding a WebSocket) and webhooks. Enroll, list, rename, revoke.' },
  migrations: DESTINATIONS_MIGRATIONS,
  register: async (app, { db, outbound }) => {
    await migrate(db, 'destinations', DESTINATIONS_MIGRATIONS)
    const handle = destinationsHandlers(destinationsRepo(db), asksRepo(db), outbound.devices)
    app.openapi(routes.list, handle.list)
    app.openapi(routes.get, handle.get)
    app.openapi(routes.create, handle.create)
    app.openapi(routes.update, handle.update)
    app.openapi(routes.remove, handle.remove)
  },
  tools: destinationsTools,
  samples: async (request) => {
    const { id } = (await (await request(PATH, { method: 'POST', body: JSON.stringify({ kind: 'device', name: 'Sample desk', tags: ['sample'] }) })).json()) as { id: string }
    return { list_destinations: {}, get_destination: { id } }
  },
}
