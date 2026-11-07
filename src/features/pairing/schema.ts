/** The pairings table (device code flow), and the SQL that makes it: one migration step per change, never edited once run. */
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** `pending` until the owner approves the code; `approved` until the device collects its token once (`claimed`). */
export const PAIRING_STATUSES = ['pending', 'approved', 'claimed'] as const
export type PairingStatus = (typeof PAIRING_STATUSES)[number]

export const pairings = sqliteTable('pairings', {
  id: text('id').primaryKey(),
  /** sha256 of the device's poll secret. */
  secretHash: text('secret_hash').notNull(),
  /** sha256 of the normalised code (6 characters, no dash). */
  codeHash: text('code_hash').notNull(),
  model: text('model'),
  fw: text('fw'),
  hw: text('hw'),
  status: text('status').$type<PairingStatus>().notNull(),
  destinationId: text('destination_id'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
  approvedAt: text('approved_at'),
  claimedAt: text('claimed_at'),
})

export const PAIRING_MIGRATIONS = [
  ['create table if not exists pairings (id text primary key, secret_hash text not null, code_hash text not null, model text, fw text, hw text, status text not null, destination_id text, expires_at text not null, created_at text not null, approved_at text, claimed_at text)', 'create index if not exists pairings_code on pairings (code_hash, status)'].join(';\n'),
] as const

export type PairingRow = typeof pairings.$inferSelect
