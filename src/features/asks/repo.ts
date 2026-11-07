/** Asks and their deliveries in the database: the only place they are queried, and nothing about HTTP. */
import { randomBytes } from 'node:crypto'
import { and, desc, eq, gt, inArray, lte, ne, or } from 'drizzle-orm'
import { hashApiKey, type Db } from '../../kit/index.js'
import { asks, deliveries, LIVE_STATES, type AskKind, type AskRow, type AskStatus, type DeliveryState } from './schema.js'

const random = (bytes: number) => randomBytes(bytes).toString('base64url')
export const askId = () => `ask_${random(9)}`
export const actionsOf = (row: Pick<AskRow, 'actions'>) => JSON.parse(row.actions) as string[]

export type NewAsk = { sender: string; kind: AskKind; title: string; body?: string; actions: string[]; ttl: number; callbackUrl?: string }

export const asksRepo = (db: Db) => {
  const now = () => new Date().toISOString()
  return {
    /** Writes the ask and one queued delivery per destination; answers each webhook delivery's answer token once. */
    create: async (input: NewAsk, targets: { destinationId: string; webhook: boolean }[]) => {
      const id = askId()
      const at = now()
      const expiresAt = new Date(Date.now() + input.ttl * 1000).toISOString()
      await db.insert(asks).values({ id, sender: input.sender, kind: input.kind, title: input.title, body: input.body ?? null, actions: JSON.stringify(input.actions), status: 'open', callbackUrl: input.callbackUrl ?? null, expiresAt, createdAt: at })
      const tokens = new Map<string, string>()
      for (const target of targets) {
        const token = target.webhook ? `dlt_${random(24)}` : undefined
        if (token) tokens.set(target.destinationId, token)
        await db.insert(deliveries).values({ id: `dlv_${random(9)}`, askId: id, destinationId: target.destinationId, state: 'queued', answerTokenHash: token ? hashApiKey(token) : null, createdAt: at, updatedAt: at })
      }
      return { id, tokens }
    },
    get: async (id: string) => (await db.select().from(asks).where(eq(asks.id, id)))[0],
    /** The newest first. */
    list: ({ limit, status, kind, sender, updatedSince }: { limit: number; status?: AskStatus; kind?: AskKind; sender?: string; updatedSince?: string }) =>
      db.select().from(asks).where(and(
        status ? eq(asks.status, status) : undefined, kind ? eq(asks.kind, kind) : undefined, sender ? eq(asks.sender, sender) : undefined,
        updatedSince ? or(gt(asks.createdAt, updatedSince), gt(asks.finishedAt, updatedSince), inArray(asks.id, db.select({ id: deliveries.askId }).from(deliveries).where(gt(deliveries.updatedAt, updatedSince)))) : undefined,
      )).orderBy(desc(asks.createdAt), desc(asks.id)).limit(limit),
    /** Open asks whose ttl has passed. */
    due: () => db.select().from(asks).where(and(eq(asks.status, 'open'), lte(asks.expiresAt, now()))),
    /**
     * Moves an open ask to its final status; true only for the one caller that did (the first final ack wins). An
     * `answered`/`dismissed` finish also needs the ask unexpired.
     */
    finish: async (id: string, change: { status: Exclude<AskStatus, 'open'>; answer?: string; answeredBy?: string }) => {
      const at = now()
      const stillLive = change.status === 'answered' || change.status === 'dismissed' ? gt(asks.expiresAt, at) : undefined
      const won = await db.update(asks).set({ status: change.status, answer: change.answer ?? null, answeredBy: change.answeredBy ?? null, finishedAt: at })
        .where(and(eq(asks.id, id), eq(asks.status, 'open'), stillLive)).returning({ id: asks.id })
      return won.length === 1
    },
    deliveriesOf: (askId: string) => db.select().from(deliveries).where(eq(deliveries.askId, askId)).orderBy(deliveries.createdAt, deliveries.id),
    delivery: async (askId: string, destinationId: string) => (await db.select().from(deliveries).where(and(eq(deliveries.askId, askId), eq(deliveries.destinationId, destinationId))))[0],
    deliveryByToken: async (token: string) => (await db.select().from(deliveries).where(eq(deliveries.answerTokenHash, hashApiKey(token))))[0],
    /** Moves a delivery to `state` if it is in one of `from`; true when it moved. */
    move: async (askId: string, destinationId: string, state: DeliveryState, from: readonly DeliveryState[]) =>
      (await db.update(deliveries).set({ state, updatedAt: now() }).where(and(eq(deliveries.askId, askId), eq(deliveries.destinationId, destinationId), inArray(deliveries.state, [...from]))).returning({ id: deliveries.id })).length === 1,
    /** Every still-live delivery of the ask except `except`'s moves to `state`; answers the destinations that moved. */
    closeOthers: async (askId: string, state: DeliveryState, except?: string) =>
      (await db.update(deliveries).set({ state, updatedAt: now() })
        .where(and(eq(deliveries.askId, askId), inArray(deliveries.state, [...LIVE_STATES]), except ? ne(deliveries.destinationId, except) : undefined))
        .returning({ destinationId: deliveries.destinationId })).map((row) => row.destinationId),
    /** A destination's deliveries in `states`, with their asks: what a reconnecting device is owed. */
    forDestination: (destinationId: string, states: readonly DeliveryState[]) =>
      db.select({ delivery: deliveries, ask: asks }).from(deliveries).innerJoin(asks, eq(asks.id, deliveries.askId))
        .where(and(eq(deliveries.destinationId, destinationId), inArray(deliveries.state, [...states]))).orderBy(asks.createdAt),
    /** A revoked destination's live deliveries stop. */
    stopFor: (destinationId: string) =>
      db.update(deliveries).set({ state: 'retracted', updatedAt: now() }).where(and(eq(deliveries.destinationId, destinationId), inArray(deliveries.state, [...LIVE_STATES]))),
  }
}

export type AsksRepo = ReturnType<typeof asksRepo>
