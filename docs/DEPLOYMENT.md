# Cloudflare deployment

Deployed with explicit owner approval on **15 November 2026**:

- **URL:** https://ripple-messenger.zalochkheidze.workers.dev
- **Plan:** Workers Free, verified through the account settings API before and after deployment.
- **Worker:** `ripple-messenger`
- **D1 database:** `ripple-data` (`c1066862-16e2-4836-9b3e-6595e43a38cf`), in EEUR, with all five migrations applied.
- **Durable Objects:** SQLite-backed `ApiSession` and `UserInbox`.
- **Current version:** `0bbde107-29ab-475e-8809-9b615a66ad6b` (calling release, 16 November 2026).

The live browser verification passed real Gmail delivery to sender-owned test aliases, registration/code verification, resuming verification after refresh, HTTPS/CSP, secure cookie sessions, two-user real-time delivery, reactions, replies, editing, unsending, and authenticated attachments. Temporary verification accounts and their data were removed afterward. The local sample accounts were not uploaded. No paid plan, R2 subscription, custom domain, or DNS changes were enabled.

Migration `0004_email_verification.sql` adds pending challenges and an email verification timestamp without changing existing user IDs or message history. A private pre-migration export was saved under ignored `data/`. Existing users verify at their next password sign-in; existing sessions continue working. `SMTP_PASSWORD` was uploaded as a Cloudflare secret and the temporary local credential files were removed after delivery validation. Local/backend tests cover five-attempt limits, expiry, resend replacement, replay/concurrency, failed delivery, existing users, production capture protection, and emailed password recovery.

The helper remains locked by default. Future publishing commands should be used only for an owner-authorized release.

## Calling release

Voice/video calls, four-person group rooms, native screen/tab sharing with browser-provided audio, device switching, ringing, call history, and minimized calls were deployed on 16 November 2026. Migration `0005_calls.sql` adds the room, participant, transient signal, and history structures without altering existing messages. A private pre-migration export is in ignored `data/pre-calls-backup.sql`.

The live browser suite used three freshly registered, genuinely email-verified sender-owned aliases. It passed two-way RTP/playback, voice-to-video switching with decoded remote frames, native tab sharing, minimized messaging, a signaling interruption/recovery, decline/completion history, and a three-party call that continued after its initiator left. The local Cloudflare runtime passed the same calling suite, the existing messaging/CSP browser test, and the backend smoke test. Backend tests: 27 passing; existing CPython browser tests: 7 passing. These automated checks use synthetic media devices and separate browser contexts, not multiple physical WANs or every browser/device combination.

No paid Realtime TURN/SFU product or media subscription was enabled. **Direct WebRTC cannot connect through every NAT/firewall.** See [calling architecture, controls, testing, and the strict $0 limits](CALLING.md). The account remained Workers Free before and after release. Use `scripts/cleanup-call-tests.mjs` to generate an exact-identity cleanup file for the three production test actors; remove their private local credentials after successful cleanup.

## Local runtime verification

```powershell
npm ci
npm --prefix frontend ci
uv sync --project backend
npm run cf:build
Push-Location backend
uv run pywrangler sync
Pop-Location
npm run cf:migrate:local
npm run cf:local
```

The API, frontend, and sockets are at `http://127.0.0.1:8787`. All bindings shown by Wrangler must say **local**. Neither configuration has `remote: true`. The placeholder database UUID intentionally identifies local storage only. In another terminal, run `npm run cf:test`.

`cf:build` exports Next.js with a same-origin API base, stages only an allowlist of backend source files, and generates CSP hashes/security headers. `pywrangler sync` installs compatible Pyodide packages into ignored local directories using `backend/pylock.toml`. The project supplies an up-to-date uv in its development environment rather than changing the user's global uv installation.

Only the source allowlist in `scripts/prepare-worker.mjs` enters the Worker module directory. Demo data, tests, local databases, virtual environments, `.env`, and secrets do not enter it. `backend/.worker`, `backend/python_modules`, and build output are generated and ignored.

