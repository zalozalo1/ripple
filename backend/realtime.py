import json
import logging

logger = logging.getLogger("ripple")


class LocalHub:
    """Single-process development transport; production uses a per-user Durable Object."""

    def __init__(self):
        self.sockets = {}

    async def publish(self, user_id, payload):
        for ws in list(self.sockets.get(user_id, set())):
            try:
                await ws.send_text(payload)
            except Exception:
                self.sockets.get(user_id, set()).discard(ws)


hub = LocalHub()


async def publish(scope, users, payload=None):
    text = json.dumps(payload or {"kind": "sync"})
    env = scope.get("env")
    for user_id in set(users):
        try:
            if env is not None and hasattr(env, "INBOX"):
                await env.INBOX.getByName(user_id).notify(text)
            else:
                await hub.publish(user_id, text)
        except Exception:
            # The committed event is recovered on reconnect or the next socket heartbeat.
            logger.exception("WebSocket notification failed; event remains durable")
