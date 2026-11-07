/**
 * What happens to an ask after it is written: sending it (device frames, signed webhook POSTs), acks moving its
 * deliveries, the first final ack finishing it (every other delivery retracted), cancel and expiry, and the signed
 * callback on its final state. One module, used by the HTTP handlers and by the DeviceHub Durable Object alike.
 */
import { createHmac } from 'node:crypto'
import type { Db } from '../../kit/index.js'
import { destinationsRepo } from '../destinations/repo.js'
import type { DestinationRow } from '../destinations/schema.js'
import { actionsOf, asksRepo } from './repo.js'
import { LIVE_STATES, type AskRow, type AskStatus } from './schema.js'

/** The device side, as the DeviceHub Durable Objects provide it (absent on Node: device deliveries stay queued). */
export type DeviceChannel = {
  /** Sends frames to the destination's open sockets; answers how many sockets there were. */
  push: (destinationId: string, frames: object[]) => Promise<number>
  /** Closes every socket of the destination with `code`. */
  close: (destinationId: string, code: number, reason: string) => Promise<void>
  /** How many sockets the destination holds open now. */
  online: (destinationId: string) => Promise<number>
}

export type Outbound = { devices?: DeviceChannel; fetch: typeof fetch; callbackKey?: string }

export type RetractReason = 'answered' | 'cancelled' | 'expired'
export type AckState = 'delivered' | 'seen' | 'answered' | 'dismissed'

export const PROTOCOL_VERSION = 1
/** Asks a device holds at once; past that it doesn't ack `delivered`, so the delivery stays queued and is sent again. */
export const DEVICE_INBOX = 4

export const secondsLeft = (ask: Pick<AskRow, 'expiresAt'>) => Math.max(0, Math.floor((Date.parse(ask.expiresAt) - Date.now()) / 1000))
export const isDue = (ask: Pick<AskRow, 'status' | 'expiresAt'>) => ask.status === 'open' && Date.parse(ask.expiresAt) <= Date.now()

export const notifyFrame = (ask: AskRow) => ({
  cmd: 'notify', v: PROTOCOL_VERSION, id: ask.id, kind: ask.kind, title: ask.title, ...(ask.body ? { body: ask.body } : {}),
  ...(actionsOf(ask).length ? { actions: actionsOf(ask) } : {}), ttl: secondsLeft(ask),
})
export const retractFrame = (id: string, reason: RetractReason) => ({ cmd: 'notify', v: PROTOCOL_VERSION, id, retract: true, reason })

export const signatureOf = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

/** POSTs JSON, signed when a secret is given, retrying once; true on a 2xx. */
export const signedPost = async (fetcher: typeof fetch, url: string, payload: object, secret?: string) => {
  const body = JSON.stringify(payload)
  const headers = { 'content-type': 'application/json', 'user-agent': 'notify/1', ...(secret ? { 'x-notify-signature': signatureOf(secret, body) } : {}) }
  for (let attempt = 0; attempt < 2; attempt++) {
    const ok = await fetcher(url, { method: 'POST', headers, body }).then((response) => response.ok, () => false)
    if (ok) return true
  }
  return false
}

const RETRACT_REASON: Partial<Record<AskStatus, RetractReason>> = { answered: 'answered', dismissed: 'answered', cancelled: 'cancelled', expired: 'expired' }

