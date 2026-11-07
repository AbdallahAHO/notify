/** The asks routes' handlers: request → repo → HAL answer, with sending and settling left to the lifecycle. No queries here. */
import type { RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { linksOf, originOf, ProblemError } from '../../kit/index.js'
import type { DestinationsRepo } from '../destinations/repo.js'
import type { AskLifecycle } from './lifecycle.js'
import { secondsLeft } from './lifecycle.js'
import { actionsOf, type AsksRepo } from './repo.js'
import { APPROVAL_ACTIONS, LIMITS, PATH, type routes } from './routes.js'
import type { AskKind, AskRow } from './schema.js'

type Routes = typeof routes

/** Work that may outlive the answer: `waitUntil` on Workers; awaited where there is none (Node, in-process MCP calls). */
const later = async (c: Context, work: Promise<unknown>) => {
  let ctx: { waitUntil: (promise: Promise<unknown>) => void } | undefined
  try {
    ctx = c.executionCtx
  } catch {}
  if (ctx) ctx.waitUntil(work.catch((error) => console.error('notify: sending failed', error)))
  else await work
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const actionsFor = (kind: AskKind, actions: string[] | undefined) => {
  const unprocessable = (detail: string) => new ProblemError('unprocessable', { detail, errors: [{ in: 'body', path: 'actions', message: detail }] })
  if (kind === 'message' || kind === 'notification') {
    if (actions?.length) throw unprocessable(`A ${kind} takes no actions (the device can only ${kind === 'message' ? 'dismiss' : 'acknowledge'} it). Send kind "question" to offer choices.`)
    return []
  }
  if (kind === 'approval') return actions?.length ? actions : APPROVAL_ACTIONS
  if (!actions?.length) throw unprocessable(`A question needs 1–${LIMITS.actions} actions, e.g. ["Yes","No"].`)
  if (new Set(actions).size !== actions.length) throw unprocessable('Actions must differ from each other: the answer is the label chosen.')
  return actions
}

export const asksHandlers = (repo: AsksRepo, destinations: DestinationsRepo, lifecycle: AskLifecycle) => {
  const cardOf = async (origin: string, ask: AskRow) => {
    const rows = await repo.deliveriesOf(ask.id)
    const named = new Map((await destinations.many(rows.map((row) => row.destinationId))).map((row) => [row.id, row]))
    return {
      id: ask.id, kind: ask.kind, title: ask.title, body: ask.body, actions: actionsOf(ask), status: ask.status, answer: ask.answer, answeredBy: ask.answeredBy,
      sender: ask.sender, secondsLeft: ask.status === 'open' ? secondsLeft(ask) : 0, createdAt: ask.createdAt, expiresAt: ask.expiresAt, finishedAt: ask.finishedAt, callbackUrl: ask.callbackUrl,
      deliveries: rows.map((row) => ({ destinationId: row.destinationId, name: named.get(row.destinationId)?.name ?? row.destinationId, kind: named.get(row.destinationId)?.kind ?? 'device', state: row.state, updatedAt: row.updatedAt })),
      _links: linksOf(origin, { self: `${PATH}/${ask.id}`, list: PATH, ...(ask.status === 'open' ? { cancel: `${PATH}/${ask.id}/cancel`, wait: `${PATH}/${ask.id}?wait=${LIMITS.maxWait}` } : {}) }),
    }
  }
  const rowOf = async (id: string) => {
    const ask = await repo.get(id)
    if (!ask) throw new ProblemError('not_found', { detail: `No ask ${id}. GET ${PATH} lists recent ones.` })
    return lifecycle.expireIfDue(ask)
  }
  /** Re-reads the ask about once a second until it is final or `seconds` pass. */
  const waitFor = async (id: string, seconds: number) => {
    const until = Date.now() + seconds * 1000
    let ask = await rowOf(id)
    while (ask.status === 'open' && Date.now() < until) {
      await sleep(Math.min(1000, until - Date.now()))
      ask = await rowOf(id)
    }
    return ask
  }

  const create: RouteHandler<Routes['create']> = async (c) => {
    const input = c.req.valid('json')
    const { wait } = c.req.valid('query')
    const actions = actionsFor(input.kind, input.actions)
    const ids = input.to.filter((to) => !to.startsWith('tag:'))
    const tags = input.to.filter((to) => to.startsWith('tag:')).map((to) => to.slice(4))
    const targets = await destinations.resolve(ids, tags)
    if (!targets.length)
      throw new ProblemError('unprocessable', { detail: `No active destination matches ${JSON.stringify(input.to)}. GET /api/destinations lists ids and tags (list_destinations over MCP); use an id (dst_…) or tag:<tag>.`, errors: [{ in: 'body', path: 'to', message: 'matches no active destination' }] })
    const caller = c.get('caller' as never) as { name?: string; email?: string } | undefined
    const { id, tokens } = await repo.create({ ...input, actions, sender: caller?.name ?? caller?.email ?? 'unknown' }, targets.map((row) => ({ destinationId: row.id, webhook: row.kind === 'webhook' })))
    await later(c, lifecycle.send(id, tokens, originOf(c)))
    const ask = wait ? await waitFor(id, wait) : await rowOf(id)
    return c.json(await cardOf(originOf(c), ask), 201, { location: `${PATH}/${id}` })
  }
  const list: RouteHandler<Routes['list']> = async (c) => {
    const { status, kind, sender, updatedSince, limit } = c.req.valid('query')
    await lifecycle.expireDue()
    const asOf = new Date().toISOString()
    const rows = await repo.list({ limit, status, kind, sender, ...(updatedSince ? { updatedSince: new Date(updatedSince).toISOString() } : {}) })
    const origin = originOf(c)
    return c.json({ count: rows.length, asOf, _links: linksOf(origin, { self: PATH }), _embedded: { asks: await Promise.all(rows.map((row) => cardOf(origin, row))) } }, 200)
  }
  const get: RouteHandler<Routes['get']> = async (c) => {
    const { id } = c.req.valid('param')
    const { wait } = c.req.valid('query')
    return c.json(await cardOf(originOf(c), wait ? await waitFor(id, wait) : await rowOf(id)), 200)
  }
  const cancel: RouteHandler<Routes['cancel']> = async (c) => {
    const ask = await rowOf(c.req.valid('param').id)
    if (ask.status !== 'open' || !(await lifecycle.cancel(ask))) {
      const now = (await repo.get(ask.id))!
      throw new ProblemError('conflict', { detail: `${ask.id} is already ${now.status}${now.answer ? ` (answer "${now.answer}")` : ''}; only an open ask can be cancelled.` })
    }
    return c.json(await cardOf(originOf(c), (await repo.get(ask.id))!), 200)
  }
  const answer: RouteHandler<Routes['answer']> = async (c) => {
    const delivery = await repo.deliveryByToken(c.req.valid('param').token)
    if (!delivery) throw new ProblemError('not_found', { detail: 'No delivery has this answer token. Use the answerUrl from the webhook payload exactly as sent.' })
    const { state, answer } = c.req.valid('json')
    const ask = (await repo.get(delivery.askId))!
    const actions = actionsOf(ask)
    if (state === 'answered' && !actions.length) throw new ProblemError('unprocessable', { detail: `This ${ask.kind} has no actions to choose from: send {"state":"dismissed"}.` })
    if (state === 'answered' && (answer === undefined || !actions.includes(answer)))
      throw new ProblemError('unprocessable', { detail: `answer must be one of ${JSON.stringify(actions)}, exactly.`, errors: [{ in: 'body', path: 'answer', message: 'not one of the ask’s actions' }] })
    const result = await lifecycle.ack({ askId: ask.id, destinationId: delivery.destinationId, state, ...(answer === undefined ? {} : { answer }) })
    const after = (await repo.get(ask.id))!
    return c.json({ result, ask: { id: after.id, status: after.status, answer: after.answer } }, 200)
  }
  return { create, list, get, cancel, answer }
}
