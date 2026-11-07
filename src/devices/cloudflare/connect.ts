/** The Workers side of `GET /api/devices/connect`: the shared checks, then the upgrade handed to the destination's DeviceHub. */
import { drizzle } from 'drizzle-orm/d1'
import { openDb, type Db } from '../../kit/index.js'
import { authorizeDevice, refusalResponse } from '../connect.js'
import { DESTINATION_HEADER, type Bindings } from './hub.js'

export { CONNECT_PATH } from '../connect.js'

export const connectDevice = async (request: Request, env: Bindings) => {
  const db = await openDb(drizzle(env.DB) as unknown as Db)
  const { destination, refusal } = await authorizeDevice(db, { origin: new URL(request.url).origin, upgrade: request.headers.get('upgrade'), authorization: request.headers.get('authorization') })
  if (refusal) return refusalResponse(refusal)
  const headers = new Headers(request.headers)
  headers.set(DESTINATION_HEADER, destination.id)
  return env.DEVICES.get(env.DEVICES.idFromName(destination.id)).fetch(new Request(request.url, { headers }))
}
