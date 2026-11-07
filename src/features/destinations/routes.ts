/** The destinations routes as OpenAPI contracts: paths, parameters, bodies and answers. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { DESTINATION_KINDS } from './schema.js'

export const PATH = '/api/destinations'
export const TAG = 'Destinations'

const TAG_TEXT = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'lowercase letters, digits and dashes, at most 32').openapi({ example: 'desk' })

export const DestinationSchema = z
  .object({
    id: z.string().openapi({ description: 'Its id: use it in an ask\'s `to`.', example: 'dst_Xq3v9KpL2mAa' }),
    kind: z.enum(DESTINATION_KINDS).openapi({ description: '`device`: an ESP32 holding a WebSocket. `webhook`: a URL asks are POSTed to.' }),
    name: z.string().openapi({ example: 'Desk display' }),
    tags: z.array(z.string()).openapi({ description: 'Ask `to: ["tag:<tag>"]` reaches every active destination carrying it.', example: ['desk', 'home'] }),
    url: z.string().nullable().openapi({ description: 'Webhook: where asks are POSTed. Null for devices.', example: null }),
    online: z.boolean().nullable().openapi({ description: 'Device: holds a connection now. Null for webhooks.', example: true }),
    lastSeenAt: z.string().nullable().openapi({ description: 'Device: when it last connected or sent a frame.', example: '2026-11-07T14:02:11.000Z' }),
    lastStatus: z.unknown().nullable().openapi({ description: 'Device: the last status frame it sent, as sent.', example: null }),
    revokedAt: z.string().nullable().openapi({ description: 'Set once deleted: a revoked destination gets no asks and its token stops working.', example: null }),
    createdAt: z.string().openapi({ example: '2026-11-07T13:58:00.000Z' }),
    _links: LinksSchema,
  })
  .openapi('Destination', { description: 'Somewhere asks go: a device or a webhook. Its token or secret is never shown again after creation.' })

const CreatedSchema = DestinationSchema.extend({
  token: z.string().optional().openapi({ description: 'Device only, shown once: the bearer token the device connects with. Put it on the device; it cannot be read again.', example: 'dtk_q8G2…' }),
  secret: z.string().optional().openapi({ description: 'Webhook only, shown once: the HMAC-SHA256 key behind `X-Notify-Signature` on every POST to it.', example: 'whsec_V1n…' }),
}).openapi('DestinationCreated', { description: 'The new destination, with its device token or webhook secret: the only time either is shown.' })

const DestinationListSchema = z.object({ count: z.number().int(), _links: LinksSchema, _embedded: z.object({ destinations: z.array(DestinationSchema) }) })
  .openapi('DestinationList', { description: 'Destinations, the newest first.' })

const name = z.string().trim().min(1).max(60).openapi({ description: 'What the owner calls it.', example: 'Desk display' })
const tags = z.array(TAG_TEXT).max(10).openapi({ description: 'Up to 10 tags, so asks can go to `tag:<tag>`.', example: ['desk'] })
const DestinationInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('device'), name, tags: tags.optional() }),
  z.object({ kind: z.literal('webhook'), name, tags: tags.optional(), url: z.string().url().regex(/^https?:\/\//, 'http or https').openapi({ description: 'Where asks are POSTed, signed.', example: 'https://n8n.example.com/webhook/notify' }) }),
]).openapi('DestinationInput', { description: 'A device (answers with its token) or a webhook with its URL (answers with its signing secret).' })
const DestinationPatchSchema = z.object({ name: name.optional(), tags: tags.optional() }).openapi('DestinationPatch', { description: 'A new name, new tags, or both.' })
const id = z.string().min(1).max(40).openapi({ description: 'The destination’s id (`dst_…`).', example: 'dst_Xq3v9KpL2mAa' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({ content: { [HAL_JSON]: { schema } }, description })

export const routes = {
  list: createRoute({
    method: 'get', path: PATH, operationId: 'listDestinations', tags: [TAG], summary: 'Destinations',
    description: 'Every active destination (device or webhook), the newest first, with its id, tags and whether a device is online. Use it to pick `to` for an ask.',
    request: {
      query: z.object({
        kind: z.enum(DESTINATION_KINDS).optional().openapi({ description: 'Only this kind.', example: 'device' }),
        tag: z.string().optional().openapi({ description: 'Only those carrying this tag.', example: 'desk' }),
        online: z.enum(['true', 'false']).optional().openapi({ description: 'Only devices connected now (`true`) or not (`false`); webhooks are left out when given.', example: 'true' }),
        includeRevoked: z.enum(['true', 'false']).default('false').openapi({ description: 'Also list deleted (revoked) ones.', example: 'false' }),
        limit: z.coerce.number().int().min(1).max(100).default(50).openapi({ description: 'At most this many (1–100, default 50).', example: 50 }),
      }),
    },
    responses: { 200: ok('Destinations.', DestinationListSchema), ...problemResponses(400, 401) },
  }),
  get: createRoute({
    method: 'get', path: `${PATH}/{id}`, operationId: 'getDestination', tags: [TAG], summary: 'One destination',
    description: 'A destination with its tags, whether a device is online now, when it was last seen and its last status frame.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The destination.', DestinationSchema), ...problemResponses(401, 404) },
  }),
  create: createRoute({
    method: 'post', path: PATH, operationId: 'createDestination', tags: [TAG], summary: 'Enroll a device or webhook',
    description: 'Enrolls a destination. A device gets its bearer token, a webhook its signing secret, each shown only in this answer: store it before doing anything else. Answers 201 with its address in `Location`.',
    request: { body: { required: true, content: { 'application/json': { schema: DestinationInputSchema } } } },
    responses: { 201: ok('The new destination, with its token or secret.', CreatedSchema), ...problemResponses(400, 401, 403) },
  }),
  update: createRoute({
    method: 'patch', path: `${PATH}/{id}`, operationId: 'updateDestination', tags: [TAG], summary: 'Rename or retag a destination',
    description: 'Changes a destination’s name, its tags, or both. Tokens, secrets and URLs don’t change: enroll a new destination instead.',
    request: { params: z.object({ id }), body: { required: true, content: { 'application/json': { schema: DestinationPatchSchema } } } },
    responses: { 200: ok('The destination.', DestinationSchema), ...problemResponses(400, 401, 403, 404, 409) },
  }),
  remove: createRoute({
    method: 'delete', path: `${PATH}/{id}`, operationId: 'revokeDestination', tags: [TAG], summary: 'Revoke a destination',
    description: 'Revokes a destination for good: its token stops working, a connected device is closed with code 4001 (it stops reconnecting), and its open deliveries are retracted. It stays readable with `revokedAt` set.',
    request: { params: z.object({ id }) },
    responses: { 204: { description: 'Revoked.' }, ...problemResponses(401, 403, 404) },
  }),
}
