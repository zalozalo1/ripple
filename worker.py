"""Cloudflare entrypoint. FastAPI owns every HTTP API and authorization decision."""

from http.cookies import SimpleCookie
from urllib.parse import urlparse

from workers import WorkerEntrypoint, DurableObject, Response, Request, asgi
from js import WebSocketPair
from pyodide.ffi import to_js
from js import Object

from backend.db import Database
from backend.main import app, COOKIE, touch, announce_presence
from backend.security import token_hash, now


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        # Keep the outer Worker below its free-plan 10 ms CPU budget. FastAPI
        # executes in a per-session SQLite-backed DO, with the DO CPU allowance.
        cookie = SimpleCookie()
        cookie.load(request.headers.get("cookie") or "")
        token = cookie[COOKIE].value if COOKIE in cookie else ""
        key = (
            "session:" + token_hash(token)
            if token
            else "guest:" + (request.headers.get("cf-connecting-ip") or "local")
        )
        return await self.env.API.getByName(key).fetch(request)


class ApiSession(DurableObject):
    async def fetch(self, request):
        path = urlparse(request.url).path
        if path == "/ws":
            if request.headers.get("origin") != self.env.APP_ORIGIN:
                return Response("Forbidden", status=403)
            if (request.headers.get("upgrade") or "").lower() != "websocket":
                return Response("WebSocket upgrade required", status=426)
            cookie = SimpleCookie()
            cookie.load(request.headers.get("cookie") or "")
            token = cookie[COOKIE].value if COOKIE in cookie else ""
            hashed = token_hash(token)
            store = Database(self.env.DB)
            session = await store.one(
                "SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?",
                (hashed, now()),
            )
            if not session:
                return Response("Unauthorized", status=401)
            # Only this authenticated entrypoint can reach the unexposed DO fetch method.
            internal = Request(
                "https://inbox/connect",
                headers={
                    "Upgrade": "websocket",
                    "X-User": session["user_id"],
                    "X-Session": hashed,
                },
            )
            return await self.env.INBOX.getByName(session["user_id"]).fetch(internal)
        return await asgi.fetch(app, request, self.env)


class UserInbox(DurableObject):
    """One hibernating inbox per user, shared across instances, devices, and tabs.

    Durable events live in D1 in the same transaction as message mutations. This
    object only pushes invalidation hints, so eviction cannot lose a message.
    """

    async def fetch(self, request):
        if len(self.ctx.getWebSockets()) >= 12:
            return Response("Too many connected devices", status=429)
        client, server = WebSocketPair.new().object_values()
        self.ctx.acceptWebSocket(server)
        server.serializeAttachment(
            to_js(
                {
                    "user_id": request.headers.get("X-User"),
                    "session": request.headers.get("X-Session"),
                    "last_ping": now(),
                },
                dict_converter=Object.fromEntries,
            )
        )
        await touch(Database(self.env.DB), request.headers.get("X-User"))
        await announce_presence(
            Database(self.env.DB),
            {"env": self.env},
            request.headers.get("X-User"),
            True,
        )
        server.send('{"kind":"sync"}')
        return Response(None, status=101, web_socket=client)

    async def notify(self, payload):
        for ws in self.ctx.getWebSockets():
            try:
                ws.send(payload)
            except Exception:
                ws.close(1011, "Reconnect to recover events")

    async def webSocketMessage(self, ws, message):
        if not isinstance(message, str) or len(message) > 200:
            ws.close(1009, "Frame too large")
            return
        attachment = ws.deserializeAttachment().to_py()
        if now() - attachment["last_ping"] < 10_000:
            return
        store = Database(self.env.DB)
        session = await store.one(
            "SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?",
            (attachment["session"], now()),
        )
        if not session:
            ws.close(1008, "Session expired")
            return
        attachment["last_ping"] = now()
        ws.serializeAttachment(to_js(attachment, dict_converter=Object.fromEntries))
        await touch(store, attachment["user_id"])
        await announce_presence(store, {"env": self.env}, attachment["user_id"], True)
        # A lightweight heartbeat repairs any rare missed notification after a commit.
        latest = await store.one(
            "SELECT COALESCE(max(id),0) AS n FROM events WHERE user_id=?",
            (attachment["user_id"],),
        )
        ws.send('{"kind":"pong","cursor":' + str(latest["n"]) + "}")

    async def webSocketClose(self, ws, code, reason, was_clean):
        # This compatibility date automatically acknowledges Close frames. An
        # abnormal disconnect reports synthetic code 1006, which cannot be sent.
        others = [peer for peer in self.ctx.getWebSockets() if peer != ws]
        if not others:
            attachment = ws.deserializeAttachment().to_py()
            store = Database(self.env.DB)
            await store.batch(
                [
                    (
                        "UPDATE users SET online_until=0 WHERE id=?",
                        (attachment["user_id"],),
                    )
                ]
            )
            await announce_presence(
                store, {"env": self.env}, attachment["user_id"], False
            )

    async def webSocketError(self, ws, error):
        ws.close(1011, "Connection interrupted")
