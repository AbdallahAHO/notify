# Enroll a destination

Add a device or a webhook as a place asks can go: only when the owner asks you to, since it mints a credential.

## A device, over Wi-Fi (pairing: no cable, no token to copy)

The device is online, knows this service's URL, and shows a code like `K7M-4QX` on its screen.

1. Get the code and a name from the owner ("Desk Muma", tags like `desk`).
2. `POST /api/devices/pair/approve` with `{"code":"K7M-4QX","name":"Desk Muma","tags":["desk"]}`
   (`approve_pairing` over MCP). Case and the dash don't matter. A 404 means the code is wrong, used, or older than
   10 minutes: have the device start pairing again.
3. Done when `GET /api/destinations/{id}` shows `online: true`: within a few seconds the device collects its token
   (it never passes through you) and connects.

## A device, by hand (USB)

1. `POST /api/destinations` with `{"kind":"device","name":"Desk Muma","tags":["desk"]}`.
2. The answer's `token` (`dtk_…`) is shown **once**. Write it to the device over USB (NVS namespace `secrets`, key
   `notifytok`) or hand it to the owner. Don't print it in logs or commit it.
3. Done when `GET /api/destinations/{id}` shows `online: true` after the device connects to
   `wss://<host>/api/devices/connect` with `Authorization: Bearer <token>` (LAN dev: `ws://<mac-ip>:8787/…`).

## A webhook

1. `POST /api/destinations` with `{"kind":"webhook","name":"n8n approvals","tags":["n8n"],"url":"https://n8n.example.com/webhook/notify"}`.
2. The answer's `secret` (`whsec_…`) is shown **once**: store it where the webhook can verify
   `X-Notify-Signature: sha256=<hex HMAC-SHA256 of the raw body>`.
3. The webhook answers an ask by POSTing `{"answer":"<label>"}` (or `{"state":"dismissed"}`) to the payload's
   `answerUrl`; no key needed. Done when a test ask to it shows the delivery `delivered`.

## Changing or removing

`PATCH /api/destinations/{id}` renames or retags. `DELETE /api/destinations/{id}` revokes for good: the token stops
working, a connected device is closed with code 4001 and stops reconnecting. A lost token means revoke and enroll
again; tokens and secrets can't be read back.
