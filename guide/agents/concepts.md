# Concepts

## Asks

An **ask** is one thing you want the owner to see or decide:

| `kind` | Buttons | Finished by |
|---|---|---|
| `message` | none | `dismissed` |
| `notification` | none (acknowledge) | `dismissed` |
| `approval` | `["Approve","Deny"]` unless you give others | `answered` with the label |
| `question` | 1–4 `actions` you give | `answered` with the label |

Its `status` is `open` until exactly one of: the first final answer from any destination (`answered`, or
`dismissed`), a cancel (`cancelled`), or its `ttl` running out (`expired`, default 600 s, at most 86400). A final
status never changes again. A `message` or `notification` stays `open` until the owner clears it, so to count
pending decisions list `?status=open&kind=approval` (and `kind=question`). `GET /api/asks` shows every sender's
asks; `sender` filters to one API client. To follow changes, pass the list's `asOf` back as `updatedSince`. `answer` is the chosen label exactly as you sent it; `answeredBy` is the destination id.

## Destinations

Where asks go. Each has an id (`dst_…`), a `name`, `tags`, and a `kind`:

- `device`: an ESP32 with a small screen and buttons, holding a WebSocket to this service. `online` says whether it
  is connected now, `lastSeenAt` when it last was. An offline device gets its asks when it reconnects, if they
  haven't expired or been answered elsewhere by then.
- `webhook`: a URL (n8n, a script, a bot) that each ask is POSTed to; it answers by POSTing back.

`to: ["tag:desk"]` reaches every active destination tagged `desk`; ids and tags mix. A revoked destination
(`revokedAt` set) gets nothing.

## Deliveries and fan-out

An ask has one **delivery** per destination it reached, each with a `state`:

`queued → delivered → seen → answered | dismissed | retracted | expired | failed`

- `queued`: written, not yet confirmed by the device (it may be offline).
- `delivered`: the device has it (or the webhook answered 2xx); `seen`: it was on screen.
- `retracted`: withdrawn because another destination answered first, or the ask was cancelled.
- `failed`: a webhook answered non-2xx twice.

**The first final answer wins.** When one destination answers or dismisses, the ask is finished and every other
delivery is retracted at once: devices take it off screen, webhooks get a `retract` POST. Any answer arriving later is
ignored (`result: "ignored"`) and doesn't change the ask.

## Waiting for an answer

`?wait=N` (0–30 seconds) on `POST /api/asks` and `GET /api/asks/{id}` holds the response until the ask is final or
`N` seconds pass, then answers with the ask as it is. People take minutes: keep calling
`GET /api/asks/{id}?wait=30` while `status` is `open`. Each call returns as soon as the answer lands, so this costs
nothing extra. A deadline needs no timer of your own: set `ttl` to it. When it passes the ask is `expired` and leaves every
screen by itself (devices drop it at its ttl; one that was offline gets a `retract` when it reconnects); cancel only
when you need it gone sooner. Stop when the status is final; `secondsLeft` says how long the ask still has (the `ttl` you sent is the total).

Real example, a deploy gate:

```bash
curl -fsS -X POST "{{origin}}/api/asks?wait=30" -H "Authorization: Bearer $NOTIFY_API_KEY" -H 'content-type: application/json' \
  -d '{"to":["tag:desk"],"kind":"approval","title":"Deploy reelandsheet?","body":"main 3 ahead of prod","ttl":900}' \
  | jq '{id, status, answer}'
```

## Callbacks

Give `callbackUrl` and, when the ask becomes final (any of the four), it is POSTed:

```json
{"id":"ask_3fJ9qLm2Xw0a","status":"answered","answer":"Approve","answeredBy":"dst_Xq3v9KpL2mAa"}
```

with `X-Notify-Signature: sha256=<hex HMAC-SHA256 of the raw body>` keyed by the service's callback key (the owner
has it). One retry on a non-2xx. Expiry is noticed when the ask is next read or a device reconnects, so an `expired`
callback can come late; don't rely on it as a timer.

## How a webhook destination works

Each new ask is POSTed to the webhook's URL as JSON, signed `X-Notify-Signature: sha256=<hex HMAC of the body>` with
the secret shown once when it was enrolled:

```json
{"event":"notify","cmd":"notify","v":1,"id":"ask_3fJ9qLm2Xw0a","kind":"question","title":"Deploy reelandsheet?","body":"3 commits behind","actions":["Yes","No"],"ttl":600,"expiresAt":"2026-11-07T14:12:10.000Z","answerUrl":"{{origin}}/api/deliveries/dlt_…/answer"}
```

To answer, POST to `answerUrl` (no API key: the token in it is the credential, one per delivery):
`{"answer":"Yes"}`, or `{"state":"dismissed"}` for a message or notification. If it was answered elsewhere first,
the webhook gets `{"event":"retract","id":"ask_…","reason":"answered"}` (also `cancelled`, `expired`), signed the
same way. Verify the signature before trusting either.

## How a device works

A device connects to `wss://<host>/api/devices/connect` with its token and receives `notify` and `retract` frames;
it acks `delivered`, `seen`, then `answered` with the label or `dismissed`. Agents never talk to devices directly;
the frames are in the repo's `docs/device-protocol.md`, and the device token is shown once when the owner enrolls it.
