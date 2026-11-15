"""Only tests a locally running Worker. Refuses any non-loopback target."""

import asyncio
import json
import os
import uuid
from urllib.parse import urlparse
import httpx
import websockets
import importlib.util

spec = importlib.util.spec_from_file_location(
    "local_mail", __file__.replace("smoke-cloudflare.py", "read-local-code.py")
)
local_mail = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local_mail)


async def main():
    base = os.getenv("RIPPLE_SMOKE_URL", "http://127.0.0.1:8787")
    if urlparse(base).hostname not in ("127.0.0.1", "localhost"):
        raise SystemExit("This test only accepts a local Worker URL")
    origin = {"origin": base}
    async with (
        httpx.AsyncClient(base_url=base, headers=origin, timeout=40) as a,
        httpx.AsyncClient(base_url=base, headers=origin, timeout=40) as b,
    ):
        people = []
        for client in (a, b):
            handle = "cf_" + uuid.uuid4().hex[:12]
            result = await client.post(
                "/api/auth/register",
                json={
                    "email": handle + "@example.com",
                    "username": handle,
                    "name": handle,
                    "password": "cloudflare-test-password",
                },
            )
            assert result.status_code == 202, result.text
            result = await client.post(
                "/api/auth/verify-email",
                json={
                    "verification_token": result.json()["verification_token"],
                    "code": local_mail.read_code(handle + "@example.com", True),
                },
            )
            assert result.status_code == 200, result.text
            people.append(result.json())
        cid = (
            await a.post("/api/conversations", json={"user_ids": [people[1]["id"]]})
        ).json()["id"]
        cookie = "; ".join(f"{k}={v}" for k, v in b.cookies.items())
        async with websockets.connect(
            base.replace("http", "ws") + "/ws",
            origin=base,
            additional_headers={"Cookie": cookie},
            open_timeout=30,
        ) as socket:
            assert "sync" in await asyncio.wait_for(socket.recv(), 15)
            client_id = str(uuid.uuid4())
            payload = {
                "client_id": client_id,
                "text": "Persisted in D1, pushed by a Durable Object",
            }
            result = await a.post(f"/api/conversations/{cid}/messages", json=payload)
            assert result.status_code == 201, result.text
            mid = result.json()["id"]
            assert "sync" in await asyncio.wait_for(socket.recv(), 15)
            assert (
                await a.post(f"/api/conversations/{cid}/messages", json=payload)
            ).json()["id"] == mid
            history = await b.get(f"/api/conversations/{cid}/messages")
            assert history.status_code == 200, history.text
            assert len(history.json()["messages"]) == 1
            result = await b.post(f"/api/messages/{mid}/reaction", json={"emoji": "❤️"})
            assert result.status_code == 200, result.text
            assert (await a.get(f"/api/messages/{mid}")).json()["reactions"][0][
                "emoji"
            ] == "❤️"
            attachment = await a.post(
                "/api/attachments",
                files={
                    "file": (
                        "private.txt",
                        b"Cloudflare private attachment",
                        "text/plain",
                    )
                },
            )
            assert attachment.status_code == 201, attachment.text
            aid = attachment.json()["id"]
            result = await a.post(
                f"/api/conversations/{cid}/messages",
                json={"client_id": str(uuid.uuid4()), "attachment_id": aid},
            )
            assert result.status_code == 201, result.text
            result = await b.get(f"/api/attachments/{aid}")
            assert result.content == b"Cloudflare private attachment", result.text
            snapshot = await b.get("/api/sync")
            assert snapshot.status_code == 200, snapshot.text
            assert snapshot.json()["conversations"][0]["latest"]["attachment_id"] == aid
            await asyncio.sleep(10.1)
            await socket.send("ping")
            while True:
                event = json.loads(await asyncio.wait_for(socket.recv(), 15))
                if event["kind"] == "pong":
                    assert event["cursor"] >= snapshot.json()["cursor"]
                    break
            socket.transport.abort()
            for _ in range(20):
                presence = await b.get("/api/me")
                if not presence.json()["online"]:
                    break
                await asyncio.sleep(0.25)
            assert not presence.json()["online"], (
                "Abnormal socket disconnect must clear presence"
            )
        await a.post("/api/auth/logout")
        login = await a.post(
            "/api/auth/login",
            json={
                "login": people[0]["username"],
                "password": "cloudflare-test-password",
            },
        )
        assert login.status_code == 200, login.text
    print(
        "PASS: Python FastAPI + D1 + hibernating Durable Objects + WebSocket fanout + password verification + private attachments (all local)."
    )


if __name__ == "__main__":
    asyncio.run(main())
