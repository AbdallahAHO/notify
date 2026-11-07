/** The asks and deliveries tables, and the SQL that makes them: one migration step per change, never edited once run. */
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const ASK_KINDS = ['message', 'notification', 'approval', 'question'] as const
export type AskKind = (typeof ASK_KINDS)[number]

/** `open` until the first final ack (`answered` / `dismissed`), a cancel, or its ttl. */
export const ASK_STATUSES = ['open', 'answered', 'dismissed', 'cancelled', 'expired'] as const
export type AskStatus = (typeof ASK_STATUSES)[number]

/** The protocol's delivery states (docs/device-protocol.md). */
export const DELIVERY_STATES = ['queued', 'delivered', 'seen', 'answered', 'dismissed', 'retracted', 'expired', 'failed'] as const
export type DeliveryState = (typeof DELIVERY_STATES)[number]
export const LIVE_STATES = ['queued', 'delivered', 'seen'] as const satisfies DeliveryState[]

export const asks = sqliteTable('asks', {
  id: text('id').primaryKey(),
  /** The API key's client name that sent it. */
  sender: text('sender').notNull(),
  kind: text('kind').$type<AskKind>().notNull(),
  title: text('title').notNull(),
  body: text('body'),
  /** JSON array of action labels. */
  actions: text('actions').notNull(),
  status: text('status').$type<AskStatus>().notNull(),
  answer: text('answer'),
  answeredBy: text('answered_by'),
  callbackUrl: text('callback_url'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
  finishedAt: text('finished_at'),
})

export const deliveries = sqliteTable('deliveries', {
  id: text('id').primaryKey(),
  askId: text('ask_id').notNull(),
  destinationId: text('destination_id').notNull(),
  state: text('state').$type<DeliveryState>().notNull(),
  /** Webhook: sha256 of the token in its answerUrl. */
  answerTokenHash: text('answer_token_hash'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const ASKS_MIGRATIONS = [
  [
    'create table if not exists asks (id text primary key, sender text not null, kind text not null, title text not null, body text, actions text not null, status text not null, answer text, answered_by text, callback_url text, expires_at text not null, created_at text not null, finished_at text)',
    'create index if not exists asks_created on asks (created_at)',
    'create table if not exists deliveries (id text primary key, ask_id text not null, destination_id text not null, state text not null, answer_token_hash text unique, created_at text not null, updated_at text not null, unique (ask_id, destination_id))',
    'create index if not exists deliveries_destination on deliveries (destination_id, state)',
  ].join(';\n'),
] as const

export type AskRow = typeof asks.$inferSelect
export type DeliveryRow = typeof deliveries.$inferSelect
