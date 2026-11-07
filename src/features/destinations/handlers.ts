/** The destinations routes' handlers: request → repo → HAL answer; a missing destination is a problem. No queries here. */
import { randomBytes } from 'node:crypto'
import type { RouteHandler } from '@hono/zod-openapi'
import { linksOf, mintApiKey, originOf, ProblemError } from '../../kit/index.js'
import { REVOKED_CLOSE } from '../../devices/session.js'
import type { AsksRepo } from '../asks/repo.js'
import type { DeviceChannel } from '../asks/lifecycle.js'
import { tagsOf, type DestinationsRepo } from './repo.js'
import { PATH, type routes } from './routes.js'
import type { DestinationRow } from './schema.js'

type Routes = typeof routes

/** A destination as the API shows it (never its token or secret); `online` asks the device transport. */
export const destinationCard = (devices: DeviceChannel | undefined) => async (origin: string, row: DestinationRow) => ({
  id: row.id, kind: row.kind, name: row.name, tags: tagsOf(row), url: row.url,
  online: row.kind === 'device' ? !row.revokedAt && (await devices?.online(row.id).catch(() => 0) ?? 0) > 0 : null,
  lastSeenAt: row.lastSeenAt, lastStatus: row.lastStatus ? JSON.parse(row.lastStatus) : null, revokedAt: row.revokedAt, createdAt: row.createdAt,
  _links: linksOf(origin, { self: `${PATH}/${row.id}`, list: PATH, asks: '/api/asks' }),
})

export const destinationsHandlers = (repo: DestinationsRepo, asks: AsksRepo, devices: DeviceChannel | undefined) => {
  const rowOf = async (id: string) => {
    const row = await repo.get(id)
    if (!row) throw new ProblemError('not_found', { detail: `No destination ${id}. GET ${PATH} lists them.` })
    return row
  }
  const cardOf = destinationCard(devices)

  const list: RouteHandler<Routes['list']> = async (c) => {
    const { limit, kind, tag, online, includeRevoked } = c.req.valid('query')
    const rows = await repo.list({ limit, kind, tag, includeRevoked: includeRevoked === 'true' })
    const origin = originOf(c)
    const cards = (await Promise.all(rows.map((row) => cardOf(origin, row)))).filter((card) => online === undefined || card.online === (online === 'true'))
    return c.json({ count: cards.length, _links: linksOf(origin, { self: PATH }), _embedded: { destinations: cards } }, 200)
  }
  const get: RouteHandler<Routes['get']> = async (c) => c.json(await cardOf(originOf(c), await rowOf(c.req.valid('param').id)), 200)
  const create: RouteHandler<Routes['create']> = async (c) => {
    const input = c.req.valid('json')
    const tags = [...new Set(input.tags ?? [])]
    if (input.kind === 'device') {
      const { key, hash } = mintApiKey('dtk')
      const id = await repo.create({ kind: 'device', name: input.name, tags, tokenHash: hash })
      return c.json({ ...(await cardOf(originOf(c), await rowOf(id))), token: key }, 201, { location: `${PATH}/${id}` })
    }
    const secret = `whsec_${randomBytes(24).toString('base64url')}`
    const id = await repo.create({ kind: 'webhook', name: input.name, tags, url: input.url, secret })
    return c.json({ ...(await cardOf(originOf(c), await rowOf(id))), secret }, 201, { location: `${PATH}/${id}` })
  }
  const update: RouteHandler<Routes['update']> = async (c) => {
    const { id } = c.req.valid('param')
    const row = await rowOf(id)
    if (row.revokedAt) throw new ProblemError('conflict', { detail: `${id} was revoked at ${row.revokedAt}; enroll a new destination with POST ${PATH}.` })
    const { name, tags } = c.req.valid('json')
    await repo.update(id, { ...(name === undefined ? {} : { name }), ...(tags === undefined ? {} : { tags: [...new Set(tags)] }) })
    return c.json(await cardOf(originOf(c), await rowOf(id)), 200)
  }
  const remove: RouteHandler<Routes['remove']> = async (c) => {
    const { id } = c.req.valid('param')
    const row = await rowOf(id)
    await repo.revoke(id)
    await asks.stopFor(id)
    if (row.kind === 'device') await devices?.close(id, REVOKED_CLOSE, 'revoked')
    return c.body(null, 204)
  }
  return { list, get, create, update, remove }
}
