/**
 * DeviceHub: the Cloudflare transport for device sockets. One Durable Object per device destination holds its
 * WebSockets with the hibernation API only (a hibernated socket bills nothing while idle; `ping` is answered by the
 * runtime without waking the object). What the frames mean lives in `../session.ts`; this file only accepts sockets,
 * caps them, and writes what the session answers. The Worker reaches it through `channel.ts`.
 */
import { DurableObject } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import type { Env } from '../../app.js'
import { openDb, type Db } from '../../kit/index.js'
import { deviceSession, MAX_SOCKETS, OLDEST_CLOSE } from '../session.js'
import { deviceChannel } from './channel.js'

export type Bindings = Env & { DB: D1Database; DEVICES: DurableObjectNamespace<DeviceHub> }

/** The header the Worker names the (already authenticated) destination in. */
export const DESTINATION_HEADER = 'x-notify-destination'

type Attachment = { destinationId: string; connectedAt: number }

export class DeviceHub extends DurableObject<Bindings> {
  #db: Promise<Db> | undefined

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async #session(destinationId: string) {
    const db = await (this.#db ??= openDb(drizzle(this.env.DB) as unknown as Db))
    const devices = deviceChannel(this.env.DEVICES, { id: destinationId, push: async (frames) => this.push(frames) })
    return deviceSession(db, { devices, fetch: (input, init) => fetch(input, init), callbackKey: this.env.CALLBACK_SIGNING_KEY })
  }

  #write(ws: WebSocket, frames: object[]) {
    for (const frame of frames) ws.send(JSON.stringify(frame))
  }

  /** The Worker forwards an authenticated upgrade here. */
  override async fetch(request: Request) {
    const destinationId = request.headers.get(DESTINATION_HEADER)
    if (!destinationId) return new Response('missing destination', { status: 400 })
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server, [destinationId])
    server.serializeAttachment({ destinationId, connectedAt: Date.now() } satisfies Attachment)
    const sockets = this.ctx.getWebSockets().map((ws) => ({ ws, ...(ws.deserializeAttachment() as Attachment) })).sort((a, b) => a.connectedAt - b.connectedAt)
    for (const { ws } of sockets.slice(0, Math.max(0, sockets.length - MAX_SOCKETS))) ws.close(OLDEST_CLOSE, 'replaced by a newer connection')
    this.#write(server, await (await this.#session(destinationId)).connected(destinationId))
    return new Response(null, { status: 101, webSocket: client })
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return
    const { destinationId } = ws.deserializeAttachment() as Attachment
    await this.push(await (await this.#session(destinationId)).received(destinationId, message))
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason)
    } catch {}
  }

  override async webSocketError(ws: WebSocket) {
    try {
      ws.close(1011, 'error')
    } catch {}
  }

  /** Sends frames to every open socket; answers how many there were. */
  async push(frames: object[]) {
    const sockets = this.ctx.getWebSockets()
    for (const ws of sockets) {
      try {
        this.#write(ws, frames)
      } catch {}
    }
    return sockets.length
  }

  /** Closes every socket (4001 on revoke: the device stops reconnecting). */
  async close(code: number, reason: string) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(code, reason)
      } catch {}
    }
  }

  async online() {
    return this.ctx.getWebSockets().length
  }
}
