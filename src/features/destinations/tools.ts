/** The destinations routes as MCP tools: reading them only. Enrolling and revoking stay HTTP-only (they mint secrets). */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { PATH } from './routes.js'

type Card = { id: string; kind: string; name: string; tags: string[]; online: boolean | null; lastSeenAt: string | null; revokedAt: string | null }
const line = (row: Card) =>
  [`${row.name} · ${row.id} · ${row.kind}`, row.tags.length ? `tags ${row.tags.join(', ')}` : 'no tags', row.kind === 'device' ? (row.online ? 'online' : `offline${row.lastSeenAt ? ` (last seen ${row.lastSeenAt})` : ''}`) : null, row.revokedAt ? `REVOKED ${row.revokedAt}` : null]
    .filter(Boolean).join(' · ')

export const destinationsTools: McpTool[] = [
  mcpTool({
    name: 'list_destinations', title: 'Destinations',
    cli: { name: 'destination list', examples: [{ run: 'destination list --kind device', about: 'List paired devices' }] },
    description: 'Every active destination (devices and webhooks) with its id, tags and whether a device is online. Call it first to choose `to` for create_ask: an id, or `tag:<tag>` for all carrying a tag.',
    input: z.object({
      kind: z.enum(['device', 'webhook']).optional().describe('Only this kind.'),
      tag: z.string().optional().describe('Only those carrying this tag.'),
      online: z.enum(['true', 'false']).optional().describe('Only devices connected now (true) or not (false).'),
      limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 50).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    call: (args) => ({ path: PATH, query: args }),
    summarize: (json: { _embedded: { destinations: Card[] } }) => json._embedded.destinations.map(line).join('\n') || 'No destinations enrolled yet: the owner enrolls them with POST /api/destinations.',
  }),
  mcpTool({
    name: 'get_destination', title: 'One destination', description: 'One destination: kind, tags, whether a device is online now, when it was last seen.',
    cli: { name: 'destination view', examples: [{ run: 'destination view dst_123', about: 'Check a device' }] },
    input: z.object({ id: z.string().describe('The destination’s id (`dst_…`), from list_destinations.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    call: ({ id }) => ({ path: `${PATH}/${encodeURIComponent(id)}` }),
    summarize: (row: Card) => line(row),
  }),
]
