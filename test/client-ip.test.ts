import { afterEach, describe, expect, it } from 'vitest'
import { hashApiKey, testDb } from '../src/kit/index.js'
import { clientIp, startServer } from '../src/server.js'

// Pairing starts are limited per client IP (10 an hour): a client must not reset its bucket with a forged header
let close: (() => Promise<void>) | undefined
afterEach(async () => close?.())

const serverWith = async (env: Record<string, string>) => {
  const server = await startServer({ db: await testDb(), env: { API_KEYS: `t:${hashApiKey('k')}`, ...env }, port: 0, hostname: '127.0.0.1' })
  close = server.close
  return (headers: Record<string, string>) => fetch(`http://127.0.0.1:${server.port}/api/devices/pair`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' })
}

describe('the client IP on Node', () => {
  it('ignores forged cf-connecting-ip and x-forwarded-for without TRUST_PROXY', async () => {
    const start = await serverWith({})
    const statuses = []
    for (let n = 0; n < 11; n++) statuses.push((await start({ 'cf-connecting-ip': `203.0.113.${n}`, 'x-forwarded-for': `198.51.100.${n}` })).status)
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true)
    expect(statuses[10]).toBe(429)
  })

  it('trusts the proxy header when TRUST_PROXY says one is in front', async () => {
    const start = await serverWith({ TRUST_PROXY: 'cloudflare' })
    for (let n = 0; n < 11; n++) expect((await start({ 'cf-connecting-ip': `203.0.113.${n}` })).status).toBe(201)
  })

  it('picks the IP by trust level', () => {
    const headers = new Headers({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '6.6.6.6, 198.51.100.7' })
    expect(clientIp({ remote: '10.0.0.2', headers })).toBe('10.0.0.2')
    expect(clientIp({ trustProxy: 'false', remote: '10.0.0.2', headers })).toBe('10.0.0.2')
    expect(clientIp({ trustProxy: 'cloudflare', remote: '10.0.0.2', headers })).toBe('203.0.113.9')
    expect(clientIp({ trustProxy: '1', remote: '10.0.0.2', headers })).toBe('198.51.100.7')
    expect(clientIp({ trustProxy: '1', remote: '10.0.0.2', headers: new Headers() })).toBe('10.0.0.2')
  })
})
