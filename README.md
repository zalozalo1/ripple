# Ripple

A complete local messaging application with a Next.js frontend and a real FastAPI backend. The interface uses a warm paper palette, forest green accents, self-hosted fonts, responsive layouts, and light/dark themes.

**Live:** [ripple-messenger.zalochkheidze.workers.dev](https://ripple-messenger.zalochkheidze.workers.dev). Deployed on Cloudflare's verified Workers Free tier on 15 November 2026, using D1 and SQLite-backed Durable Objects. No paid subscription was enabled.

Create your account on the live site, enter the code emailed to you, and save its recovery key. Local demo accounts and their passwords are not present in production.

## Start locally

Requires Node.js 22+, npm, Python 3.13 or 3.14, and [uv](https://docs.astral.sh/uv/).

```powershell
npm ci
npm --prefix frontend ci
uv sync --project backend
npm run dev
```

Open **http://127.0.0.1:3000**. The FastAPI server runs at http://127.0.0.1:8000; its interactive API documentation is at `/docs`.

The development launcher creates sample accounts and persisted sample conversations in `data/ripple.db`. Click **Explore the local demo**, or sign in as `alex`, `jamie`, `sofia`, `oliver`, `mia`, or `leo`, with password **`Ripple-demo-2026!`**. Use separate browser profiles or an incognito window for different accounts; tabs in the same browser profile intentionally share a cookie session.

Set `$env:RIPPLE_DEMO='0'` before `npm run dev` to skip sample data. Demo seeding is forbidden when `APP_ENV=production` and is excluded from the Worker bundle. Existing user data is never reset by the launcher.

Optional settings: copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env.local`. Use the same hostname everywhere: `127.0.0.1` and `localhost` have different cookies and origins.

## Working features

- Email-verified registration, login/logout, hashed cookie sessions, logout across devices, one-time recovery keys, and Gmail recovery links on both CPython and Cloudflare.
- Private conversations and groups, user discovery, group names, admin participant controls, leaving groups, profile images, bio, privacy preferences, and blocking.
- Voice/video calls and screen sharing for two to four people, device controls, ringing/invitations, call history, and minimized calls while messaging. See [calling and its free-only network limits](docs/CALLING.md).
- Instant messages, optimistic sends, durable IndexedDB outbox, reconnect with backoff, event replay, deduplication, server ordering, sending/sent/delivered/seen states, typing, and online/last-active presence.
- Reactions with optimistic updates, replies with original-message navigation, versioned edits, deletion for yourself, unsending for everyone, and forwarding text and attachments.
- Private image/video/file/GIF/voice uploads, audio recording up to two minutes, emoji picker, drag/drop and paste, shared media, protected downloads, and HTTP range requests for playback.
- Conversation and history search, pinned/muted/archived/deleted conversations, paginated history, unread counts, notification sounds, and browser notifications after permission.
- Keyboard shortcuts: Ctrl/Cmd+K opens a conversation; Enter sends; Shift+Enter adds a line; Up in an empty composer edits your last message; Escape cancels a reply/edit; right-click or Shift+F10 opens message actions.

GIF sharing accepts GIF files from your device. There is no third-party GIF catalog or API key. Browser notifications arrive while Ripple is open, including background tabs; this is not offline Web Push. The app is not a PWA and does not open a fresh authenticated session while fully offline. Already-open sessions can queue messages, and pending sends survive refresh/reconnection.

## Recover an account

Registration shows a private recovery key once. Save it in a password manager. **Forgot password?** accepts the account email, saved key, and a new password. A successful recovery invalidates every session, consumes the key, and issues a replacement key. The server stores only its SHA-256 digest.

This works locally and on Cloudflare without email services or a credit card. If the key is lost, a server administrator can issue a 30-minute recovery link locally:

```powershell
uv run --project backend python -m backend.recovery account@example.com
```

Production sends verification codes and recovery links through Gmail using TLS on port 465. The app password is stored as a Cloudflare secret. Codes expire after 10 minutes, are single-use, and allow five attempts. Resends wait 60 seconds, replace the previous code, and are rate limited. Registration creates no user or session until verification succeeds. Existing accounts verify their email at their next password sign-in; existing sessions and message history are preserved.

Development defaults to `MAIL_MODE=capture`, which writes messages only into the local database. To get a local registration code, run `uv run --project backend python scripts/read-local-code.py your@example.com`; add `--cloudflare` for the local Worker. Production rejects capture mode. For real local delivery, configure `MAIL_MODE=smtp` and the SMTP variables privately. Never put the app password in source or public environment variables.

## Verify

With `npm run dev` running:

```powershell
npm test
npx playwright install chromium
npm run test:e2e
npm run typecheck
npm run build
```

Tests exercise authorization boundaries, idempotency, private attachments, reply/edit/unsend behavior, read receipts/privacy, blocked sends, group removal, recovery, pagination, two users over real WebSockets, two offline tabs, file sharing, and responsive layouts. Browser screenshots are in `docs/`.

## Cloudflare, entirely local

See [the deployment guide](docs/DEPLOYMENT.md) and [architecture and free-tier research](docs/ARCHITECTURE.md).

```powershell
npm run cf:build
# Resolve the Python/Wasm packages locally. The project includes its own current uv.
Push-Location backend
uv run pywrangler sync
Pop-Location
npm run cf:migrate:local
npm run cf:local
```

Open **http://127.0.0.1:8787**. This runs the production architecture locally with workerd, D1, two SQLite-backed Durable Object classes, the real FastAPI app, and the exported Next.js frontend. It starts with an empty local D1 database; register accounts normally. It does not use the CPython demo database.

In another terminal, `npm run cf:test` verifies the local Cloudflare backend, real WebSocket fanout, password hashing/verification, reactions, D1 persistence, and authenticated attachment downloads. The smoke test refuses non-loopback URLs. `npm run cf:test:browser` also verifies the exported frontend, registration, CSP, and two users chatting against the local Cloudflare runtime.

## Practical limits

The default no-card configuration caps files at **2 MiB**, uploaded storage at **100 MiB per account**, groups at **16 people**, and inbox snapshots at **100 recent conversations**. The application uses one D1 database, whose Free-plan database limit is currently **500 MB**, including attachment data and indexes. Base64 adds about one third to binary storage. These limits make small private deployments practical, not unlimited.

The CPython development hub is intentionally single-process. Do not run multiple Uvicorn workers with it. The Cloudflare path uses per-user Durable Objects for cross-instance delivery. This application provides authenticated server-readable messaging; it does not implement end-to-end encryption.

The production Worker, D1 schema, secure cookies, and same-origin HTTPS configuration are deployed. No custom domain, DNS changes, R2 subscription, or paid services were needed. `npm run deploy` remains locked unless `RIPPLE_ALLOW_DEPLOY=yes` is supplied for an authorized release. Deployment details and verification are in `docs/DEPLOYMENT.md`.
