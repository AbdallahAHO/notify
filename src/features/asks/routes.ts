/** The asks routes as OpenAPI contracts: paths, parameters, bodies and answers. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { ASK_KINDS, ASK_STATUSES, DELIVERY_STATES } from './schema.js'

export const PATH = '/api/asks'
export const ANSWER_PATH = '/api/deliveries/{token}/answer'
export const TAG = 'Asks'

/** The device protocol's limits (docs/device-protocol.md). */
export const LIMITS = { title: 40, body: 160, actions: 4, action: 12, maxTtl: 86_400, defaultTtl: 600, maxWait: 30 } as const
export const APPROVAL_ACTIONS = ['Approve', 'Deny']

const DeliverySchema = z.object({
  destinationId: z.string().openapi({ example: 'dst_Xq3v9KpL2mAa' }),
  name: z.string().openapi({ description: 'The destination’s name.', example: 'Desk display' }),
  kind: z.enum(['device', 'webhook']).openapi({ example: 'device' }),
  state: z.enum(DELIVERY_STATES).openapi({ description: '`queued → delivered → seen → answered | dismissed | retracted | expired | failed`.', example: 'seen' }),
  updatedAt: z.string().openapi({ example: '2026-11-07T14:02:15.000Z' }),
}).openapi('Delivery', { description: 'The ask at one destination.' })

export const AskSchema = z.object({
  id: z.string().openapi({ example: 'ask_3fJ9qLm2Xw0a' }),
  kind: z.enum(ASK_KINDS).openapi({ example: 'question' }),
  title: z.string().openapi({ example: 'Deploy reelandsheet?' }),
  body: z.string().nullable().openapi({ example: '3 commits behind' }),
  actions: z.array(z.string()).openapi({ example: ['Yes', 'No'] }),
  status: z.enum(ASK_STATUSES).openapi({ description: '`open` until the first final answer from any destination (`answered`, or `dismissed` for a message/notification), a cancel (`cancelled`), or its ttl (`expired`).', example: 'answered' }),
  answer: z.string().nullable().openapi({ description: 'The action label chosen, exactly as sent; null unless `answered`.', example: 'Yes' }),
  answeredBy: z.string().nullable().openapi({ description: 'The destination that answered or dismissed it.', example: 'dst_Xq3v9KpL2mAa' }),
  sender: z.string().openapi({ description: 'The API client that sent it.', example: 'claude-code' }),
  secondsLeft: z.number().int().openapi({ description: 'Seconds until it expires unanswered (0 once final). The `ttl` you sent is the total; this counts down.', example: 540 }),
  createdAt: z.string().openapi({ example: '2026-11-07T14:02:10.000Z' }),
  expiresAt: z.string().openapi({ example: '2026-11-07T14:12:10.000Z' }),
  finishedAt: z.string().nullable().openapi({ example: '2026-11-07T14:02:31.000Z' }),
  callbackUrl: z.string().nullable().openapi({ example: null }),
  deliveries: z.array(DeliverySchema),
  _links: LinksSchema,
}).openapi('Ask', { description: 'A message, notification, approval or question sent to one or more destinations, with its answer once given.' })

const AskListSchema = z.object({ count: z.number().int(), asOf: z.string().openapi({ description: 'When this list was read: the next `updatedSince`.', example: '2026-11-07T14:02:40.000Z' }), _links: LinksSchema, _embedded: z.object({ asks: z.array(AskSchema) }) })
  .openapi('AskList', { description: 'Asks, the newest first.' })

