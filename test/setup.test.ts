import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { databaseIdFrom, findDatabase, mintKey, patchConfig, PLACEHOLDER_DATABASE_ID, planSetup, readConfig } from '../scripts/setup.js'

const CONFIG = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
const CLONER = '0123456789abcdef0123456789abcdef'
const OWNER = '8767944cf017742f142dba58aea8858d'

describe('pnpm run setup (pure parts)', () => {
  it('reads the owner config, and ignores a commented-out route', () => {
    expect(readConfig(CONFIG)).toMatchObject({ name: 'notify-api', accountId: OWNER, databaseName: 'notify-db', workersDev: false, domain: 'notify.aaho.cloud' })
    expect(readConfig(patchConfig(CONFIG, { domain: null })).domain).toBeUndefined()
  })

  it('patches account, database, workers.dev and a domain in place, keeping comments', () => {
    const patched = patchConfig(CONFIG, { accountId: CLONER, databaseId: '11111111-2222-3333-4444-555555555555', domain: 'notify.example.com' })
    expect(readConfig(patched)).toMatchObject({ accountId: CLONER, databaseId: '11111111-2222-3333-4444-555555555555', domain: 'notify.example.com' })
    expect(patched.split('\n').filter((line) => line.trim().startsWith('//')).length).toBe(CONFIG.split('\n').filter((line) => line.trim().startsWith('//')).length)
    expect(readConfig(patchConfig(CONFIG, { workersDev: true })).workersDev).toBe(true)
    // Patching twice changes nothing more
    expect(patchConfig(patched, { accountId: CLONER, domain: 'notify.example.com' })).toBe(patched)
  })

  it('adds account_id when a config has none', () => {
    const bare = CONFIG.replace(/^\s*"account_id".*\n/m, '')
    expect(readConfig(bare).accountId).toBeUndefined()
    expect(readConfig(patchConfig(bare, { accountId: CLONER })).accountId).toBe(CLONER)
  })

  it('reads the database id from wrangler output and lists', () => {
    expect(databaseIdFrom('[[d1_databases]]\nbinding = "DB"\ndatabase_name = "notify-db"\ndatabase_id = "11111111-2222-3333-4444-555555555555"')).toBe('11111111-2222-3333-4444-555555555555')
    expect(databaseIdFrom('{ "binding": "DB", "database_name": "notify-db", "database_id": "aaaaaaaa-2222-3333-4444-555555555555" }')).toBe('aaaaaaaa-2222-3333-4444-555555555555')
    expect(findDatabase(JSON.stringify([{ name: 'other', uuid: 'x' }, { name: 'notify-db', uuid: 'y' }]), 'notify-db')).toBe('y')
  })

  it('plans only what is left to do', () => {
    const fresh = planSetup({ config: readConfig(CONFIG), accountId: CLONER, secrets: [] })
    expect(fresh.filter((step) => step.skip)).toEqual([])
    const done = planSetup({ config: { ...readConfig(CONFIG), accountId: CLONER, databaseId: '11111111-2222-3333-4444-555555555555', workersDev: true, domain: undefined }, accountId: CLONER, secrets: ['API_KEYS', 'CALLBACK_SIGNING_KEY'] })
    expect(done.filter((step) => !step.skip).map((step) => step.title)).toEqual(['Check wrangler can act (login or CLOUDFLARE_API_TOKEN)', 'Write the guide and D1 migrations, apply them remotely, deploy', 'Set PUBLIC_HOST to the workers.dev host'])
    // The owner running it again: their database and domain are kept
    const owner = planSetup({ config: readConfig(CONFIG), accountId: OWNER, secrets: ['API_KEYS', 'CALLBACK_SIGNING_KEY'] })
    expect(owner.filter((step) => !step.skip).map((step) => step.title)).toEqual(['Check wrangler can act (login or CLOUDFLARE_API_TOKEN)', 'Write the guide and D1 migrations, apply them remotely, deploy', 'Set PUBLIC_HOST to notify.aaho.cloud'])
  })

  it("drops another account's database and domain when the account changes", () => {
    const cloned = patchConfig(CONFIG, { accountId: CLONER, databaseId: PLACEHOLDER_DATABASE_ID, domain: null })
    expect(readConfig(cloned)).toMatchObject({ accountId: CLONER, databaseId: PLACEHOLDER_DATABASE_ID, domain: undefined })
    expect(planSetup({ config: readConfig(CONFIG), accountId: CLONER, secrets: [] }).map((step) => step.title)).toContain('Serve on your workers.dev subdomain (no --domain given)')
  })

  it('mints a key with the hash API_KEYS holds', () => {
    const { key, hash } = mintKey()
    expect(key).toMatch(/^ntf_[\w-]{32}$/)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
})
