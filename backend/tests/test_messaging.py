import asyncio
import uuid
import re
import pytest
import httpx
from fastapi.testclient import TestClient
from backend import db as dbmodule
from backend.db import Database
from backend.main import app
from backend.security import now, token_hash

ORIGIN = {"origin": "http://127.0.0.1:3000"}


@pytest.fixture
def store(monkeypatch):
    instance = Database(path=":memory:")
    monkeypatch.setattr(dbmodule, "_local", instance)
    yield instance
    instance.connection.close()


@pytest.fixture
async def clients(store):
    people = []
    for name in ["alice", "bob", "carol"]:
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers=ORIGIN,
        )
        response = await client.post(
            "/api/auth/register",
            json={
                "email": f"{name}@example.com",
                "username": name,
                "name": name.title(),
                "password": "a-secure-password-123",
            },
        )
        assert response.status_code == 202, response.text
        mail = await store.one(
            "SELECT body FROM development_emails WHERE recipient=? ORDER BY id DESC LIMIT 1",
            (f"{name}@example.com",),
        )
        response = await client.post(
            "/api/auth/verify-email",
            json={
                "verification_token": response.json()["verification_token"],
                "code": re.search(r"code is (\d{6})", mail["body"])[1],
            },
        )
        assert response.status_code == 200, response.text
        people.append((client, response.json()))
    yield people
    for client, _ in people:
        await client.aclose()


