import { createHmac } from 'node:crypto'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_KEY } from './key.js'

const headers = { authorization: `Bearer ${TEST_KEY}`, 'content-type': 'application/json' }
const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const response = await exports.default.fetch(`https://api.test${path}`, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) })
  return { status: response.status, json: (await response.json().catch(() => null)) as any }
}
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
const until = async <T>(read: () => T | undefined | Promise<T | undefined>, what: string, ms = 3000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined && value !== false) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** A device's side of the socket: every frame it got, and how it closed. */
const connect = async (token: string) => {
  const response = await exports.default.fetch('https://api.test/api/devices/connect', { headers: { upgrade: 'websocket', authorization: `Bearer ${token}` } })
  expect(response.status).toBe(101)
  const ws = response.webSocket!
  const frames: any[] = []
  const texts: string[] = []
  const closed: { code?: number } = {}
  ws.addEventListener('message', (event) => {
    const text = String(event.data)
    texts.push(text)
    if (text.startsWith('{')) frames.push(JSON.parse(text))
  })
  ws.addEventListener('close', (event) => void (closed.code = event.code))
  ws.accept()
  return { ws, frames, texts, closed, send: (frame: object) => ws.send(JSON.stringify(frame)) }
}

const posts: { url: string; body: string; signature: string | null }[] = []
beforeEach(() => {
  posts.length = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    posts.push({ url: String(input), body: String(init?.body), signature: new Headers(init?.headers).get('x-notify-signature') })
    return new Response(null, { status: 200 })
  })
})
afterEach(() => vi.restoreAllMocks())

describe('devices over WebSockets (DeviceHub)', () => {
  it('runs the whole loop: notify, delivered/seen/answered, retract to the webhook, signed callback, late ack ignored', async () => {
    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Muma', tags: ['loop'] } })).json
    const webhook = (await api('/api/destinations', { body: { kind: 'webhook', name: 'n8n', tags: ['loop'], url: 'https://hooks.test/notify' } })).json
    const socket = await connect(device.token)

    const ask = (await api('/api/asks', { body: { to: ['tag:loop'], kind: 'question', title: 'Deploy reelandsheet?', body: '3 commits behind', actions: ['Yes', 'No'], callbackUrl: 'https://hooks.test/callback' } })).json
    const notify = await until(() => socket.frames.find((frame) => frame.id === ask.id), 'the notify frame')
    expect(notify).toMatchObject({ cmd: 'notify', v: 1, kind: 'question', title: 'Deploy reelandsheet?', body: '3 commits behind', actions: ['Yes', 'No'] })
    expect(notify.ttl).toBeGreaterThan(590)
    await until(() => posts.find((post) => post.url === 'https://hooks.test/notify'), 'the webhook POST')

    socket.send({ ack: 'notify', id: ask.id, state: 'delivered' })
    socket.send({ ack: 'notify', id: ask.id, state: 'seen' })
    socket.send({ ack: 'notify', id: ask.id, state: 'answered', answer: 'Yes' })

    const answered = (await api(`/api/asks/${ask.id}?wait=5`)).json
    expect(answered).toMatchObject({ status: 'answered', answer: 'Yes', answeredBy: device.id })
    expect(Object.fromEntries(answered.deliveries.map((delivery: any) => [delivery.kind, delivery.state]))).toEqual({ device: 'answered', webhook: 'retracted' })

    const retract = await until(() => posts.find((post) => post.url === 'https://hooks.test/notify' && JSON.parse(post.body).event === 'retract'), 'the webhook retract')
    expect(JSON.parse(retract.body)).toEqual({ event: 'retract', id: ask.id, reason: 'answered' })
    expect(retract.signature).toBe(sign(webhook.secret, retract.body))
    const callback = await until(() => posts.find((post) => post.url === 'https://hooks.test/callback'), 'the callback')
    expect(JSON.parse(callback.body)).toEqual({ id: ask.id, status: 'answered', answer: 'Yes', answeredBy: device.id })
    expect(callback.signature).toBe(sign(env.CALLBACK_SIGNING_KEY, callback.body))

    socket.send({ ack: 'notify', id: ask.id, state: 'answered', answer: 'No' })
    socket.send({ ack: 'status', battery: 81 })
    await until(async () => (await api(`/api/destinations/${device.id}`)).json.lastStatus, 'the status frame')
    expect((await api(`/api/asks/${ask.id}`)).json).toMatchObject({ answer: 'Yes' })
    expect((await api(`/api/destinations/${device.id}`)).json).toMatchObject({ online: true, lastStatus: { ack: 'status', battery: 81 } })

    socket.ws.send('ping')
    await until(() => socket.texts.includes('pong'), 'pong')
    socket.ws.close(1000)
  })

  it('sends a reconnecting device what it missed, and closes the oldest of three sockets with 4000', async () => {
    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Box', tags: ['away'] } })).json
    const ask = (await api('/api/asks', { body: { to: [device.id], kind: 'approval', title: 'Merge PR 12?' } })).json
    const first = await connect(device.token)
    expect(first.frames[0] ?? (await until(() => first.frames[0], 'the queued notify'))).toMatchObject({ cmd: 'notify', id: ask.id, actions: ['Approve', 'Deny'] })

    await connect(device.token)
    await connect(device.token)
    await until(() => first.closed.code, 'the oldest socket closing')
    expect(first.closed.code).toBe(4000)
  })

  it('refuses unknown tokens (401) and plain requests (426), and closes a revoked device with 4001', async () => {
    const plain = await exports.default.fetch('https://api.test/api/devices/connect', { headers: { authorization: 'Bearer nope' } })
    expect(plain.status).toBe(426)
    const unknown = await exports.default.fetch('https://api.test/api/devices/connect', { headers: { upgrade: 'websocket', authorization: 'Bearer dst_unknown' } })
    expect(unknown.status).toBe(401)
    expect((await unknown.json()) as object).toMatchObject({ code: 'unauthorized' })

    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Doomed' } })).json
    const socket = await connect(device.token)
    expect((await api(`/api/destinations/${device.id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await until(() => socket.closed.code, 'the revoke close')).toBe(4001)
    const again = await exports.default.fetch('https://api.test/api/devices/connect', { headers: { upgrade: 'websocket', authorization: `Bearer ${device.token}` } })
    expect(again.status).toBe(401)
  })

  it('resends a queued ask once a final ack frees a slot in the full inbox', async () => {
    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Inbox' } })).json
    const socket = await connect(device.token)
    const ids: string[] = []
    for (const n of [1, 2, 3, 4, 5]) ids.push((await api('/api/asks', { body: { to: [device.id], kind: 'question', title: `Q${n}?`, actions: ['Yes', 'No'] } })).json.id)
    await until(() => socket.frames.some((frame) => frame.id === ids[3]), 'the 4th ask')
    // An inbox of 4: the device acks the first four only
    for (const id of ids.slice(0, 4)) socket.send({ ack: 'notify', id, state: 'delivered' })
    await until(async () => (await api(`/api/asks/${ids[3]}`)).json.deliveries[0].state === 'delivered', 'the 4th delivered')
    const before = socket.frames.filter((frame) => frame.id === ids[4]).length
    socket.send({ ack: 'notify', id: ids[0], state: 'answered', answer: 'No' })
    await until(() => socket.frames.filter((frame) => frame.id === ids[4]).length > before, 'the 5th ask sent again')
    socket.send({ ack: 'notify', id: ids[4], state: 'delivered' })
    await until(async () => (await api(`/api/asks/${ids[4]}`)).json.deliveries[0].state === 'delivered', 'the 5th delivered')
    socket.ws.close(1000)
  })
})

