# Ask and wait

Get one decision from the owner (approve a deploy, yes/no, pick one of up to 4) and act on the answer.

## Steps

1. **Pick `to`.** `GET /api/destinations` (`list_destinations`). Prefer a tag the owner uses for where they are
   (`tag:desk`); otherwise every `online` device id. Done when `to` matches at least one active destination.
2. **Write the ask.** `approval` for go/no-go (buttons Approve/Deny), `question` with your own `actions` for anything
   else. Title ≤ 40 chars and self-contained ("Deploy reelandsheet?", not "Proceed?"); body ≤ 160 with what the owner
   needs to decide ("3 commits: auth fix, deps, copy"). Set `ttl` to how long the answer stays useful (default 600 s).
3. **Send and wait:** `POST /api/asks?wait=30` (`create_ask` with `wait: 30`):

   ```json
   {"to":["tag:desk"],"kind":"question","title":"Which region first?","body":"Both pass tests","actions":["EU","US","Both"],"ttl":900}
   ```

4. **Keep waiting** while `status` is `open`: `GET /api/asks/{id}?wait=30` (`get_ask` with `wait: 30`). Each call
   returns the moment the answer lands. Done when `status` is not `open`.
5. **Act:** `answered` → do what `answer` says (it is one of your `actions`, exactly). `expired` / `dismissed` /
   `cancelled` → no decision: don't proceed; tell the user what you were waiting for.

## Judgement

- The user is talking to you right now: ask them in the chat instead. Notify is for when they are away from it.
- No device `online` and no webhook: the ask will wait in the queue until a device connects; say so, and use a longer
  `ttl` only if the decision can wait.
- If you learn the answer another way meanwhile, `POST /api/asks/{id}/cancel` (`cancel_ask`).
