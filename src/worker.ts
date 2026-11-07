/**
 * Notify on Cloudflare Workers: the D1 binding through Drizzle and the DeviceHub channel, then `createApp`. The app is
 * built on the first request of each isolate (Workers allow no I/O or random values at global scope) and kept. Device
 * upgrades go straight to their DeviceHub, outside the app: a 101 can't pass through its header middleware.
 */
import { drizzle } from 'drizzle-orm/d1'
import { createApp } from './app.js'
import { deviceChannel } from './devices/cloudflare/channel.js'
import { CONNECT_PATH, connectDevice } from './devices/cloudflare/connect.js'
import type { Bindings } from './devices/cloudflare/hub.js'
import { openDb, type Db } from './kit/index.js'

export { DeviceHub } from './devices/cloudflare/hub.js'

let ready: ReturnType<typeof createApp> | undefined

const appFor = (env: Bindings) =>
  (ready ??= openDb(drizzle(env.DB) as unknown as Db)
    .then((db) => createApp({ db, env, outbound: { devices: deviceChannel(env.DEVICES) } }))
    .catch((error) => {
      ready = undefined
      throw error
    }))

export default {
  fetch: async (request, env, ctx) => {
    if (new URL(request.url).pathname === CONNECT_PATH) return connectDevice(request, env)
    return (await appFor(env)).fetch(request, env, ctx)
  },
} satisfies ExportedHandler<Bindings>
