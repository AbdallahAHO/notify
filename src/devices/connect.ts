/**
 * `GET /api/devices/connect`, the checks every transport makes before taking a device's WebSocket: an upgrade (else
 * 426) and a token of an active device destination, looked up by hash (else 401). Problems are problem+json.
 */
import { destinationsRepo } from '../features/destinations/repo.js'
import { PROBLEM_JSON, PROBLEMS, type Db } from '../kit/index.js'

export const CONNECT_PATH = '/api/devices/connect'

type Refusal = { status: 401 | 426; headers: Record<string, string>; body: string }

const refusal = (origin: string, status: 401 | 426, detail: string): Refusal => {
  const code = status === 401 ? 'unauthorized' : 'upgrade_required'
  const title = status === 401 ? PROBLEMS.unauthorized.title : 'Upgrade required'
  const headers: Record<string, string> = { 'content-type': PROBLEM_JSON, 'cache-control': 'no-store', ...(status === 401 ? { 'www-authenticate': 'Bearer realm="notify-devices"' } : { upgrade: 'websocket' }) }
  return { status, headers, body: JSON.stringify({ type: `${origin}/problems/${code}`, code, title, status, detail }) }
}

/** The destination a device upgrade may connect as, or why not. */
export const authorizeDevice = async (db: Db, { origin, upgrade, authorization }: { origin: string; upgrade?: string | null; authorization?: string | null }) => {
  if (upgrade?.toLowerCase() !== 'websocket') return { refusal: refusal(origin, 426, 'This is the device WebSocket: connect with Upgrade: websocket (docs/device-protocol.md).') }
  const token = (authorization ?? '').replace(/^bearer\s+/i, '').trim()
  const destination = token ? await destinationsRepo(db).byToken(token) : undefined
  if (!destination || destination.kind !== 'device') return { refusal: refusal(origin, 401, 'Unknown or revoked device token. Pair the device again (POST /api/devices/pair) or enroll it with POST /api/destinations {"kind":"device"}.') }
  return { destination }
}

export const refusalResponse = ({ status, headers, body }: Refusal) => new Response(body, { status, headers })
