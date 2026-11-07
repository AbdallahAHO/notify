/**
 * `GET /api/devices/connect`: a device's WebSocket upgrade. Checked here (its own bearer token, by hash) and handed to
 * the destination's DeviceHub; answers 426 without an upgrade, 401 for an unknown or revoked token.
 */
import { drizzle } from 'drizzle-orm/d1'
import { destinationsRepo } from '../../features/destinations/repo.js'
import { openDb, PROBLEM_JSON, PROBLEMS, type Db } from '../../kit/index.js'
import { DESTINATION_HEADER, type Bindings } from './hub.js'

export const CONNECT_PATH = '/api/devices/connect'

const problem = (request: Request, code: 'unauthorized' | 'upgrade_required', detail: string) => {
  const status = code === 'unauthorized' ? PROBLEMS.unauthorized.status : 426
  const title = code === 'unauthorized' ? PROBLEMS.unauthorized.title : 'Upgrade required'
  const headers: Record<string, string> = { 'content-type': PROBLEM_JSON, 'cache-control': 'no-store', ...(code === 'unauthorized' ? { 'www-authenticate': 'Bearer realm="notify-devices"' } : { upgrade: 'websocket' }) }
  return new Response(JSON.stringify({ type: `${new URL(request.url).origin}/problems/${code}`, code, title, status, detail }), { status, headers })
}

export const connectDevice = async (request: Request, env: Bindings) => {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return problem(request, 'upgrade_required', 'This is the device WebSocket: connect with Upgrade: websocket (docs/device-protocol.md).')
  const token = (request.headers.get('authorization') ?? '').replace(/^bearer\s+/i, '').trim()
  const destination = token ? await destinationsRepo(await openDb(drizzle(env.DB) as unknown as Db)).byToken(token) : undefined
  if (!destination || destination.kind !== 'device') return problem(request, 'unauthorized', 'Unknown or revoked device token. Enroll the device again with POST /api/destinations {"kind":"device"}.')
  const headers = new Headers(request.headers)
  headers.set(DESTINATION_HEADER, destination.id)
  return env.DEVICES.get(env.DEVICES.idFromName(destination.id)).fetch(new Request(request.url, { headers }))
}