export const askLifecycle = (db: Db, outbound: Outbound) => {
  const asks = asksRepo(db)
  const destinations = destinationsRepo(db)

  /**
   * A device's queued deliveries of open asks as `notify` frames, oldest first, at most an inbox's worth. Sent again
   * whenever a slot may have freed (a new ask, a final ack, a retract, a reconnect): the device acks what fits and
   * re-acks ids it already holds.
   */
  const queuedFrames = async (destinationId: string) =>
    (await asks.forDestination(destinationId, ['queued'])).filter(({ ask }) => ask.status === 'open' && !isDue(ask)).slice(0, DEVICE_INBOX).map(({ ask }) => notifyFrame(ask))

  const retract = async (destination: DestinationRow, id: string, reason: RetractReason) => {
    if (destination.kind === 'device') await outbound.devices?.push(destination.id, [retractFrame(id, reason), ...(await queuedFrames(destination.id))])
    else if (destination.url) await signedPost(outbound.fetch, destination.url, { event: 'retract', id, reason }, destination.secret ?? undefined)
  }

  const callback = async (id: string) => {
    const ask = await asks.get(id)
    if (!ask?.callbackUrl) return
    await signedPost(outbound.fetch, ask.callbackUrl, { id: ask.id, status: ask.status, answer: ask.answer, answeredBy: ask.answeredBy }, outbound.callbackKey)
  }

  /**
   * Moves an open ask to its final status. Only the caller that wins the conditional update goes on: the winner's
   * delivery takes its final state, every other live delivery is retracted (and told so), the callback is POSTed.
   */
  const finish = async (ask: AskRow, change: { status: Exclude<AskStatus, 'open'>; answer?: string; answeredBy?: string }) => {
    if (!(await asks.finish(ask.id, change))) return false
    if (change.answeredBy) await asks.move(ask.id, change.answeredBy, change.status === 'answered' ? 'answered' : 'dismissed', LIVE_STATES)
    const closed = await asks.closeOthers(ask.id, change.status === 'expired' ? 'expired' : 'retracted', change.answeredBy)
    const reason = RETRACT_REASON[change.status]!
    await Promise.all((await destinations.many(closed)).map((destination) => retract(destination, ask.id, reason)))
    await callback(ask.id)
    return true
  }

  /** Expires the ask if its ttl has passed (expiry is lazy: on read, on a device reconnecting, on an ack). */
  const expireIfDue = async (ask: AskRow) => {
    if (!isDue(ask)) return ask
    await finish(ask, { status: 'expired' })
    return (await asks.get(ask.id))!
  }

  return {
    /** Sends a new ask to its destinations: device frames through their hubs, webhooks as signed POSTs with an answer URL. */
    send: async (id: string, tokens: Map<string, string>, origin: string) => {
      const ask = (await asks.get(id))!
      const rows = await asks.deliveriesOf(id)
      const targets = await destinations.many(rows.map((row) => row.destinationId))
      await Promise.all(targets.map(async (destination) => {
        if (destination.kind === 'device') return void (await outbound.devices?.push(destination.id, await queuedFrames(destination.id)))
        const token = tokens.get(destination.id)
        if (!destination.url || !token) return
        const payload = { event: 'notify', ...notifyFrame(ask), expiresAt: ask.expiresAt, answerUrl: `${origin}/api/deliveries/${token}/answer` }
        const ok = await signedPost(outbound.fetch, destination.url, payload, destination.secret ?? undefined)
        await asks.move(id, destination.id, ok ? 'delivered' : 'failed', ['queued'])
      }))
    },

    /**
     * An ack from a destination. `delivered`/`seen` move the delivery forward; `answered`/`dismissed` finish the ask
     * if it is still open (the first wins). Acks on finished asks, retracted or final deliveries are ignored.
     */
    ack: async ({ askId, destinationId, state, answer }: { askId: string; destinationId: string; state: AckState; answer?: string }) => {
      const found = await asks.get(askId)
      const delivery = found && (await asks.delivery(askId, destinationId))
      if (!found || !delivery || !(LIVE_STATES as readonly string[]).includes(delivery.state)) return 'ignored' as const
      const ask = await expireIfDue(found)
      if (ask.status !== 'open') return 'ignored' as const
      if (state === 'delivered') return (await asks.move(askId, destinationId, 'delivered', ['queued'])) ? ('applied' as const) : ('ignored' as const)
      if (state === 'seen') return (await asks.move(askId, destinationId, 'seen', ['queued', 'delivered'])) ? ('applied' as const) : ('ignored' as const)
      const won = await finish(ask, { status: state, ...(state === 'answered' && answer !== undefined ? { answer } : {}), answeredBy: destinationId })
      return won ? ('applied' as const) : ('ignored' as const)
    },

    cancel: async (ask: AskRow) => finish(ask, { status: 'cancelled' }),
    expireIfDue,
    /** Expires every open ask past its ttl. */
    expireDue: async () => {
      for (const ask of await asks.due()) await finish(ask, { status: 'expired' })
    },

    /**
     * What a device is owed when it connects: `notify` for its queued deliveries of open asks (oldest first), and
     * `retract` for what it may still show: asks that expired, or that finished while it was away.
     */
    owed: async (destinationId: string) => {
      // Expiring one retracts it on this device too (reason `expired`), through the channel
      for (const { ask } of await asks.forDestination(destinationId, LIVE_STATES)) await expireIfDue(ask)
      // A retract sent while it was offline never arrived: repeat it while the device might still show the ask
      const retracts = (await asks.forDestination(destinationId, ['retracted'])).filter(({ ask }) => Date.parse(ask.expiresAt) > Date.now()).map(({ ask }) => retractFrame(ask.id, RETRACT_REASON[ask.status] ?? 'cancelled'))
      return [...retracts, ...(await queuedFrames(destinationId))]
    },
    queuedFrames,
  }
}

export type AskLifecycle = ReturnType<typeof askLifecycle>
