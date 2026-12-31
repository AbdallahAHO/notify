/** The pairing approval as an MCP tool: the owner's agent enters the code a device shows. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { PATH } from './routes.js'

export const pairingTools: McpTool[] = [
  mcpTool({
    name: 'approve_pairing', title: 'Approve a device pairing',
    cli: { name: 'pairing approve', examples: [{ run: 'pairing approve --code K7M-4QX --name "Desk Muma"', about: 'Approve the code shown on the device' }] },
    description: 'Enrolls a device that shows a pairing code (XXX-XXX) on its screen. Only when the owner gives you the code and asks: it adds a device that will receive asks.',
    input: z.object({
      code: z.string().describe('The code on the device screen, e.g. K7M-4QX.'),
      name: z.string().describe('What to call the device, e.g. "Desk Muma".'),
      tags: z.array(z.string()).optional().describe('Tags for to: ["tag:<tag>"], e.g. ["desk"].'),
    }),
    annotations: { openWorldHint: false, idempotentHint: false },
    call: (body) => ({ method: 'POST', path: `${PATH}/approve`, body }),
    summarize: (row: { id: string; name: string; tags: string[] }) => `Paired: ${row.name} · ${row.id}${row.tags.length ? ` · tags ${row.tags.join(', ')}` : ''}. The device collects its token on its next poll and connects.`,
  }),
]
