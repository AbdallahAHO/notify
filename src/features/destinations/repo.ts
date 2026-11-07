/** Destinations in the database: the only place they are queried, and nothing about HTTP. */
import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { hashApiKey, type Db } from '../../kit/index.js'
import { destinations, type DestinationKind, type DestinationRow } from './schema.js'

export const destinationId = () => `dst_${randomBytes(9).toString('base64url')}`
export const tagsOf = (row: Pick<DestinationRow, 'tags'>) => JSON.parse(row.tags) as string[]

export const destinationsRepo = (db: Db) => {
  const now = () => new Date().toISOString()
  return {
    /** Active ones (or all), the newest first. */
    list: ({ limit, kind, tag, includeRevoked }: { limit: number; kind?: DestinationKind; tag?: string; includeRevoked?: boolean }) =>
      db.select().from(destinations)
        .where(and(kind ? eq(destinations.kind, kind) : undefined, includeRevoked ? undefined : isNull(destinations.revokedAt)))
        .orderBy(desc(destinations.createdAt))
        .then((rows) => rows.filter((row) => !tag || tagsOf(row).includes(tag)).slice(0, limit)),
    get: async (id: string) => (await db.select().from(destinations).where(eq(destinations.id, id)))[0],
    /** The active ones among `ids`, plus every active one carrying one of `tags`. */
    resolve: async (ids: string[], tags: string[]) => {
      const active = await db.select().from(destinations).where(isNull(destinations.revokedAt))
      return active.filter((row) => ids.includes(row.id) || tagsOf(row).some((tag) => tags.includes(tag)))
    },
    many: (ids: string[]) => (ids.length ? db.select().from(destinations).where(inArray(destinations.id, ids)) : Promise.resolve([] as DestinationRow[])),
    /** The active device this bearer token belongs to. */
    byToken: async (token: string) => (await db.select().from(destinations).where(and(eq(destinations.tokenHash, hashApiKey(token)), isNull(destinations.revokedAt))))[0],
    create: async (input: { kind: DestinationKind; name: string; tags: string[]; tokenHash?: string; url?: string; secret?: string }) => {
      const id = destinationId()
      const at = now()
      await db.insert(destinations).values({ id, kind: input.kind, name: input.name, tags: JSON.stringify(input.tags), tokenHash: input.tokenHash ?? null, url: input.url ?? null, secret: input.secret ?? null, createdAt: at, updatedAt: at })
      return id
    },
    update: (id: string, change: { name?: string; tags?: string[] }) =>
      db.update(destinations).set({ ...(change.name === undefined ? {} : { name: change.name }), ...(change.tags === undefined ? {} : { tags: JSON.stringify(change.tags) }), updatedAt: now() }).where(eq(destinations.id, id)),
    /** Gives a device its token (pairing mints it when the device first collects it). */
    setToken: (id: string, tokenHash: string) => db.update(destinations).set({ tokenHash, updatedAt: now() }).where(and(eq(destinations.id, id), isNull(destinations.tokenHash))),
    revoke: (id: string) => db.update(destinations).set({ revokedAt: now(), updatedAt: now() }).where(and(eq(destinations.id, id), isNull(destinations.revokedAt))),
    seen: (id: string, status?: unknown) =>
      db.update(destinations).set({ lastSeenAt: now(), ...(status === undefined ? {} : { lastStatus: JSON.stringify(status) }) }).where(eq(destinations.id, id)),
  }
}

export type DestinationsRepo = ReturnType<typeof destinationsRepo>
