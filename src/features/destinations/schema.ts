/** The destinations table, and the SQL that makes it: one migration step per change, never edited once it has run. */
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const DESTINATION_KINDS = ['device', 'webhook'] as const
export type DestinationKind = (typeof DESTINATION_KINDS)[number]

export const destinations = sqliteTable('destinations', {
  id: text('id').primaryKey(),
  kind: text('kind').$type<DestinationKind>().notNull(),
  name: text('name').notNull(),
  /** JSON array of strings. */
  tags: text('tags').notNull(),
  /** Device: sha256 of its bearer token. */
  tokenHash: text('token_hash'),
  /** Webhook: where asks are POSTed. */
  url: text('url'),
  /** Webhook: the HMAC key its payloads are signed with (shown once at creation). */
  secret: text('secret'),
  lastSeenAt: text('last_seen_at'),
  /** JSON: the device's latest status ack. */
  lastStatus: text('last_status'),
  revokedAt: text('revoked_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const DESTINATIONS_MIGRATIONS = [
  'create table if not exists destinations (id text primary key, kind text not null, name text not null, tags text not null, token_hash text unique, url text, secret text, last_seen_at text, last_status text, revoked_at text, created_at text not null, updated_at text not null)',
] as const

export type DestinationRow = typeof destinations.$inferSelect
