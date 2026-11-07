/**
 * A device's side of the conversation, independent of the runtime holding its socket: what to send when it connects,
 * and what a line it sends means. A transport (the Cloudflare DeviceHub today, a Node `ws` hub later) accepts the
 * socket, calls these, and writes the frames they return; the lifecycle reaches the transport through `DeviceChannel`.
 * Wire format: docs/device-protocol.md.
 */
import { askLifecycle, type AckState, type Outbound } from '../features/asks/lifecycle.js'
import { destinationsRepo } from '../features/destinations/repo.js'
import type { Db } from '../kit/index.js'

/** At most this many sockets per destination; a newer one closes the oldest with OLDEST_CLOSE. */
export const MAX_SOCKETS = 2
export const OLDEST_CLOSE = 4000
/** Close code for a revoked device: it stops reconnecting. */
export const REVOKED_CLOSE = 4001

const ACK_STATES = new Set<string>(['delivered', 'seen', 'answered', 'dismissed'])
const FINAL = new Set<string>(['answered', 'dismissed'])

export const deviceSession = (db: Db, outbound: Outbound) => {
  const lifecycle = askLifecycle(db, outbound)
  const destinations = destinationsRepo(db)
  return {
    /** A socket was accepted: marks the device seen and answers the frames it is owed. */
    connected: async (destinationId: string) => {
      await destinations.seen(destinationId)
      return lifecycle.owed(destinationId)
    },
    /** A text line from the device; answers frames to send back to it (the next queued asks once a slot frees). */
    received: async (destinationId: string, text: string): Promise<object[]> => {
      if (!text.startsWith('{')) return []
      let frame: { ack?: unknown; id?: unknown; state?: unknown; answer?: unknown }
      try {
        frame = JSON.parse(text)
      } catch {
        return []
      }
      if (frame.ack === 'notify' && typeof frame.id === 'string' && typeof frame.state === 'string' && ACK_STATES.has(frame.state)) {
        await destinations.seen(destinationId)
        const answer = typeof frame.answer === 'string' ? frame.answer : undefined
        await lifecycle.ack({ askId: frame.id, destinationId, state: frame.state as AckState, ...(answer === undefined ? {} : { answer }) })
        // A final ack, counted or not, takes the ask out of the device's inbox: room for the next queued one
        return FINAL.has(frame.state) ? lifecycle.queuedFrames(destinationId) : []
      }
      // Any other ack (`status`, …) is kept as the device's last status
      if (typeof frame.ack === 'string') await destinations.seen(destinationId, frame)
      return []
    },
  }
}
