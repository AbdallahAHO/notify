/** The asks routes as MCP tools: thin calls an agent makes with the owner's credentials. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { LIMITS, PATH } from './routes.js'

type Ask = { id: string; kind: string; title: string; status: string; answer: string | null; answeredBy: string | null; secondsLeft: number; deliveries: { name: string; state: string }[] }
const line = (ask: Ask) => {
  const outcome = ask.status === 'answered' ? `ANSWERED "${ask.answer}"` : ask.status === 'open' ? `open, ${ask.secondsLeft}s left` : ask.status.toUpperCase()
  return `${ask.id} · ${ask.kind} "${ask.title}" · ${outcome} · ${ask.deliveries.map((delivery) => `${delivery.name}: ${delivery.state}`).join(', ')}`
}
const next = (ask: Ask) => (ask.status === 'open' && (ask.kind === 'approval' || ask.kind === 'question') ? `\nStill open: call get_ask with id ${ask.id} and wait ${LIMITS.maxWait} to keep waiting.` : '')
const id = z.string().describe('The ask’s id (`ask_…`), from create_ask or list_asks.')
const wait = z.number().int().min(0).max(LIMITS.maxWait).optional().describe(`Seconds (0–${LIMITS.maxWait}) to hold for the answer before returning; repeat while status is open.`)

export const asksTools: McpTool[] = [
  mcpTool({
    name: 'create_ask', title: 'Ask the owner',
    cli: { name: 'ask create', examples: [{ run: 'ask create --to tag:desk --kind approval --title "Continue?"', about: 'Ask the desk devices for approval' }] },
    description: `Sends a message, notification, approval or question to the owner's devices/webhooks and, with wait, waits for the answer. Get \`to\` from list_destinations (an id, or tag:<tag>). Limits: title ${LIMITS.title}, body ${LIMITS.body}, up to ${LIMITS.actions} actions of ${LIMITS.action} chars.`,
    input: z.object({
      to: z.array(z.string()).min(1).describe('Destination ids (dst_…) and/or tag:<tag>.'),
      kind: z.enum(['message', 'notification', 'approval', 'question']).describe('question needs actions; approval defaults to Approve/Deny; message and notification take none.'),
      title: z.string().max(LIMITS.title).describe(`At most ${LIMITS.title} chars, ASCII shows best.`),
      body: z.string().max(LIMITS.body).optional().describe(`At most ${LIMITS.body} chars.`),
      actions: z.array(z.string().max(LIMITS.action)).max(LIMITS.actions).optional().describe('Button labels; the answer is the label chosen.'),
      ttl: z.number().int().min(10).max(LIMITS.maxTtl).optional().describe(`Seconds until it expires unanswered (default ${LIMITS.defaultTtl}).`),
      callbackUrl: z.string().optional().describe('POSTed the final status, signed.'),
      wait,
    }),
    annotations: { openWorldHint: true, idempotentHint: false },
    call: ({ wait, ...body }) => ({ method: 'POST', path: PATH, query: { wait }, body }),
    summarize: (ask: Ask) => `${line(ask)}${next(ask)}`,
  }),
  mcpTool({
    name: 'get_ask', title: 'One ask', description: 'An ask’s status, answer and each delivery’s state. With wait, holds until it is answered (up to 30 s): use it to keep waiting after create_ask.',
    cli: { name: 'ask view', examples: [{ run: 'ask view ask_123 --wait 10', about: 'Wait up to ten seconds for an answer' }] },
    input: z.object({ id, wait }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    call: ({ id, wait }) => ({ path: `${PATH}/${encodeURIComponent(id)}`, query: { wait } }),
    summarize: (ask: Ask) => `${line(ask)}${next(ask)}`,
  }),
  mcpTool({
    name: 'list_asks', title: 'Recent asks', description: 'Recent asks from every sender, newest first, with status and answer. Unacknowledged notifications count as open: filter by kind for pending decisions.',
    cli: { name: 'ask list', examples: [{ run: 'ask list --status open', about: 'List unanswered asks' }] },
    input: z.object({ status: z.enum(['open', 'answered', 'dismissed', 'cancelled', 'expired']).optional().describe('Only this status.'), kind: z.enum(['message', 'notification', 'approval', 'question']).optional().describe('Only this kind.'), sender: z.string().optional().describe('Only asks sent by this API client name.'), limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 20).') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    call: (args) => ({ path: PATH, query: args }),
    summarize: (json: { _embedded: { asks: Ask[] } }) => json._embedded.asks.map(line).join('\n') || 'No asks.',
  }),
  mcpTool({
    name: 'cancel_ask', title: 'Cancel an ask', description: 'Cancels an open ask and retracts it from every device and webhook. Fails if it is already answered, cancelled or expired.',
    cli: { name: 'ask cancel', examples: [{ run: 'ask cancel ask_123', about: 'Retract an open ask' }] },
    input: z.object({ id }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    call: ({ id }) => ({ method: 'POST', path: `${PATH}/${encodeURIComponent(id)}/cancel` }),
    summarize: (ask: Ask) => `Cancelled: ${line(ask)}`,
  }),
]
