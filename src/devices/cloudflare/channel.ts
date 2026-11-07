/** The asks lifecycle's DeviceChannel over DeviceHub stubs (one per destination); a hub reaches itself directly. */
import type { DeviceChannel } from '../../features/asks/lifecycle.js'
import type { DeviceHub } from './hub.js'

export const deviceChannel = (hubs: DurableObjectNamespace<DeviceHub>, self?: { id: string; push: (frames: object[]) => Promise<number> }): DeviceChannel => {
  const hub = (id: string) => hubs.get(hubs.idFromName(id))
  return {
    push: (id, frames) => (self?.id === id ? self.push(frames) : hub(id).push(frames)),
    close: (id, code, reason) => hub(id).close(code, reason),
    online: (id) => hub(id).online(),
  }
}
