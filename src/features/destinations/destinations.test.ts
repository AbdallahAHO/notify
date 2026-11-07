import { describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { hashApiKey, testDb } from '../../kit/index.js'

const headers = { authorization: 'Bearer test-key', 'content-type': 'application/json' }

describe('destinations', () => {
  it('enrolls a device and a webhook, shows their secrets once, retags, and revokes', async () => {
    const closed: number[] = []
    const devices = { push: async () => 0, close: async (_: string, code: number) => void closed.push(code), online: async () => 0 }
    const app = await createApp({ db: await testDb(), env: { API_KEYS: `tester:${hashApiKey('test-key')}` }, outbound: { devices } })
    const post = (body: unknown) => app.request('/api/destinations', { method: 'POST', headers, body: JSON.stringify(body) })

    const made = await post({ kind: 'device', name: 'Desk', tags: ['desk'] })
    expect(made.status).toBe(201)
    const device = (await made.json()) as { id: string; token: string; online: boolean }
    expect(device.id).toMatch(/^dst_/)
    expect(device.token).toMatch(/^dtk_[\w-]{32}$/)
    expect(device.online).toBe(false)
    const webhook = (await (await post({ kind: 'webhook', name: 'n8n', url: 'https://hooks.test/x' })).json()) as { secret: string; url: string }
    expect(webhook).toMatchObject({ secret: expect.stringMatching(/^whsec_/), url: 'https://hooks.test/x' })
    expect((await post({ kind: 'webhook', name: 'no url' })).status).toBe(400)

    const read = (await (await app.request(`/api/destinations/${device.id}`, { headers })).json()) as Record<string, unknown>
    expect(read).not.toHaveProperty('token')
    expect(JSON.stringify(read)).not.toContain(device.token)
    expect(await (await app.request('/api/destinations?tag=desk', { headers })).json()).toMatchObject({ count: 1 })
    expect(await (await app.request('/api/destinations?online=true', { headers })).json()).toMatchObject({ count: 0 })

    expect(await (await app.request(`/api/destinations/${device.id}`, { method: 'PATCH', headers, body: JSON.stringify({ tags: ['desk', 'home'] }) })).json()).toMatchObject({ tags: ['desk', 'home'] })
    expect((await app.request(`/api/destinations/${device.id}`, { method: 'DELETE', headers })).status).toBe(204)
    expect(closed).toEqual([4001])
    expect(await (await app.request(`/api/destinations/${device.id}`, { headers })).json()).toMatchObject({ revokedAt: expect.any(String) })
    expect(await (await app.request('/api/destinations', { headers })).json()).toMatchObject({ count: 1 })
    expect((await app.request(`/api/destinations/${device.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: 'x' }) })).status).toBe(409)
  })
})
