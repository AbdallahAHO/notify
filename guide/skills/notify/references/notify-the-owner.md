# Notify the owner

Tell the owner something they should see now (a build finished, a job failed) without waiting for an answer.

## Steps

1. `GET /api/destinations` and pick `to` (a tag, or ids).
2. `POST /api/asks` (no `wait`), `kind: "notification"` (they acknowledge it) or `message` (they dismiss it):

   ```json
   {"to":["tag:desk"],"kind":"notification","title":"Nightly backup failed","body":"r2 sync: 403 on aaho-backups","ttl":3600}
   ```

3. Done when the answer is `201` with an `id`. It shows until they dismiss it or `ttl` passes; you don't need to check
   back. To know when they saw it, read `GET /api/asks/{id}`: `deliveries[].state` becomes `seen`, and the ask
   `dismissed` once they clear it.

## Judgement

- Don't notify for things the user is watching you do. One notification per event; repeat only if the first expired
  unseen and it still matters.
- Notifications take no `actions`. If you need a reply, use [ask-and-wait](ask-and-wait.md).
