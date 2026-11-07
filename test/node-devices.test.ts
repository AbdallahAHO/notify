import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { hashApiKey, testDb } from '../src/kit/index.js'
import { startServer } from '../src/server.js'

// The self-hosted build: the same device loop as test/workers/devices.test.ts, against the in-process Node hub
const KEY = 'node-test-key'
const posts: { url: string; body: string; signature: string | null }[] = []
const recorder = (async (url: string, init: RequestInit) => {
  posts.push({ url: String(url), body: String(init.body), signature: new Headers(init.headers).get('x-notify-signature') })
  return new Response(null, { status: 200 })
}) as typeof fetch
let server: Awaited<ReturnType<typeof startServer>>
let base = ''

beforeAll(async () => {
  server = await startServer({ db: await testDb(), env: { API_KEYS: `tester:${hashApiKey(KEY)}`, CALLBACK_SIGNING_KEY: 'node-callback-key' }, port: 0, hostname: '127.0.0.1', fetcher: recorder })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.close())

const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const response = await fetch(base + path, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) })
  return { status: response.status, json: (await response.json().catch(() => null)) as any }
}
const until = async <T>(read: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 3000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined && value !== false) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
const connect = async (token: string) => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/devices/connect`, { headers: { authorization: `Bearer ${token}` } })
  const frames: any[] = []
  const texts: string[] = []
  const closed: { code?: number } = {}
  ws.on('message', (data) => {
    const text = data.toString()
    texts.push(text)
    if (text.startsWith('{')) frames.push(JSON.parse(text))
  })
  ws.on('close', (code) => void (closed.code = code))
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  return { ws, frames, texts, closed, send: (frame: object) => ws.send(JSON.stringify(frame)) }
}
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

describe('devices on the Node hub (self-hosted)', () => {
  it('runs the whole loop: notify, acks, retract to the webhook, signed callback, late ack ignored, ping/pong', async () => {
    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Muma', tags: ['loop'] } })).json
    const webhook = (await api('/api/destinations', { body: { kind: 'webhook', name: 'n8n', tags: ['loop'], url: 'https://hooks.test/notify' } })).json
    const socket = await connect(device.token)
    expect((await api(`/api/destinations/${device.id}`)).json.online).toBe(true)

    const ask = (await api('/api/asks', { body: { to: ['tag:loop'], kind: 'question', title: 'Deploy reelandsheet?', actions: ['Yes', 'No'], callbackUrl: 'https://hooks.test/callback' } })).json
    expect(await until(() => socket.frames.find((frame) => frame.id === ask.id), 'the notify frame')).toMatchObject({ cmd: 'notify', v: 1, actions: ['Yes', 'No'] })
    socket.send({ ack: 'notify', id: ask.id, state: 'delivered' })
    socket.send({ ack: 'notify', id: ask.id, state: 'seen' })
    socket.send({ ack: 'notify', id: ask.id, state: 'answered', answer: 'Yes' })
    expect((await api(`/api/asks/${ask.id}?wait=5`)).json).toMatchObject({ status: 'answered', answer: 'Yes', answeredBy: device.id })

    const retract = await until(() => posts.find((post) => post.url === 'https://hooks.test/notify' && JSON.parse(post.body).event === 'retract'), 'the webhook retract')
    expect(retract.signature).toBe(sign(webhook.secret, retract.body))
    const callback = await until(() => posts.find((post) => post.url === 'https://hooks.test/callback'), 'the callback')
    expect(callback.signature).toBe(sign('node-callback-key', callback.body))

    socket.send({ ack: 'notify', id: ask.id, state: 'answered', answer: 'No' })
    socket.send({ ack: 'status', battery: 80 })
    await until(async () => (await api(`/api/destinations/${device.id}`)).json.lastStatus, 'the status frame')
    expect((await api(`/api/asks/${ask.id}`)).json.answer).toBe('Yes')
    socket.ws.send('ping')
    await until(() => socket.texts.includes('pong'), 'pong')
    socket.ws.close(1000)
  })

  it('caps sockets at 2 (oldest closed 4000), closes a revoked device with 4001, refuses 401 and 426', async () => {
    const device = (await api('/api/destinations', { body: { kind: 'device', name: 'Box' } })).json
    const first = await connect(device.token)
    const second = await connect(device.token)
    await connect(device.token)
    expect(await until(() => first.closed.code, 'the oldest closing')).toBe(4000)
    expect((await api(`/api/destinations/${device.id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await until(() => second.closed.code, 'the revoke close')).toBe(4001)

    await expect(connect(device.token)).rejects.toThrow(/401/)
    const plain = await fetch(`${base}/api/devices/connect`)
    expect(plain.status).toBe(426)
    expect(((await plain.json()) as { code: string }).code).toBe('upgrade_required')
  })
})
