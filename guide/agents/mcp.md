# MCP and A2A

Notify as {{mcp.count}} MCP tools (spec 2026-07-28). Each tool is one call to an API route with your own key, so
limits, errors and fan-out are the API's.

## Connect

```json
{ "mcpServers": { "notify": { "type": "http", "url": "{{origin}}/mcp", "headers": { "Authorization": "Bearer ${NOTIFY_API_KEY}" } } } }
```

The usual order: `list_destinations` → `create_ask` with `wait: 30` → while it is still open, `get_ask` with
`wait: 30`. Each tool answers with one line per ask (id, status, the answer, each delivery's state), then the route's
JSON as `structuredContent`. Errors come back as tool results with `isError: true` and the problem's code and detail.
Enrolling and revoking destinations is HTTP-only (it mints secrets the owner must place by hand).

## Tools

{{mcp.tools}}

## A2A

`create_ask` as an A2A 1.0 skill: the card is at `{{origin}}/.well-known/agent-card.json`, the JSON-RPC endpoint at
`{{origin}}/a2a` (header `A2A-Version: 1.0`, same key). A text part fills only `title`, and an ask needs `to` and
`kind` too, so send the arguments as a `data` part:

```json
{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"m1","role":"ROLE_USER","parts":[{"data":{"to":["tag:desk"],"kind":"approval","title":"Deploy reelandsheet?","wait":30}}]}}}
```

The task completes with the ask (answered, or still open after the wait: then poll `get_ask` over MCP or HTTP).
