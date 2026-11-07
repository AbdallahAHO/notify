---
name: notify
description: Use when you need the owner's decision or attention outside the chat — ask a yes/no or multiple-choice question, get an approval before a risky step (deploy, merge, delete, spend), or tell them something they should see now — on their desk devices and webhooks, and wait for the answer. The Notify API at {{origin}}.
---

# Notify

You reach the owner through Notify: an API at `{{origin}}` and the same calls as MCP tools at `{{origin}}/mcp`. Use
the MCP tools when connected; otherwise call the API with your key (`Authorization: Bearer $NOTIFY_API_KEY`):

```bash
curl -fsS -H "Authorization: Bearer $NOTIFY_API_KEY" "{{origin}}/api/destinations" | jq '._embedded.destinations[] | {id, name, tags, online}'
```

## Pick the playbook

| You want to… | Playbook |
|---|---|
| get a decision (approve, yes/no, pick one) and act on it | [ask-and-wait](references/ask-and-wait.md) |
| tell the owner something without needing an answer | [notify-the-owner](references/notify-the-owner.md) |
| pair a device showing a code, or enroll a webhook (only when the owner asks) | [enroll-a-destination](references/enroll-a-destination.md) |

## Rules

- `title` ≤ 40 characters, `body` ≤ 160, at most 4 `actions` of ≤ 12 characters. Say the decision in the title; put
  the context that changes the answer in the body.
- One ask per decision. If it is still `open`, wait on the same ask; never send it again.
- Act only on `status: "answered"` with an `answer` you offered. `expired`, `dismissed` or `cancelled` mean no
  decision: don't take the risky step, and tell the user so.
- Cancel an ask you no longer need (`POST /api/asks/{id}/cancel`), so it doesn't sit on the owner's screen.
