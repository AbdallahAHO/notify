import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_KEY } from './key.js'

let ip = 0
/** Each test pairs from its own IP, so the per-IP start limit of one test can't reach another. */
const device = () => {
  const from = `10.0.0.${++ip}`
  return {
    start: async (body: object = { model: 'Spotpear Muma 1.54', fw: '0.5.0', hw: 'ac:a7:04:22:90:84' }) => {
      const response = await exports.default.fetch('https://api.test/api/devices/pair', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': from }, body: JSON.stringify(body) })
      return { status: response.status, json: (await response.json()) as any }
    },
    poll: async (pairingId: string, secret: string) => {
      const response = await exports.default.fetch(`https://api.test/api/devices/pair/${pairingId}`, { headers: { authorization: `Bearer ${secret}` } })
      return { status: response.status, json: (await response.json()) as any }
    },
  }
}
const approve = async (body: object) => {
  const response = await exports.default.fetch('https://api.test/api/devices/pair/approve', { method: 'POST', headers: { authorization: `Bearer ${TEST_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, json: (await response.json()) as any }
}

afterEach(() => vi.useRealTimers())

describe('pairing over Wi-Fi (device code flow)', () => {
  it('pairs: code, approve, the token once, then connect; a second poll is 410', async () => {
    const box = device()
    const started = await box.start()
    expect(started.status).toBe(201)
    expect(started.json).toMatchObject({ pairingId: expect.stringMatching(/^prq_/), deviceSecret: expect.stringMatching(/^prs_/), code: expect.stringMatching(/^[2-9A-HJKMNP-TV-Z]{3}-[2-9A-HJKMNP-TV-Z]{3}$/), expiresIn: 600, interval: 5 })
    const { pairingId, deviceSecret, code } = started.json
    expect((await box.poll(pairingId, deviceSecret)).json).toEqual({ status: 'pending' })

    // Case and the dash don't matter
    const approved = await approve({ code: code.replace('-', '').toLowerCase(), name: 'Desk Muma', tags: ['desk'] })
    expect(approved.status).toBe(201)
    expect(approved.json).toMatchObject({ kind: 'device', name: 'Desk Muma', tags: ['desk'] })
    expect(approved.json).not.toHaveProperty('token')

    const collected = await box.poll(pairingId, deviceSecret)
    expect(collected.json).toEqual({ status: 'approved', token: expect.stringMatching(/^dtk_/), destinationId: approved.json.id, connect: 'wss://api.test/api/devices/connect' })
    expect((await box.poll(pairingId, deviceSecret)).status).toBe(410)

    const socket = await exports.default.fetch('https://api.test/api/devices/connect', { headers: { upgrade: 'websocket', authorization: `Bearer ${collected.json.token}` } })
    expect(socket.status).toBe(101)
    socket.webSocket!.accept()
    socket.webSocket!.close(1000)
  })

  it('refuses a wrong secret (404), a reused code (404) and an unknown id (404)', async () => {
    const box = device()
    const { pairingId, deviceSecret, code } = (await box.start()).json
    expect((await box.poll(pairingId, 'prs_wrong')).status).toBe(404)
    expect((await box.poll('prq_unknown', deviceSecret)).status).toBe(404)
    expect((await approve({ code, name: 'First' })).status).toBe(201)
    const again = await approve({ code, name: 'Second' })
    expect(again.status).toBe(404)
    expect(again.json.detail).toContain('10 minutes')
    expect((await approve({ code: 'ZZZ-ZZ1', name: 'x' })).status).toBe(404)
  })

  it('expires a code after 10 minutes', async () => {
    const box = device()
    const { pairingId, deviceSecret, code } = (await box.start()).json
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 601_000)
    expect((await box.poll(pairingId, deviceSecret)).json).toEqual({ status: 'expired' })
    expect((await approve({ code, name: 'Too late' })).status).toBe(404)
  })

  it('limits starts to 10 an hour per IP', async () => {
    const box = device()
    for (let n = 0; n < 10; n++) expect((await box.start({})).status).toBe(201)
    const over = await box.start({})
    expect(over.status).toBe(429)
    expect(over.json.code).toBe('too_many_requests')
  })
})
