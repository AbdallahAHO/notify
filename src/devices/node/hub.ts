/**
 * The Node transport for device sockets: one in-process hub (the `ws` package) for every device destination, for the
 * self-hosted build. Same protocol as the Cloudflare DeviceHub: `ping` → `pong`, at most MAX_SOCKETS per destination
 * (the oldest closed with 4000), 4001 on revoke; what the frames mean lives in `../session.ts`.
 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import type { DeviceChannel, Outbound } from '../../features/asks/lifecycle.js'
import type { Db } from '../../kit/index.js'
import { authorizeDevice, CONNECT_PATH } from '../connect.js'
import { deviceSession, MAX_SOCKETS, OLDEST_CLOSE } from '../session.js'

const STATUS_TEXT = { 401: 'Unauthorized', 426: 'Upgrade Required' } as const

export const nodeDeviceHub = (db: Db, outbound: Omit<Outbound, 'devices'>) => {
  const sockets = new Map<string, WebSocket[]>()
  const write = (ws: WebSocket, frames: object[]) => frames.forEach((frame) => ws.send(JSON.stringify(frame)))

  const channel: DeviceChannel = {
    push: async (id, frames) => {
      const open = sockets.get(id) ?? []
      for (const ws of open) write(ws, frames)
      return open.length
    },
    close: async (id, code, reason) => {
      for (const ws of sockets.get(id) ?? []) ws.close(code, reason)
    },
    online: async (id) => sockets.get(id)?.length ?? 0,
  }
  const session = deviceSession(db, { ...outbound, devices: channel })
  const server = new WebSocketServer({ noServer: true })

  const accept = async (destinationId: string, ws: WebSocket) => {
    const open = [...(sockets.get(destinationId) ?? []), ws]
    sockets.set(destinationId, open)
    for (const oldest of open.slice(0, Math.max(0, open.length - MAX_SOCKETS))) oldest.close(OLDEST_CLOSE, 'replaced by a newer connection')
    ws.on('close', () => {
      const rest = (sockets.get(destinationId) ?? []).filter((other) => other !== ws)
      if (rest.length) sockets.set(destinationId, rest)
      else sockets.delete(destinationId)
    })
    ws.on('message', (data, binary) => {
      if (binary) return
      const text = data.toString()
      if (text === 'ping') return ws.send('pong')
      session.received(destinationId, text).then((frames) => channel.push(destinationId, frames)).catch((error) => console.error('notify: device frame failed', error))
    })
    write(ws, await session.connected(destinationId))
  }

  /** For `server.on('upgrade', …)`: takes device sockets on CONNECT_PATH, refuses the rest. */
  const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
    if (url.pathname !== CONNECT_PATH) return void socket.destroy()
    const proto = String(request.headers['x-forwarded-proto'] ?? 'http').split(',')[0]
    const { destination, refusal } = await authorizeDevice(db, { origin: `${proto}://${request.headers['x-forwarded-host'] ?? request.headers.host}`, upgrade: request.headers.upgrade, authorization: request.headers.authorization })
    if (refusal) {
      const headers = Object.entries({ ...refusal.headers, 'content-length': String(Buffer.byteLength(refusal.body)), connection: 'close' }).map(([name, value]) => `${name}: ${value}`).join('\r\n')
      socket.end(`HTTP/1.1 ${refusal.status} ${STATUS_TEXT[refusal.status]}\r\n${headers}\r\n\r\n${refusal.body}`)
      return
    }
    server.handleUpgrade(request, socket, head, (ws) => void accept(destination.id, ws).catch((error) => console.error('notify: device connect failed', error)))
  }

  return { channel, upgrade, close: () => server.close() }
}
