# Architecture and free-tier research

Researched against official documentation on **15 November 2026**. Quotas and runtime support can change; verify these sources again before a real deployment. Local validation is not a production load test.

## Chosen design

```text
Next.js static export ── Workers Static Assets (same origin)
        │
        ├─ /api/* ── thin Python Worker ── ApiSession Durable Object
        │                                  └─ real FastAPI ASGI app ── D1
        │                                                            │
        └─ /ws ── authenticated upgrade ── UserInbox Durable Object ◀──┘
                                          hibernating sockets
```

FastAPI remains the actual backend: models, authentication, authorization, SQL, files, and every business mutation are Python/FastAPI code. The Worker adapter does routing and the Durable Objects provide execution and WebSocket transport. The local CPython path runs that same app under Uvicorn with SQLite.

Cloudflare officially supports [FastAPI in Python Workers](https://developers.cloudflare.com/workers/languages/python/packages/fastapi/) through its ASGI bridge. Its [current ASGI implementation](https://github.com/cloudflare/workers-py/blob/main/packages/runtime-sdk/src/workers/asgi.py) has WebSocket support, but an indefinitely running ASGI socket loop is not the hibernation model. Production therefore uses [Durable Object hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), preserving connections without a permanently executing Python loop.

Ordinary Free Workers have a **10 ms CPU** budget. FastAPI, multipart decoding, and password operations should not be assumed to fit that budget. The outer Worker delegates API work to a Durable Object per hashed session (anonymous clients are grouped by IP). [Durable Objects allow 30 seconds CPU per invocation by default](https://developers.cloudflare.com/durable-objects/platform/limits/). This adds a metered DO invocation per API call; it avoids a single global actor and keeps heavy Python work out of the thin router. Each inbox is named by authenticated user ID and serves all that user's devices. Both classes use SQLite-backed migrations, which are available on the Free plan.

The app needs no server-rendered Next.js behavior. [Static export](https://nextjs.org/docs/app/guides/static-exports) preserves Next.js routing/build tooling and produces a frontend served directly as assets. [Pages static hosting](https://developers.cloudflare.com/pages/framework-guides/nextjs/deploy-a-static-nextjs-site/) is compatible, but using Worker assets keeps cookies, files, API requests, and WebSockets on one origin with fewer moving parts. OpenNext/SSR is unnecessary here.

## Reliability

Calling uses the same authenticated API and per-user inbox sockets for signaling, with bounded D1 rooms and ephemeral signal replay. Media goes directly between browsers. Group calls are capped at four people; no billing-enabled TURN or SFU service is configured. See [calling architecture and connectivity limitations](CALLING.md) for the full protocol, browser controls, tests, and $0 boundary.

1. A message has a client-generated UUID. A unique `(sender_id, client_id)` constraint turns retries into the same logical message.
2. A mutation and its per-user event records commit in one SQLite/D1 batch transaction. Fanout happens after commit. Transport failure never rolls back a committed message.
3. Socket messages wake the client to drain `/api/events?after=cursor`. The cursor advances only after snapshots have been applied. Pages are ordered by monotonically increasing event/message IDs; duplicate hints are harmless.
4. Reconnection uses exponential backoff with jitter. The client also detects an unresponsive socket. A 25-second application heartbeat rechecks the session and refreshes presence. Its socket reply contains the latest event cursor; an HTTP replay is requested only when the cursor has advanced, avoiding empty event polling.
5. An initial snapshot captures the event cursor before reading conversations, so concurrent writes are replayed safely. The socket requests a replay immediately after opening, closing the snapshot/subscribe race.
6. Pending sends live in separate atomic IndexedDB records, shared by tabs and scoped to a user. Concurrent tab retries remain safe through server idempotency. Terminal validation errors remain visible with retry feedback.
7. Edits require the last observed version. Receipts move forward with SQL `max`; reactions are unique per user/message. Deleted-for-me history is tracked separately from the original message.

Message pages bulk-load reactions, attachments, and reply previews. Inbox snapshots bulk-load participants, latest messages, unread counts, and block state; they avoid a query for every conversation/message. History is keyset-paginated by ID, with stable prepend scrolling. Search patterns are bounded to D1's documented byte limit.

## Storage choice

D1 holds users, hashed sessions, memberships, messages, reactions, hidden rows, durable events, recovery material, and attachment metadata. Private attachment bytes are base64-encoded in 64 KiB chunks. Membership and current visible message references are checked on every download/forward; an old grant cannot resurrect an unsent file. Range requests support media playback.

[R2](https://developers.cloudflare.com/r2/pricing/) is the natural future object store: its Standard tier includes 10 GB-month, 1 million Class A operations, and 10 million Class B operations, with no direct egress charge. However, [R2 onboarding requires adding an R2 subscription through checkout](https://developers.cloudflare.com/r2/get-started/). It is not enabled or required by this no-card build. D1 attachments deliberately trade capacity and encoding overhead for a setup that needs no billing subscription. There is no R2 adapter pretending to be configured.

## Relevant free quotas

| Service         | Published Free allowance / limit                                         | Consequence                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workers         | 100,000 requests/day; 10 ms CPU; 128 MB memory; 50 subrequests           | Serve assets directly; route API CPU into DOs; keep fanout bounded.                                                                                      |
| Durable Objects | SQLite-backed classes; 100,000 requests/day; 13,000 GB-s/day             | API calls, fanout RPCs, and heartbeats consume quota. Hibernation avoids charging duration while sockets are idle.                                       |
| D1              | 5 million rows read/day; 100,000 rows written/day; 5 GB/account          | Index membership/history, batch writes, avoid polling.                                                                                                   |
| D1 database     | 500 MB per database on Free; 100 parameters/query; 50 queries/invocation | This project uses one database, not the whole 5 GB account allowance. Inbox/history windows respect bind limits. A batch counts as one query invocation. |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

The thin router still needs production CPU/startup/memory observation after deployment is explicitly approved. The local smoke test proves runtime compatibility, not edge quotas under real load. Free limits reject work once exhausted. Nothing in the repository enables a paid plan or claims unlimited traffic.

A small always-open client generates about 3,456 heartbeats/day and presence timestamp writes. Messages add recipient event rows, receipts, reactions, and index writes. Large contact graphs increase presence/fanout costs. Daily budgets can be exhausted well before the nominal message count reaches 100,000. Keep deployments small; inspect usage before expanding.

## Security and operational boundaries

- Passwords use Argon2id with 19 MiB memory, two passes, one lane, and independent random salts. This follows the [OWASP minimum Argon2id configuration](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and uses the [Pyodide-supported argon2-cffi package](https://pyodide.org/en/stable/usage/packages-in-pyodide.html). The single lane is compatible with the Wasm runtime; hashing executes within the API Durable Object's CPU budget. Existing local demo PBKDF2 hashes remain readable on CPython. No legacy password hashes were uploaded to production. Session/recovery tokens are random 256-bit values, stored only as SHA-256 hashes.
- Cookies are HTTP-only and SameSite=Lax, with Secure required in production. Mutating browser requests and WebSocket upgrades validate the exact origin. Server-side session revocation is checked on API calls and socket heartbeats.
- SQL uses bound parameters. Membership gates messages, searches, files, receipts, group changes, and forwarding. Only senders can edit or unsend. Group administration is role-checked.
- Uploads and request bodies are bounded, dangerous content types become downloads, and media responses have nosniff and a sandbox CSP. Production static pages use hashed inline scripts, no external fonts, frame restrictions, and secure headers.
- Recovery keys work without external services. SMTP is optional on CPython. Browser notification permission and microphone permission remain controlled by the browser.
- Email ownership is verified before new users or sessions are created. Pending challenges store an Argon2id password hash and a ticket-bound code digest, expire in 10 minutes, and cap guesses at five per code. Atomic claims prevent replay/concurrent account creation. Resends rotate codes after 60 seconds, up to five sends per challenge. IP and recipient limits plus global budgets (40/hour and 200/day across verification/recovery) constrain mail abuse. Gmail SMTP uses TLS on port 465 via Cloudflare TCP sockets; its app password is an encrypted Worker secret. Development mail capture is forbidden in production. Gmail delivery remains subject to Gmail account limits and spam filtering.
- Messages are readable by the application server; there is no end-to-end encryption, content moderation service, file malware scanner, mobile background push, or third-party GIF catalog. Browser recording needs a supported browser and HTTPS/localhost.
- Local drafts and pending messages reside in browser storage. Shared-device users should sign out and clear site data when appropriate.
- Expired sessions/rate buckets and orphan attachments need periodic maintenance; `backend/maintenance.py` provides a local cleanup command. Durable message events are retained rather than silently dropping recovery history. Database backups and quota monitoring remain operational responsibilities.

## Production verification

The application was deployed and verified on 15 November 2026. Cloudflare's account settings API reported `free_tier: true` before and after deployment. Live HTTPS/CSP, secure sessions, two-user WebSockets, reactions, replies, editing, unsending, and private attachments passed verification.

Live testing caught a production-only [100,000-iteration PBKDF2 ceiling](https://github.com/cloudflare/workerd/issues/1346) that the local emulator did not enforce. Switching to Argon2id fixed registration while retaining a standard, memory-hard password hash. The updated native/Wasm implementation passed backend tests, the local Worker smoke test, and the live browser checks. See the deployment guide for the current URL and version.
