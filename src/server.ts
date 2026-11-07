/**
 * Notify on Node (Docker, Coolify): a SQLite file, the same `createApp`, and the in-process device hub on the same
 * port. `startServer` is what the tests run; started directly (`tsx src/server.ts`), it reads the environment.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IncomingMessage } from 'node:http'
import { serve } from '@hono/node-server'
import { createApp, type Env } from './app.js'
import { authorizeDevice, CONNECT_PATH, refusalResponse } from './devices/connect.js'
import { nodeDeviceHub } from './devices/node/hub.js'
import { openDb, originOf, type Db } from './kit/index.js'

/**
 * The client's IP as the rate limiters should see it. Without a trusted proxy (`TRUST_PROXY` unset) only the socket
 * counts: client-sent `cf-connecting-ip` / `x-forwarded-for` are ignored. `cloudflare`: Cloudflare (or its tunnel)
 * sets `cf-connecting-ip`. Any other value (`1`, Traefik): the last `x-forwarded-for` hop, the one the proxy appended.
 */
export const clientIp = ({ trustProxy, remote, headers }: { trustProxy?: string; remote?: string; headers: Headers }) => {
  const trust = trustProxy && !['0', 'false', 'no'].includes(trustProxy.toLowerCase()) ? trustProxy.toLowerCase() : undefined
  if (trust === 'cloudflare') return headers.get('cf-connecting-ip') ?? remote ?? 'unknown'
  if (trust) return headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || remote || 'unknown'
  return remote ?? 'unknown'
}

/** Overwrites the forwarding headers with the IP worked out above, so the kit's guards key on the real client. */
const withClientIp = (request: Request, ip: string) => {
  const headers = new Headers(request.headers)
  headers.delete('x-forwarded-for')
  headers.set('cf-connecting-ip', ip)
  return new Request(request, { headers })
}

export const startServer = async ({ db, env, port, hostname = '0.0.0.0', fetcher = (input, init) => fetch(input, init) }: { db: Db; env: Env; port: number; hostname?: string; /** Outbound calls (webhooks, callbacks); tests pass a recorder. */ fetcher?: typeof fetch }) => {
  const hub = nodeDeviceHub(db, { fetch: fetcher, callbackKey: env.CALLBACK_SIGNING_KEY })
  const app = await createApp({ db, env, outbound: { fetch: fetcher, devices: hub.channel } })
  // A plain GET on the socket path gets the transport's 426, as on Workers
  app.get(CONNECT_PATH, async (c) => refusalResponse((await authorizeDevice(db, { origin: originOf(c), upgrade: c.req.header('upgrade') })).refusal!))
  let server!: ReturnType<typeof serve>
  const listening = await new Promise<number>((resolve) => {
    const fetchWithIp = (request: Request, bindings: { incoming: IncomingMessage }) =>
      app.fetch(withClientIp(request, clientIp({ trustProxy: env.TRUST_PROXY, remote: bindings.incoming.socket.remoteAddress, headers: request.headers })), bindings)
    server = serve({ fetch: fetchWithIp as never, hostname, port }, (info) => resolve(info.port))
  })
  server.on('upgrade', hub.upgrade)
  return {
    port: listening,
    close: () => new Promise<void>((done) => {
      hub.close()
      server.close(() => done())
    }),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stateDir = process.env.STATE_DIR ?? '.state'
  mkdirSync(stateDir, { recursive: true })
  const db = await openDb(process.env.DATABASE_FILE ?? `file:${join(stateDir, 'state.sqlite')}`)
  const { port } = await startServer({ db, env: process.env, port: Number(process.env.PORT ?? 8787) })
  console.log(`notify → http://localhost:${port} (/docs, /llms.txt, /mcp; devices on ws://…${CONNECT_PATH})`)
}