async def conversation(alice, bob, kind="direct"):
    response = await alice[0].post(
        "/api/conversations",
        json={"user_ids": [bob[1]["id"]], "kind": kind, "name": "Our circle"},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def send(client, cid, text="Hello, world", **extra):
    response = await client.post(
        f"/api/conversations/{cid}/messages",
        json={"client_id": str(uuid.uuid4()), "text": text, **extra},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def test_sessions_and_origin_validation(clients):
    (alice, _), _, _ = clients
    assert (await alice.get("/api/me")).status_code == 200
    assert (
        await alice.patch(
            "/api/me",
            json={"name": "Intruder"},
            headers={"origin": "https://attacker.invalid"},
        )
    ).status_code == 403
    await alice.post("/api/auth/logout")
    assert (await alice.get("/api/me")).status_code == 401
    bad = await alice.post(
        "/api/auth/login", json={"login": "alice", "password": "incorrect"}
    )
    assert bad.status_code == 401
    good = await alice.post(
        "/api/auth/login", json={"login": "alice", "password": "a-secure-password-123"}
    )
    assert good.status_code == 200
    assert "HttpOnly" in good.headers["set-cookie"]
    assert "SameSite=lax" in good.headers["set-cookie"]


async def test_authorization_and_idempotent_ordered_delivery(clients):
    alice, bob, carol = clients
    cid = await conversation(alice, bob)
    assert (await carol[0].get(f"/api/conversations/{cid}/messages")).status_code == 404
    client_id = str(uuid.uuid4())
    payload = {"client_id": client_id, "text": "One logical message"}
    responses = await asyncio.gather(
        *[
            alice[0].post(f"/api/conversations/{cid}/messages", json=payload)
            for _ in range(4)
        ]
    )
    assert all(r.status_code == 201 for r in responses)
    assert len({r.json()["id"] for r in responses}) == 1
    rows = (await bob[0].get(f"/api/conversations/{cid}/messages")).json()["messages"]
    assert len(rows) == 1
    message = await send(bob[0], cid, "Second message")
    assert message["id"] > rows[0]["id"]
    assert (
        await carol[0].patch(
            f"/api/messages/{message['id']}", json={"text": "hack", "version": 1}
        )
    ).status_code == 404


async def test_replies_reactions_edit_conflicts_and_unsend(clients):
    alice, bob, _ = clients
    cid = await conversation(alice, bob)
    first = await send(alice[0], cid, "Original")
    second = await send(bob[0], cid, "Reply", reply_id=first["id"])
    assert second["reply"]["text"] == "Original"
    await bob[0].post(f"/api/messages/{first['id']}/reaction", json={"emoji": "❤️"})
    await bob[0].post(f"/api/messages/{first['id']}/reaction", json={"emoji": "🔥"})
    data = (await alice[0].get(f"/api/messages/{first['id']}")).json()
    assert data["reactions"] == [{"user_id": bob[1]["id"], "emoji": "🔥"}]
    await bob[0].post(f"/api/messages/{first['id']}/reaction", json={"emoji": None})
    assert not (await alice[0].get(f"/api/messages/{first['id']}")).json()["reactions"]
    assert (
        await bob[0].patch(
            f"/api/messages/{first['id']}", json={"text": "Nope", "version": 1}
        )
    ).status_code == 403
    assert (
        await alice[0].patch(
            f"/api/messages/{first['id']}", json={"text": "Edited", "version": 1}
        )
    ).status_code == 200
    assert (
        await alice[0].patch(
            f"/api/messages/{first['id']}", json={"text": "Stale", "version": 1}
        )
    ).status_code == 409
    assert (await bob[0].get(f"/api/messages/{second['id']}")).json()["reply"][
        "text"
    ] == "Edited"
    await alice[0].delete(f"/api/messages/{first['id']}?everyone=true")
    deleted = (await bob[0].get(f"/api/messages/{first['id']}")).json()
    assert deleted["deleted"] and not deleted["text"] and not deleted["attachment"]
    assert (await bob[0].get(f"/api/messages/{second['id']}")).json()["reply"][
        "text"
    ] == "Message unsent"


async def test_replay_cursor_and_private_events(clients):
    alice, bob, carol = clients
    cid = await conversation(alice, bob)
    snapshot = (await bob[0].get("/api/sync")).json()
    await send(alice[0], cid, "Sent while disconnected")
    replay = (await bob[0].get(f"/api/events?after={snapshot['cursor']}")).json()
    assert any(
        e["kind"] == "message" and e["conversation_id"] == cid for e in replay["events"]
    )
    assert not (await bob[0].get(f"/api/events?after={replay['cursor']}")).json()[
        "events"
    ]
    assert not (await carol[0].get("/api/events")).json()["events"]


async def test_receipts_privacy_block_and_conversation_management(clients):
    alice, bob, _ = clients
    cid = await conversation(alice, bob)
    message = await send(alice[0], cid)
    await bob[0].post(
        f"/api/conversations/{cid}/receipt",
        json={"message_id": message["id"], "seen": False},
    )
    rows = (await alice[0].get("/api/conversations")).json()
    b = next(u for u in rows[0]["members"] if u["id"] == bob[1]["id"])
    assert b["last_delivered"] == message["id"] and b["last_read"] == 0
    await bob[0].post(
        f"/api/conversations/{cid}/receipt",
        json={"message_id": message["id"], "seen": True},
    )
    assert (await bob[0].get("/api/conversations")).json()[0]["unread"] == 0
    await bob[0].patch("/api/me", json={"read_receipts": False, "show_presence": False})
    b = next(
        u
        for u in (await alice[0].get("/api/conversations")).json()[0]["members"]
        if u["id"] == bob[1]["id"]
    )
    assert b["last_read"] == 0 and b["last_active"] is None and not b["online"]
    await alice[0].patch(
        f"/api/conversations/{cid}",
        json={"pinned": True, "muted": True, "archived": True},
    )
    row = (await alice[0].get("/api/conversations")).json()[0]
    assert row["pinned"] and row["muted"] and row["archived"]
    await bob[0].post(f"/api/blocks/{alice[1]['id']}")
    assert (
        await alice[0].post(
            f"/api/conversations/{cid}/messages",
            json={"client_id": str(uuid.uuid4()), "text": "Blocked"},
        )
    ).status_code == 403
    assert (
        await alice[0].post(f"/api/conversations/{cid}/typing", json={"typing": True})
    ).status_code == 403
    assert (
        await alice[0].post(
            f"/api/messages/{message['id']}/reaction", json={"emoji": "❤️"}
        )
    ).status_code == 403
    assert (
        await alice[0].patch(
            f"/api/messages/{message['id']}",
            json={"text": "Changed after block", "version": 1},
        )
    ).status_code == 403
    await bob[0].delete(f"/api/blocks/{alice[1]['id']}")
    await send(alice[0], cid, "Unblocked")


async def test_private_attachments_forwarding_range_and_revocation(clients):
    alice, bob, carol = clients
    cid = await conversation(alice, bob)
    upload = await alice[0].post(
        "/api/attachments",
        files={"file": ("note.txt", b"private attachment content", "text/plain")},
    )
    assert upload.status_code == 201, upload.text
    aid = upload.json()["id"]
    assert (await bob[0].get(f"/api/attachments/{aid}")).status_code == 404
    message = await send(alice[0], cid, "Here you go", attachment_id=aid)
    download = await bob[0].get(f"/api/attachments/{aid}")
    assert download.content == b"private attachment content"
    assert "attachment;" in download.headers["content-disposition"]
    part = await bob[0].get(f"/api/attachments/{aid}", headers={"Range": "bytes=0-6"})
    assert part.status_code == 206 and part.content == b"private"
    assert (await carol[0].get(f"/api/attachments/{aid}")).status_code == 404
    second = await conversation(bob, carol)
    forwarded = await send(bob[0], second, "", forward_id=message["id"])
    assert forwarded["forwarded"] and forwarded["attachment"]["id"] == aid
    assert (await carol[0].get(f"/api/attachments/{aid}")).content == download.content
    await alice[0].delete(f"/api/messages/{message['id']}?everyone=true")
    assert (
        await bob[0].get(f"/api/attachments/{aid}")
    ).status_code == 200  # Bob retains the forwarded copy.
    await bob[0].delete(f"/api/messages/{forwarded['id']}?everyone=true")
    assert (await carol[0].get(f"/api/attachments/{aid}")).status_code == 404


async def test_group_membership_and_removed_user_access(clients):
    alice, bob, carol = clients
    cid = await conversation(alice, bob, "group")
    assert (
        await bob[0].post(
            f"/api/conversations/{cid}/members", json={"user_id": carol[1]["id"]}
        )
    ).status_code == 403
    assert (
        await alice[0].post(
            f"/api/conversations/{cid}/members", json={"user_id": carol[1]["id"]}
        )
    ).status_code == 200
    await send(carol[0], cid, "I made it!")
    await alice[0].delete(f"/api/conversations/{cid}/members/{carol[1]['id']}")
    assert (await carol[0].get(f"/api/conversations/{cid}/messages")).status_code == 404
    assert (
        await alice[0].delete(f"/api/conversations/{cid}/members/{alice[1]['id']}")
    ).status_code == 422


async def test_hidden_history_pagination_search_and_delete(clients):
    alice, bob, _ = clients
    cid = await conversation(alice, bob)
    sent = [await send(alice[0], cid, f"memory {i}") for i in range(8)]
    recent = (await bob[0].get(f"/api/conversations/{cid}/messages?limit=3")).json()
    assert recent["has_more"] and [r["id"] for r in recent["messages"]] == [
        m["id"] for m in sent[-3:]
    ]
    older = (
        await bob[0].get(
            f"/api/conversations/{cid}/messages?limit=3&before={recent['messages'][0]['id']}"
        )
    ).json()
    assert older["messages"][-1]["id"] < recent["messages"][0]["id"]
    assert (
        len(
            (
                await bob[0].get(f"/api/conversations/{cid}/messages?q=memory%203")
            ).json()["messages"]
        )
        == 1
    )
    await bob[0].delete(f"/api/messages/{sent[-1]['id']}")
    assert (await bob[0].get(f"/api/messages/{sent[-1]['id']}")).status_code == 404
    assert (await alice[0].get(f"/api/messages/{sent[-1]['id']}")).status_code == 200
    await bob[0].delete(f"/api/conversations/{cid}")
    assert not (await bob[0].get("/api/conversations")).json()
    await send(alice[0], cid, "A fresh start")
    rows = (await bob[0].get(f"/api/conversations/{cid}/messages")).json()["messages"]
    assert len(rows) == 1 and rows[0]["text"] == "A fresh start"


async def test_password_recovery_revokes_all_sessions(clients, store):
    alice, _, _ = clients
    await store.batch(
        [
            (
                "INSERT INTO recovery VALUES(?,?,?)",
                (token_hash("test-recovery-token"), alice[1]["id"], now() + 60000),
            )
        ]
    )
    response = await alice[0].post(
        "/api/auth/reset",
        json={"token": "test-recovery-token", "password": "a-new-secure-password"},
    )
    assert response.status_code == 200
    assert (await alice[0].get("/api/me")).status_code == 401
    assert (
        await alice[0].post(
            "/api/auth/reset",
            json={
                "token": "test-recovery-token",
                "password": "another-secure-password",
            },
        )
    ).status_code == 400
    assert (
        await alice[0].post(
            "/api/auth/login",
            json={"login": "alice", "password": "a-new-secure-password"},
        )
    ).status_code == 200


async def test_recovery_key_is_one_time_rotated_and_not_returned_by_profile(clients):
    alice, _, _ = clients
    key = alice[1]["recovery_key"]
    assert "recovery_key" not in (await alice[0].get("/api/me")).json()
    response = await alice[0].post(
        "/api/auth/recover-key",
        json={
            "email": "alice@example.com",
            "recovery_key": key,
            "password": "replacement-password-123",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["recovery_key"] != key
    assert (await alice[0].get("/api/me")).status_code == 401
    assert (
        await alice[0].post(
            "/api/auth/recover-key",
            json={
                "email": "alice@example.com",
                "recovery_key": key,
                "password": "another-password-123",
            },
        )
    ).status_code == 400
    assert (
        await alice[0].post(
            "/api/auth/login",
            json={"login": "alice", "password": "replacement-password-123"},
        )
    ).status_code == 200


async def test_attachment_grant_cannot_resurrect_an_unsent_file(clients):
    alice, bob, _ = clients
    cid = await conversation(alice, bob)
    aid = (
        await alice[0].post(
            "/api/attachments",
            files={"file": ("once.txt", b"unsent content", "text/plain")},
        )
    ).json()["id"]
    original = await send(alice[0], cid, "Private", attachment_id=aid)
    await alice[0].delete(f"/api/messages/{original['id']}?everyone=true")
    assert (await bob[0].get(f"/api/attachments/{aid}")).status_code == 404
    assert (
        await bob[0].post(
            f"/api/conversations/{cid}/messages",
            json={"client_id": str(uuid.uuid4()), "attachment_id": aid},
        )
    ).status_code == 403


async def test_oversized_request_and_search_validation(clients):
    alice, bob, _ = clients
    assert (
        await alice[0].post(
            "/api/attachments", files={"file": ("too-big.bin", b"x" * 2_400_001)}
        )
    ).status_code == 413
    assert (
        await alice[0].get("/api/users", params={"q": "界" * 30})
    ).status_code == 422
    assert (await alice[0].get("/api/users", params={"q": "%"})).json() == []


def test_websocket_authentication_and_event_hint(store):
    with TestClient(app, base_url="http://test") as client:
        client.headers.update(ORIGIN)
        result = client.post(
            "/api/auth/register",
            json={
                "email": "socket@example.com",
                "username": "socket",
                "name": "Socket User",
                "password": "a-secure-password",
            },
        )
        assert result.status_code == 202
        mail = store.connection.execute(
            "SELECT body FROM development_emails WHERE recipient=?",
            ("socket@example.com",),
        ).fetchone()
        result = client.post(
            "/api/auth/verify-email",
            json={
                "verification_token": result.json()["verification_token"],
                "code": re.search(r"code is (\d{6})", mail["body"])[1],
            },
        )
        assert result.status_code == 200, result.text
        with client.websocket_connect(
            "ws://test/ws",
            headers={
                **ORIGIN,
                "cookie": f"ripple_session={client.cookies.get('ripple_session')}",
            },
        ) as socket:
            assert socket.receive_json()["kind"] == "sync"
            socket.send_text("ping")
            assert socket.receive_json()["kind"] == "pong"
        with pytest.raises(Exception):
            with client.websocket_connect(
                "/ws", headers={"origin": "https://attacker.invalid"}
            ):
                pass


def test_cloudflare_rate_keys_use_the_trusted_edge_client_header():
    from starlette.requests import Request
    from backend.main import client_address

    first = Request(
        {
            "type": "http",
            "env": object(),
            "headers": [(b"cf-connecting-ip", b"192.0.2.1")],
        }
    )
    second = Request(
        {
            "type": "http",
            "env": object(),
            "headers": [(b"cf-connecting-ip", b"192.0.2.2")],
        }
    )
    assert client_address(first) == "192.0.2.1"
    assert client_address(second) == "192.0.2.2"
