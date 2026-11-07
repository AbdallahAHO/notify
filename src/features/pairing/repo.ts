/** Pairings in the database: the only place they are queried, and nothing about HTTP. Secrets and codes are kept hashed. */
import { randomBytes, randomInt } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { hashApiKey, type Db } from '../../kit/index.js'
import { pairings } from './schema.js'

/** Crockford base32 without 0 O 1 I L U: nothing a person can misread. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
export const CODE_LENGTH = 6
export const PAIRING_TTL_SECONDS = 600

/** `k7m4qx`, `K7M-4QX`, ` k7m 4qx ` → `K7M4QX`; anything that can't be a code → undefined. */
export const normaliseCode = (input: string) => {
  const code = input.toUpperCase().replace(/[\s-]/g, '')
  return code.length === CODE_LENGTH && [...code].every((char) => CODE_ALPHABET.includes(char)) ? code : undefined
}
export const displayCode = (code: string) => `${code.slice(0, 3)}-${code.slice(3)}`
const newCode = () => Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

export const pairingRepo = (db: Db) => {
  const now = () => new Date().toISOString()
  const pendingByCodeHash = async (codeHash: string) =>
    (await db.select().from(pairings).where(and(eq(pairings.codeHash, codeHash), eq(pairings.status, 'pending'), gt(pairings.expiresAt, now()))))[0]
  return {
    /** A new pairing with a code no other live pairing holds; answers its secret and code once. */
    create: async (device: { model?: string; fw?: string; hw?: string }) => {
      let code = newCode()
      while (await pendingByCodeHash(hashApiKey(code))) code = newCode()
      const id = `prq_${randomBytes(9).toString('base64url')}`
      const secret = `prs_${randomBytes(24).toString('base64url')}`
      await db.insert(pairings).values({
        id, secretHash: hashApiKey(secret), codeHash: hashApiKey(code), model: device.model ?? null, fw: device.fw ?? null, hw: device.hw ?? null,
        status: 'pending', expiresAt: new Date(Date.now() + PAIRING_TTL_SECONDS * 1000).toISOString(), createdAt: now(),
      })
      return { id, secret, code }
    },
    get: async (id: string) => (await db.select().from(pairings).where(eq(pairings.id, id)))[0],
    /** The live pending pairing for a normalised code. */
    pendingByCode: (code: string) => pendingByCodeHash(hashApiKey(code)),
    /** Pending → approved for `destinationId`, if still live; true when this call did it. */
    approve: async (id: string, destinationId: string) =>
      (await db.update(pairings).set({ status: 'approved', destinationId, approvedAt: now() }).where(and(eq(pairings.id, id), eq(pairings.status, 'pending'), gt(pairings.expiresAt, now()))).returning({ id: pairings.id })).length === 1,
    /** Approved → claimed; true for the one poll that collects the token. */
    claim: async (id: string) =>
      (await db.update(pairings).set({ status: 'claimed', claimedAt: now() }).where(and(eq(pairings.id, id), eq(pairings.status, 'approved'))).returning({ id: pairings.id })).length === 1,
  }
}

export type PairingRepo = ReturnType<typeof pairingRepo>
