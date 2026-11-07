/** The pairing routes as OpenAPI contracts: a device asks for a code, the owner approves it, the device collects its token. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, problemResponses } from '../../kit/index.js'
import { DestinationSchema } from '../destinations/routes.js'
import { PAIRING_TTL_SECONDS } from './repo.js'

export const PATH = '/api/devices/pair'
export const TAG = 'Pairing'
/** Seconds a device waits between polls. */
export const POLL_INTERVAL = 5
/** Pairings a client IP may start per hour, and approvals per API key. */
export const STARTS_PER_HOUR = 10
export const APPROVALS_PER_HOUR = 30

const json = <Schema extends z.ZodTypeAny>(description: string, schema: Schema, type = 'application/json') => ({ content: { [type]: { schema } }, description })

const StartInputSchema = z.object({
  model: z.string().max(64).optional().openapi({ description: 'What the device is.', example: 'Spotpear Muma 1.54' }),
  fw: z.string().max(32).optional().openapi({ description: 'Its firmware version.', example: '0.5.0' }),
  hw: z.string().max(64).optional().openapi({ description: 'A hardware id (MAC).', example: 'ac:a7:04:22:90:84' }),
}).openapi('PairingStart', { description: 'What a device says about itself when it asks to pair.' })

const StartedSchema = z.object({
  pairingId: z.string().openapi({ example: 'prq_Fj3kQ9mZx2Lp' }),
  deviceSecret: z.string().openapi({ description: 'Bearer for polling; shown once.', example: 'prs_…' }),
  code: z.string().openapi({ description: 'Show it to the owner; they enter it with POST /api/devices/pair/approve.', example: 'K7M-4QX' }),
  expiresIn: z.number().int().openapi({ example: PAIRING_TTL_SECONDS }),
  interval: z.number().int().openapi({ description: 'Seconds between polls.', example: POLL_INTERVAL }),
}).openapi('PairingStarted', { description: 'A pairing in progress: the code to show, and how to poll for the token.' })

const PollSchema = z.object({
  status: z.enum(['pending', 'approved', 'expired']).openapi({ example: 'approved' }),
  token: z.string().optional().openapi({ description: 'Once, when approved: the device token (`dtk_…`).', example: 'dtk_…' }),
  destinationId: z.string().optional().openapi({ example: 'dst_Xq3v9KpL2mAa' }),
  connect: z.string().optional().openapi({ description: 'The WebSocket URL to dial with the token.', example: 'wss://notify.example.com/api/devices/connect' }),
}).openapi('PairingPoll', { description: 'Where a pairing stands; the token appears exactly once.' })

const ApproveInputSchema = z.object({
  code: z.string().min(6).max(9).openapi({ description: 'The code the device shows; case and the dash don’t matter.', example: 'K7M-4QX' }),
  name: z.string().trim().min(1).max(60).openapi({ description: 'What to call the device.', example: 'Desk Muma' }),
  tags: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)).max(10).optional().openapi({ description: 'Tags for asks’ `to: ["tag:<tag>"]`.', example: ['desk'] }),
}).openapi('PairingApproval', { description: 'The owner approves a code and names the device.' })

export const routes = {
  start: createRoute({
    method: 'post', path: PATH, operationId: 'startPairing', tags: [TAG], summary: 'Start pairing (device)',
    description: `Called by a device with no token: answers a code to show the owner and a secret to poll with. No API key. Limited to ${STARTS_PER_HOUR} an hour per client IP.`,
    security: [],
    request: { body: { required: false, content: { 'application/json': { schema: StartInputSchema } } } },
    responses: { 201: json('The pairing.', StartedSchema), ...problemResponses(400, 429) },
  }),
  poll: createRoute({
    method: 'get', path: `${PATH}/{pairingId}`, operationId: 'pollPairing', tags: [TAG], summary: 'Poll a pairing (device)',
    description: 'Called by the device every `interval` seconds with `Authorization: Bearer <deviceSecret>`: pending, approved (with the token, once), or expired. After the token was collected: 410. Unknown id or wrong secret: 404.',
    security: [],
    request: {
      params: z.object({ pairingId: z.string().min(1).max(40).openapi({ description: 'From startPairing.', example: 'prq_Fj3kQ9mZx2Lp' }) }),
      headers: z.object({ authorization: z.string().openapi({ description: '`Bearer <deviceSecret>` from startPairing.', example: 'Bearer prs_…' }) }),
    },
    responses: { 200: json('Where it stands.', PollSchema), ...problemResponses(400, 404, 410) },
  }),
  approve: createRoute({
    method: 'post', path: `${PATH}/approve`, operationId: 'approvePairing', tags: [TAG], summary: 'Approve a device’s pairing code',
    description: `The owner enters the code a device shows: this enrolls it as a device destination (no token in this answer: the device collects it). Unknown or expired code: 404. Limited to ${APPROVALS_PER_HOUR} an hour per key.`,
    request: { body: { required: true, content: { 'application/json': { schema: ApproveInputSchema } } } },
    responses: { 201: json('The new destination.', DestinationSchema, HAL_JSON), ...problemResponses(400, 401, 404, 429) },
  }),
}
