import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../app.js'
import { hashApiKey, testDb } from '../../kit/index.js'
import { deviceSession } from '../../devices/session.js'
import type { DeviceChannel } from './lifecycle.js'

const CALLBACK_KEY = 'callback-key'
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

/** An app whose way out is recorded: every outbound POST, every frame pushed to a device. */
const setup = async ({ webhookOk = () => true }: { webhookOk?: (url: string) => boolean } = {}) => {
  const posts: { url: string; body: string; signature: string | null }[] = []
  const frames: { destinationId: string; frame: Record<string, unknown> }[] = []
  const closed: { destinationId: string; code: number }[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    posts.push({ url, body: String(init.body), signature: new Headers(init.headers).get('x-notify-signature') })
    return new Response(null, { status: webhookOk(url) ? 200 : 500 })
  }) as typeof globalThis.fetch
  const devices: DeviceChannel = {
    push: async (destinationId, sent) => (sent.forEach((frame) => frames.push({ destinationId, frame: frame as Record<string, unknown> })), 1),
    close: async (destinationId, code) => void closed.push({ destinationId, code }),
    online: async () => 1,
  }
  const db = await testDb()
  const app = await createApp({ db, env: { API_KEYS: `n8n:${hashApiKey('test-key')}`, CALLBACK_SIGNING_KEY: CALLBACK_KEY, CONSOLE_ORIGINS: 'https://console.test' }, outbound: { fetch, devices } })
  const session = deviceSession(db, { fetch, devices })
  const call = async (path: string, init: { method?: string; body?: unknown; key?: boolean } = {}) => {
    const response = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...(init.key === false ? {} : { authorization: 'Bearer test-key' }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    return { status: response.status, json: (await response.json().catch(() => null)) as any }
  }
  const device = (await call('/api/destinations', { body: { kind: 'device', name: 'Desk', tags: ['desk'] } })).json
  const webhook = (await call('/api/destinations', { body: { kind: 'webhook', name: 'n8n', tags: ['desk'], url: 'https://hooks.test/notify' } })).json
  return { app, call, posts, frames, closed, device, webhook, session }
}

const question = { to: ['tag:desk'], kind: 'question', title: 'Deploy reelandsheet?', body: '3 commits behind', actions: ['Yes', 'No'], callbackUrl: 'https://hooks.test/callback' }

afterEach(() => vi.useRealTimers())