const AskInputSchema = z.object({
  to: z.array(z.string().min(1).max(64)).min(1).max(20).openapi({ description: 'Destination ids (`dst_…`) and/or `tag:<tag>` (every active destination with that tag). At least one must match.', example: ['tag:desk'] }),
  kind: z.enum(ASK_KINDS).openapi({ description: '`message` (dismiss only), `notification` (acknowledge only), `approval` (actions default to ["Approve","Deny"]), `question` (1–4 actions).', example: 'question' }),
  title: z.string().trim().min(1).max(LIMITS.title).openapi({ description: `At most ${LIMITS.title} characters; plain ASCII shows best on devices.`, example: 'Deploy reelandsheet?' }),
  body: z.string().trim().max(LIMITS.body).optional().openapi({ description: `At most ${LIMITS.body} characters.`, example: '3 commits behind' }),
  actions: z.array(z.string().trim().min(1).max(LIMITS.action)).max(LIMITS.actions).optional().openapi({ description: `The buttons: at most ${LIMITS.actions}, each at most ${LIMITS.action} characters. Questions need 1–4; approvals default to ["Approve","Deny"]; messages and notifications take none.`, example: ['Yes', 'No'] }),
  ttl: z.number().int().min(10).max(LIMITS.maxTtl).default(LIMITS.defaultTtl).openapi({ description: `Seconds until it expires unanswered (10–${LIMITS.maxTtl}, default ${LIMITS.defaultTtl}).`, example: 600 }),
  callbackUrl: z.string().url().regex(/^https?:\/\//, 'http or https').optional().openapi({ description: 'POSTed `{id, status, answer, answeredBy}` (signed `X-Notify-Signature`) once the ask is final.', example: 'https://n8n.example.com/webhook/notify-answer' }),
}).openapi('AskInput', { description: 'What to ask, of whom, and for how long.' })

const AnswerInputSchema = z.object({
  state: z.enum(['delivered', 'seen', 'answered', 'dismissed']).default('answered').openapi({ description: 'Default `answered`. `dismissed` closes a message or notification; `delivered`/`seen` only report progress.', example: 'answered' }),
  answer: z.string().max(LIMITS.action).optional().openapi({ description: 'For `answered`: one of the ask’s `actions`, exactly.', example: 'Yes' }),
}).openapi('AnswerInput', { description: 'A webhook destination’s answer to the ask it was sent.' })

const AnswerResultSchema = z.object({
  result: z.enum(['applied', 'ignored']).openapi({ description: '`ignored` when the ask was already final (answered elsewhere, cancelled, expired) or the delivery retracted: the answer did not count.', example: 'applied' }),
  ask: z.object({ id: z.string(), status: z.enum(ASK_STATUSES), answer: z.string().nullable() }),
}).openapi('AnswerResult', { description: 'Whether the answer counted, and the ask’s status after it.' })

const id = z.string().min(1).max(40).openapi({ description: 'The ask’s id (`ask_…`).', example: 'ask_3fJ9qLm2Xw0a' })
const wait = z.coerce.number().int().min(0).max(LIMITS.maxWait).default(0).openapi({ description: `Hold the answer up to this many seconds (0–${LIMITS.maxWait}) until the ask is final; it then answers at once. Re-call while \`status\` is still \`open\`.`, example: 25 })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({ content: { [HAL_JSON]: { schema } }, description })

export const routes = {
  create: createRoute({
    method: 'post', path: PATH, operationId: 'createAsk', tags: [TAG], summary: 'Send an ask (and optionally wait for the answer)',
    description: 'Sends a message, notification, approval or question to destinations (ids or `tag:<tag>`). The first final answer from any of them answers it and retracts it everywhere else. With `?wait=` it holds up to 30 s for that answer: one call to ask and wait; still `open` after it means no answer yet, so wait on `GET /api/asks/{id}?wait=30`. Answers 201 with its address in `Location`. Limited to 60 per hour per API key.',
    request: { query: z.object({ wait }), body: { required: true, content: { 'application/json': { schema: AskInputSchema } } } },
    responses: { 201: ok('The ask, answered if it was within `wait`.', AskSchema), ...problemResponses(400, 401, 422, 429) },
  }),
  list: createRoute({
    method: 'get', path: PATH, operationId: 'listAsks', tags: [TAG], summary: 'Asks',
    description: 'Recent asks from every sender, the newest first, each with its status, answer and deliveries. `count` is the size of this page: raise `limit` to see more. Unacknowledged notifications and messages count as `open` too: filter by `kind` to see only pending decisions.',
    request: {
      query: z.object({
        status: z.enum(ASK_STATUSES).optional().openapi({ description: 'Only asks in this status.', example: 'open' }),
        kind: z.enum(ASK_KINDS).optional().openapi({ description: 'Only asks of this kind.', example: 'approval' }),
        updatedSince: z.string().datetime().optional().openapi({ description: 'Only asks created, finished or with a delivery changed after this instant (ISO 8601). Pass the previous answer’s `asOf` to poll for changes.', example: '2026-11-07T14:00:00.000Z' }),
        sender: z.string().max(80).optional().openapi({ description: 'Only asks sent with this API client name (each ask’s `sender`).', example: 'claude-code' }),
        limit: z.coerce.number().int().min(1).max(100).default(20).openapi({ description: 'At most this many (1–100, default 20).', example: 20 }),
      }),
    },
    responses: { 200: ok('Asks.', AskListSchema), ...problemResponses(400, 401) },
  }),
  get: createRoute({
    method: 'get', path: `${PATH}/{id}`, operationId: 'getAsk', tags: [TAG], summary: 'One ask (and optionally wait for its answer)',
    description: 'An ask with its status, answer, who answered and each delivery’s state. With `?wait=` it holds up to 30 s until the ask is final: the way to wait for an answer.',
    request: { params: z.object({ id }), query: z.object({ wait }) },
    responses: { 200: ok('The ask.', AskSchema), ...problemResponses(400, 401, 404) },
  }),
  cancel: createRoute({
    method: 'post', path: `${PATH}/{id}/cancel`, operationId: 'cancelAsk', tags: [TAG], summary: 'Cancel an open ask',
    description: 'Cancels an open ask: it is retracted from every destination (reason `cancelled`) and the callback fires. A 409 when it is already final.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The cancelled ask.', AskSchema), ...problemResponses(401, 404, 409) },
  }),
  answer: createRoute({
    method: 'post', path: ANSWER_PATH, operationId: 'answerDelivery', tags: [TAG], summary: 'Answer an ask as a webhook destination',
    description: 'How a webhook destination answers: POST to the `answerUrl` it was sent. Needs no API key; the token in the path is the credential (one per delivery). The first final answer from any destination wins; later ones answer `ignored`.',
    security: [],
    request: { params: z.object({ token: z.string().min(1).max(80).openapi({ description: 'From the `answerUrl` in the webhook payload.', example: 'dlt_Zk1…' }) }), body: { required: true, content: { 'application/json': { schema: AnswerInputSchema } } } },
    responses: { 200: ok('Whether it counted.', AnswerResultSchema), ...problemResponses(400, 404, 422) },
  }),
}
