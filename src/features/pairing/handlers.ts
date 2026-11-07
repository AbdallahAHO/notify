/** The pairing routes' handlers: request → repos → answer. The device token is minted when the device collects it, never stored in clear. */
import type { RouteHandler } from '@hono/zod-openapi'
import { hashApiKey, mintApiKey, originOf, ProblemError } from '../../kit/index.js'
import { destinationCard } from '../destinations/handlers.js'
import type { DestinationsRepo } from '../destinations/repo.js'
import type { DeviceChannel } from '../asks/lifecycle.js'
import { displayCode, normaliseCode, PAIRING_TTL_SECONDS, type PairingRepo } from './repo.js'
import { POLL_INTERVAL, type routes } from './routes.js'

type Routes = typeof routes

const connectUrl = (origin: string) => `${origin.replace(/^http/, 'ws')}/api/devices/connect`

export const pairingHandlers = (repo: PairingRepo, destinations: DestinationsRepo, devices: DeviceChannel | undefined) => {
  const start: RouteHandler<Routes['start']> = async (c) => {
    const device = (c.req.valid('json') as { model?: string; fw?: string; hw?: string } | undefined) ?? {}
    const { id, secret, code } = await repo.create(device)
    return c.json({ pairingId: id, deviceSecret: secret, code: displayCode(code), expiresIn: PAIRING_TTL_SECONDS, interval: POLL_INTERVAL }, 201)
  }

  const poll: RouteHandler<Routes['poll']> = async (c) => {
    const { pairingId } = c.req.valid('param')
    const secret = c.req.valid('header').authorization.replace(/^bearer\s+/i, '').trim()
    const pairing = await repo.get(pairingId)
    if (!pairing || pairing.secretHash !== hashApiKey(secret)) throw new ProblemError('not_found', { detail: 'No pairing with this id and secret. Start again with POST /api/devices/pair.' })
    const gone = () => new ProblemError('gone', { detail: 'The token for this pairing was already collected. To pair again, start a new pairing.' })
    if (pairing.status === 'claimed') throw gone()
    if (pairing.status === 'pending') return c.json({ status: Date.parse(pairing.expiresAt) <= Date.now() ? ('expired' as const) : ('pending' as const) }, 200)
    if (!(await repo.claim(pairing.id))) throw gone()
    const { key, hash } = mintApiKey('dtk')
    await destinations.setToken(pairing.destinationId!, hash)
    return c.json({ status: 'approved' as const, token: key, destinationId: pairing.destinationId!, connect: connectUrl(originOf(c)) }, 200)
  }

  const approve: RouteHandler<Routes['approve']> = async (c) => {
    const { code: entered, name, tags } = c.req.valid('json')
    const code = normaliseCode(entered)
    const pairing = code && (await repo.pendingByCode(code))
    if (!pairing) throw new ProblemError('not_found', { detail: `No pending pairing with code ${entered}. Codes last 10 minutes and work once: check the device's screen, or have it start pairing again.` })
    const id = await destinations.create({ kind: 'device', name, tags: [...new Set(tags ?? [])] })
    if (!(await repo.approve(pairing.id, id))) {
      await destinations.revoke(id)
      throw new ProblemError('not_found', { detail: `Code ${entered} expired or was just used. Have the device start pairing again.` })
    }
    const row = (await destinations.get(id))!
    return c.json(await destinationCard(devices)(originOf(c), row), 201, { location: `/api/destinations/${id}` })
  }

  return { start, poll, approve }
}