describe('asks', () => {
  it('fans an ask out, takes the first answer, retracts it elsewhere, and calls back signed', async () => {
    const { call, posts, frames, device, webhook } = await setup()
    const made = await call('/api/asks', { body: question })
    expect(made.status).toBe(201)
    expect(made.json).toMatchObject({ status: 'open', sender: 'n8n', actions: ['Yes', 'No'] })
    const id = made.json.id as string
    expect(id.length).toBeLessThanOrEqual(40)

    expect(frames).toEqual([{ destinationId: device.id, frame: expect.objectContaining({ cmd: 'notify', v: 1, id, kind: 'question', title: 'Deploy reelandsheet?', actions: ['Yes', 'No'] }) }])
    expect(frames[0]!.frame.ttl).toBeGreaterThan(590)
    const sent = posts.find((post) => post.url === 'https://hooks.test/notify')!
    expect(sent.signature).toBe(sign(webhook.secret, sent.body))
    const payload = JSON.parse(sent.body)
    expect(payload).toMatchObject({ event: 'notify', id, answerUrl: expect.stringMatching(/\/api\/deliveries\/dlt_[\w-]+\/answer$/) })

    const answerPath = new URL(payload.answerUrl).pathname
    expect((await call(answerPath, { body: { answer: 'Maybe' }, key: false })).status).toBe(422)
    expect((await call(answerPath, { body: { answer: 'Yes' }, key: false })).json).toEqual({ result: 'applied', ask: { id, status: 'answered', answer: 'Yes' } })

    const ask = (await call(`/api/asks/${id}?wait=5`)).json
    expect(ask).toMatchObject({ status: 'answered', answer: 'Yes', answeredBy: webhook.id })
    expect(Object.fromEntries(ask.deliveries.map((delivery: any) => [delivery.kind, delivery.state]))).toEqual({ device: 'retracted', webhook: 'answered' })
    expect(frames.at(-1)).toEqual({ destinationId: device.id, frame: { cmd: 'notify', v: 1, id, retract: true, reason: 'answered' } })

    const callback = posts.find((post) => post.url === 'https://hooks.test/callback')!
    expect(JSON.parse(callback.body)).toEqual({ id, status: 'answered', answer: 'Yes', answeredBy: webhook.id })
    expect(callback.signature).toBe(sign(CALLBACK_KEY, callback.body))

    // Late: the same answer again is ignored, and nothing is sent twice
    const before = posts.length
    expect((await call(answerPath, { body: { answer: 'No' }, key: false })).json).toMatchObject({ result: 'ignored', ask: { answer: 'Yes' } })
    expect(posts.length).toBe(before)
  })

  it('holds POST ?wait= until an answer arrives', async () => {
    const { call, posts } = await setup()
    const answering = (async () => {
      while (!posts.length) await new Promise((resolve) => setTimeout(resolve, 20))
      await new Promise((resolve) => setTimeout(resolve, 300))
      await call(new URL(JSON.parse(posts[0]!.body).answerUrl).pathname, { body: { answer: 'No' }, key: false })
    })()
    const started = Date.now()
    const made = await call('/api/asks?wait=5', { body: { ...question, callbackUrl: undefined } })
    await answering
    expect(made.json).toMatchObject({ status: 'answered', answer: 'No' })
    expect(Date.now() - started).toBeLessThan(4000)
  })

  it('rejects asks that break the protocol limits, saying how to fix them', async () => {
    const { call } = await setup()
    const problem = async (body: unknown) => {
      const { status, json } = await call('/api/asks', { body })
      return { status, code: json.code, detail: json.detail as string }
    }
    expect(await problem({ ...question, title: 'x'.repeat(41) })).toMatchObject({ status: 400, code: 'bad_request' })
    expect(await problem({ ...question, body: 'x'.repeat(161) })).toMatchObject({ status: 400 })
    expect(await problem({ ...question, actions: ['A', 'B', 'C', 'D', 'E'] })).toMatchObject({ status: 400 })
    expect(await problem({ ...question, actions: ['Thirteen chars'] })).toMatchObject({ status: 400 })
    expect(await problem({ ...question, ttl: 86_401 })).toMatchObject({ status: 400 })
    expect(await problem({ ...question, actions: [] })).toMatchObject({ status: 422, code: 'unprocessable' })
    expect(await problem({ ...question, kind: 'message' })).toMatchObject({ status: 422 })
    const unmatched = await problem({ ...question, to: ['tag:nowhere'] })
    expect(unmatched).toMatchObject({ status: 422, code: 'unprocessable' })
    expect(unmatched.detail).toContain('GET /api/destinations')
    expect((await call('/api/asks?sinse=1', { body: question })).status).toBe(400)
  })

  it('gives approvals Approve/Deny and lets a device dismiss a message', async () => {
    const { call, frames } = await setup()
    expect((await call('/api/asks', { body: { to: ['tag:desk'], kind: 'approval', title: 'Ship?' } })).json.actions).toEqual(['Approve', 'Deny'])
    const message = (await call('/api/asks', { body: { to: ['tag:desk'], kind: 'message', title: 'Build done' } })).json
    expect(frames.at(-1)!.frame).not.toHaveProperty('actions')
    expect(message.actions).toEqual([])
  })

  it('cancels an open ask everywhere, once', async () => {
    const { call, frames, posts, device } = await setup()
    const { id } = (await call('/api/asks', { body: question })).json
    expect((await call(`/api/asks/${id}/cancel`, { method: 'POST' })).json).toMatchObject({ status: 'cancelled' })
    expect(frames.at(-1)).toEqual({ destinationId: device.id, frame: { cmd: 'notify', v: 1, id, retract: true, reason: 'cancelled' } })
    expect(posts.some((post) => post.url === 'https://hooks.test/notify' && JSON.parse(post.body).event === 'retract')).toBe(true)
    expect((await call(`/api/asks/${id}/cancel`, { method: 'POST' })).status).toBe(409)
  })

  it('expires an unanswered ask on read, and an answer after that does not count', async () => {
    const { call, posts } = await setup()
    const { id } = (await call('/api/asks', { body: { ...question, ttl: 10 } })).json
    const answerPath = new URL(JSON.parse(posts[0]!.body).answerUrl).pathname
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 11_000)
    expect((await call(`/api/asks/${id}`)).json).toMatchObject({ status: 'expired', secondsLeft: 0 })
    expect(JSON.parse(posts.find((post) => post.url === 'https://hooks.test/callback')!.body)).toMatchObject({ status: 'expired' })
    expect((await call(answerPath, { body: { answer: 'Yes' }, key: false })).json.result).toBe('ignored')
  })

  it('marks a webhook delivery failed after a retry', async () => {
    const { call, posts } = await setup({ webhookOk: () => false })
    const ask = (await call('/api/asks', { body: { ...question, callbackUrl: undefined } })).json
    expect(posts.filter((post) => post.url === 'https://hooks.test/notify')).toHaveLength(2)
    expect(ask.deliveries.find((delivery: any) => delivery.kind === 'webhook').state).toBe('failed')
  })

  it('limits a sender to 60 asks an hour', async () => {
    const { call } = await setup()
    for (let sent = 0; sent < 60; sent++) expect((await call('/api/asks', { body: { to: ['tag:desk'], kind: 'notification', title: `n${sent}` } })).status).toBe(201)
    const over = await call('/api/asks', { body: { to: ['tag:desk'], kind: 'notification', title: 'one more' } })
    expect(over.status).toBe(429)
  })

  it('keeps a 5th ask queued while the device inbox is full, and sends it once a final ack frees a slot', async () => {
    const { call, frames, device, session } = await setup()
    const ids: string[] = []
    for (const n of [1, 2, 3, 4, 5]) ids.push((await call('/api/asks', { body: { to: [device.id], kind: 'question', title: `Q${n}?`, actions: ['Yes', 'No'] } })).json.id)
    // Every push is at most an inbox's worth of queued asks, oldest first
    expect(frames.at(-1)!.frame.id).toBe(ids[3])
    for (const id of ids.slice(0, 4)) expect(await session.received(device.id, JSON.stringify({ ack: 'notify', id, state: 'delivered' }))).toEqual([])
    const after = await session.received(device.id, JSON.stringify({ ack: 'notify', id: ids[0], state: 'answered', answer: 'Yes' }))
    expect(after).toEqual([expect.objectContaining({ cmd: 'notify', id: ids[4] })])
    expect((await call(`/api/asks/${ids[4]}`)).json.deliveries[0].state).toBe('queued')
    await session.received(device.id, JSON.stringify({ ack: 'notify', id: ids[4], state: 'delivered' }))
    expect((await call(`/api/asks/${ids[4]}`)).json.deliveries[0].state).toBe('delivered')
    expect(await session.received(device.id, 'pong')).toEqual([])
  })

  it('lists only what changed since the last read, for a console polling it', async () => {
    const { call, posts } = await setup()
    const first = (await call('/api/asks', { body: question })).json
    const { asOf } = (await call('/api/asks')).json
    expect((await call(`/api/asks?updatedSince=${asOf}`)).json.count).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await call(new URL(JSON.parse(posts[0]!.body).answerUrl).pathname, { body: { answer: 'Yes' }, key: false })
    const changed = (await call(`/api/asks?updatedSince=${asOf}`)).json
    expect(changed._embedded.asks.map((ask: { id: string }) => ask.id)).toEqual([first.id])
  })

  it('lets the console origin call cross-origin', async () => {
    const { app } = await setup()
    const preflight = await app.request('/api/asks', { method: 'OPTIONS', headers: { origin: 'https://console.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } })
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://console.test')
    const other = await app.request('/api/asks', { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET' } })
    expect(other.headers.get('access-control-allow-origin')).not.toBe('https://evil.test')
  })
})
