# Voice, video, and screen sharing

Ripple supports direct and group WebRTC calls with up to **four participants**. Calls reuse the existing Next.js interface, FastAPI authorization, D1 database, and hibernating user-inbox Durable Objects. No media server, paid API, new hosting subscription, or third-party SDK is needed.

Use the phone or camera button in a conversation. Recipients can accept, answer a video invitation with voice only, or decline. The call controls mute/unmute the microphone, enable/disable video, share/stop a screen, choose devices, minimize, and hang up. A group call continues when its initiator leaves if at least two people remain. Other conversation members can join through the conversation's call buttons until the four-person limit is reached.

Screen sharing uses the browser's native source picker. Choose a tab, window, or screen and enable **Share audio** when offered. The app sends the microphone, camera, screen video, and shared audio independently, so screen sharing does not replace the camera or mute your voice. Stopping sharing in the browser also stops the shared tracks in Ripple. The minimized panel leaves the message composer accessible.

Incoming calls show an invitation and a soft ring. Browser notifications use the existing notification preference and permission. Browser autoplay policy can require an interaction before sound starts; an **Enable call audio** button appears when playback needs permission. Completed, declined, and missed calls appear in conversation history with a duration and a call-again action.

## The strict $0 boundary

The production account remains **Workers Free**. Calls use peer-to-peer media and Cloudflare's [free, unlimited STUN service](https://developers.cloudflare.com/realtime/turn/faq/), with a secondary Google STUN address. Media bandwidth travels between participants, not through Workers, D1, or the application's server. Participants' own internet/data-plan charges are outside the hosting budget.

**TURN and SFU services are disabled.** [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) includes 1,000 GB/month shared between TURN/SFU, followed by paid egress. This allowance is not a guaranteed $0 cap. Cloudflare's documented [spend management](https://developers.cloudflare.com/billing/manage/spend-management/) currently covers Workers and Durable Objects, not Realtime. No billing-enabled relay was provisioned, and there are no relay credentials or automatic paid fallback in the app.

Consequently, **a call cannot be guaranteed on every network**. Symmetric NAT, restrictive corporate firewalls, some mobile carrier networks, or blocked UDP can prevent a direct connection. ICE restart helps repair a changing route, but cannot replace TURN. The interface offers retry and reports connection trouble. Try another network when necessary. Supporting those networks reliably would require an independently provided relay with an enforceable free-only allowance; it must not be silently enabled as a metered service.

Other limits:

- Four-person mesh: each browser sends media separately to its other participants. Larger groups are intentionally rejected. CPU and upload requirements increase with participants and screen sharing.
- Cameras request 640×360 at 24 fps, with a maximum capture of 720p/30; screens request 15 fps. Browser WebRTC congestion control adapts actual encoding. These are practical defaults, not a quality SLA.
- Invitations ring for 45 seconds. An abandoned participant lease expires after 75 seconds, and rooms end after two hours. Network recovery within that window reuses the current call where possible; page reload closes the current media session.
- Calling requires HTTPS (or localhost) and browser media permission. Desktop Chrome/Edge provide the most complete capture/device controls. Mobile browsers and Safari may restrict screen capture, system audio, speaker selection, background operation, or simultaneous capture. Feature detection and explicit errors handle unavailable APIs.
- Keep Ripple open to receive calls. A suspended or closed browser cannot ring; this app does not implement background Web Push. Missed call history remains available on return.
- Free Workers, Durable Objects, and D1 quotas still apply to signaling, notifications, heartbeats, and history. Exceeding Free quotas rejects operations instead of creating overage charges. D1's daily write limit can be reached before nominal request limits during sustained group use. No monitoring system upgrades a plan.

## Security and connection handling

Authenticated, same-origin HTTP endpoints validate conversation membership, blocks, accepted participants, device IDs, and the target device for every signal. An invitation alone cannot send or read another participant's SDP/ICE. The server derives sender identity from the session, never from a client-supplied user ID. Cross-room busy locks, room uniqueness, and four-person capacity are enforced atomically in D1.

The existing user WebSocket carries signaling hints. SDP and batched trickle ICE are delivered from a separate, indexed D1 inbox for up to two minutes, with idempotent nonces and a sequence cursor. Accepted clients poll every five seconds to repair lost hints and renew their leases; idle clients do not add a polling loop. Ending a room removes its remaining signals; synchronization and the maintenance command delete expired rows. Without activity or maintenance, expired rows can remain stored but are not replayed. SDP/ICE are not put into chat history or application logs. Active clients recheck membership and block state during synchronization, stopping media if access is revoked.

The browser uses a deterministic initial offerer, followed by [perfect negotiation](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation) for subsequent changes and glare handling. Four stable transceivers preserve microphone/camera/screen/audio slots, and `replaceTrack` changes sources without dropping the call. Failed connections and network restoration trigger [ICE restart](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/restartIce). Outgoing signals retry with the same nonce, and incoming signals are processed in order. WebRTC encrypts media using its built-in DTLS-SRTP transport. Peers may learn each other's public IP addresses as part of direct connectivity. Messaging itself remains server-readable as documented in the architecture guide.

## Verification

`npm test` covers authorization, busy locks, duplicate starts, device ownership, private/idempotent signaling, atomic capacity, history, expiry, and group continuation alongside the existing messaging tests.

With the local development app running, `npm run test:calls` launches separate browser contexts with synthetic microphone/camera sources. The test uses real `RTCPeerConnection` instances, native tab capture, and exchanged RTP. It checks received byte counters, decoded video frames, audible-element playback, four-transceiver stability, source switching, screen sharing, minimized messaging, a signaling interruption/ICE restart, decline/completion history, group media, and mobile overflow. It does not substitute mock peer connections or fake server responses.

For the local Cloudflare runtime, run `node scripts/call-test-users.mjs local`, then set `RIPPLE_CALL_TEST_URL=http://127.0.0.1:8787` and `RIPPLE_CALL_TEST_ACCOUNTS=data/call-local-users.json` before the same test. These accounts use local development email capture only.

Production tests require isolated `call_` accounts in the ignored account file. `node scripts/call-test-users.mjs prepare` registers three random accounts using unique Gmail aliases owned by the configured sender; `verify` consumes their real email codes from an ignored temporary JSON file. Set the production URL and account file in the same environment variables to run the browser checks. Remove only those exact test identities and their conversations afterward. The test cannot certify every WAN/NAT, physical device, or browser combination.