A dry-run bundle can be checked without publishing:

```powershell
node scripts/prepare-worker.mjs
npx wrangler deploy --dry-run --config backend/wrangler.jsonc --env= --outdir backend/.worker-dist
```

The deployed bundle is about 2.6 MiB gzip, including the Argon2id package. Recheck after changing dependencies. A local dry-run does not upload the application or create production resources.

## Authorized deployment or a new installation

1. Use an existing **Workers Free** account. Do not enable a paid plan, R2 subscription, paid email, or Containers. A `workers.dev` address avoids registering a domain.
2. Authenticate Wrangler interactively, create a D1 database named `ripple-data`, and copy its actual UUID into the top-level `d1_databases` entry of `backend/wrangler.jsonc`. Do not copy production IDs into the `local` environment.
3. Set top-level `vars.APP_ORIGIN` to the exact final HTTPS origin, without a trailing slash. Keep `COOKIE_SECURE=true` and `APP_ENV=production`.
4. Review the current quotas in `ARCHITECTURE.md`, especially the single D1 database's 500 MB limit. No R2, Redis, external database, or paid subscription is required.
5. Apply the numbered migrations to that D1 database with Wrangler's explicit `--remote` flag, only now that resource changes have been approved. Do not seed production demo accounts.
6. Set `RIPPLE_ALLOW_DEPLOY=yes` and run `npm run deploy`. The helper refuses placeholder database IDs, example origins, non-HTTPS origins, or insecure cookies. It builds a same-origin frontend, synchronizes Python packages, and then invokes the actual publish command.
7. Test new accounts, recovery keys, two-user sockets, file authorization, group removal, and secure cookie behavior over HTTPS. Observe CPU, memory, DO duration/requests, and D1 row/size usage. Local tests cannot certify production capacity.
8. Keep a database backup/export and a rollback procedure before subsequent migrations. Never place Cloudflare tokens, SMTP passwords, or recovery keys in committed files. Set `SMTP_PASSWORD` with `wrangler secret put` or a private, ignored bulk JSON file. Production uses the configured Gmail sender with TLS on port 465; `MAIL_MODE=smtp`. The `local` environment uses `MAIL_MODE=capture` and needs no credentials.

The production account ID, D1 ID, and public origin are configured in `backend/wrangler.jsonc`. They are resource identifiers, not credentials. OAuth credentials remain in Wrangler's local credential store. The `local` environment retains a separate placeholder database UUID. The deployment helper is not called by `dev`, `build`, any test, or any local migration.

## Live verification

`node scripts/verify-live.mjs` verifies the configured production origin with two randomly credentialed temporary accounts. Set `RIPPLE_VERIFY_SECRET_FILE` to an ignored private JSON file containing `SMTP_PASSWORD` for the configured sender. The test sends only to unique plus aliases of that sender, reads only those verification messages over read-only Gmail IMAP, and enters the real codes through the browser. It checks that pending registrations have no session, verifies refresh recovery and secure cookies, then exercises two-user live messaging and attachments. It never bypasses verification or emails invented domains. Do not run this test against a sender account you do not control.

The test produces `data/live-verification-cleanup.sql`, restricted to its exact generated emails and account/conversation IDs. Run that file against this D1 database to remove only the generated test data. Remove the private local secret JSON after validation; the deployed Worker retains its encrypted secret. Do not import local demo accounts into production.

## Maintenance

For CPython/SQLite, stop writes or take a consistent SQLite backup before significant maintenance:

```powershell
uv run --project backend python -m backend.maintenance
```

This deletes expired sessions/recovery links/rate buckets and old unattached uploads. It does not delete conversations, delivered files, or durable message events. On D1, the same bounded SQL is documented in that module and can be run through approved administrative migrations/commands. No automatic production cron has been enabled.
