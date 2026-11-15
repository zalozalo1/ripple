import asyncio
import json
import re
import uuid

import httpx

from backend.main import app
from backend.tests.test_messaging import conversation


def device():
    return str(uuid.uuid4())


async def start(alice, bob, kind="voice"):
    cid = await conversation(alice, bob)
    client = device()
    result = await alice[0].post(
        "/api/calls", json={"conversation_id": cid, "kind": kind, "client_id": client}
    )
    assert result.status_code == 201, result.text
    return cid, result.json()["id"], client


async def test_call_accept_signal_is_private_idempotent_and_records_completion(clients):
    alice, bob, carol = clients
    cid, call_id, a = await start(alice, bob, "video")
    b = device()
    assert (await carol[0].get("/api/calls")).json()["calls"] == []
    assert (
        await carol[0].get(f"/api/calls/{call_id}/sync?client_id={b}")
    ).status_code == 404
    signal = {
        "client_id": a,
        "target_id": bob[1]["id"],
        "target_client": b,
        "nonce": device(),
        "description": {"type": "offer", "sdp": "private offer"},
    }
    assert (
        await alice[0].post(f"/api/calls/{call_id}/signal", json=signal)
    ).status_code == 403
    accepted = await bob[0].post(
        f"/api/calls/{call_id}/join", json={"client_id": b, "camera": True}
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["answered_at"] is not None
    assert (
        await bob[0].post(f"/api/calls/{call_id}/join", json={"client_id": device()})
    ).status_code == 409
    for _ in range(2):
        assert (
            await alice[0].post(f"/api/calls/{call_id}/signal", json=signal)
        ).status_code == 200
    inbox = (await bob[0].get(f"/api/calls/{call_id}/sync?client_id={b}")).json()
    assert len(inbox["signals"]) == 1
    assert inbox["signals"][0]["payload"]["description"]["sdp"] == "private offer"
    assert (await bob[0].get(f"/api/calls/{call_id}/sync?client_id={device()}")).json()[
        "signals"
    ] == []
    assert (
        await alice[0].post(f"/api/calls/{call_id}/leave", json={"client_id": a})
    ).status_code == 200
    assert (await bob[0].get("/api/calls")).json()["calls"] == []
    history = (await bob[0].get(f"/api/conversations/{cid}/messages")).json()[
        "messages"
    ]
    record = json.loads(history[0]["call_data"])
    assert record["status"] == "completed" and record["kind"] == "video"
    assert record["duration"] >= 0
    assert set(record["participants"]) == {alice[1]["id"], bob[1]["id"]}
    assert (
        await alice[0].patch(
            f"/api/messages/{history[0]['id']}", json={"text": "forged", "version": 1}
        )
    ).status_code == 403
    assert (
        await alice[0].post(f"/api/calls/{call_id}/signal", json=signal)
    ).status_code == 410


async def test_decline_timeout_and_cancel_release_busy_lock(clients, store):
    alice, bob, _ = clients
    cid, call_id, a = await start(alice, bob)
    await bob[0].post(f"/api/calls/{call_id}/decline")
    row = await store.one("SELECT * FROM calls WHERE id=?", (call_id,))
    assert row["end_reason"] == "declined"
    result = await alice[0].post(
        "/api/calls", json={"conversation_id": cid, "kind": "voice", "client_id": a}
    )
    assert result.status_code == 201, result.text
    call_id = result.json()["id"]
    await store.batch([("UPDATE calls SET ring_until=0 WHERE id=?", (call_id,))])
    assert (await bob[0].get("/api/calls")).json()["calls"] == []
    record = await store.one(
        "SELECT call_data FROM messages WHERE client_id=?", ("call:" + call_id,)
    )
    assert json.loads(record["call_data"])["status"] == "missed"
    result = await alice[0].post(
        "/api/calls", json={"conversation_id": cid, "kind": "voice", "client_id": a}
    )
    assert result.status_code == 201
    call_id = result.json()["id"]
    await alice[0].post(f"/api/calls/{call_id}/leave", json={"client_id": a})
    assert not (await store.one("SELECT 1 FROM call_participants WHERE state='joined'"))


async def test_busy_cross_room_and_concurrent_room_start(clients):
    alice, bob, carol = clients
    cid = await conversation(alice, bob)
    responses = await asyncio.gather(
        *[
            alice[0].post(
                "/api/calls",
                json={"conversation_id": cid, "kind": "voice", "client_id": device()},
            )
            for _ in range(2)
        ]
    )
    assert sorted(r.status_code for r in responses) == [201, 409]
    other = await conversation(carol, alice)
    assert (
        await carol[0].post(
            "/api/calls",
            json={"conversation_id": other, "kind": "voice", "client_id": device()},
        )
    ).status_code == 409


async def test_membership_and_blocks_revoke_signaling(clients, store):
    alice, bob, _carol = clients
    cid = await conversation(alice, bob, "group")
    room = (
        await alice[0].post(
            "/api/calls",
            json={"conversation_id": cid, "kind": "voice", "client_id": device()},
        )
    ).json()
    b = device()
    await bob[0].post(f"/api/calls/{room['id']}/join", json={"client_id": b})
    await alice[0].delete(f"/api/conversations/{cid}/members/{bob[1]['id']}")
    assert (
        await bob[0].get(f"/api/calls/{room['id']}/sync?client_id={b}")
    ).status_code == 404
    await alice[0].get("/api/calls")
    assert (await store.one("SELECT ended_at FROM calls WHERE id=?", (room["id"],)))[
        "ended_at"
    ] is not None


async def test_four_person_group_capacity_is_atomic_and_call_survives_host_leaving(
    clients, store
):
    people = list(clients)
    for name in ["dave", "erin"]:
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        )
        pending = (
            await client.post(
                "/api/auth/register",
                json={
                    "email": name + "@example.com",
                    "username": name,
                    "name": name.title(),
                    "password": "a-secure-password-123",
                },
            )
        ).json()
        mail = await store.one(
            "SELECT body FROM development_emails WHERE recipient=?",
            (name + "@example.com",),
        )
        code = re.search(r"code is (\d{6})", mail["body"])[1]
        verified = await client.post(
            "/api/auth/verify-email",
            json={"verification_token": pending["verification_token"], "code": code},
        )
        people.append((client, verified.json()))
    try:
        cid = (
            await people[0][0].post(
                "/api/conversations",
                json={
                    "kind": "group",
                    "name": "Call circle",
                    "user_ids": [p[1]["id"] for p in people[1:]],
                },
            )
        ).json()["id"]
        devices = [device() for _ in people]
        response = await people[0][0].post(
            "/api/calls",
            json={"conversation_id": cid, "kind": "voice", "client_id": devices[0]},
        )
        assert response.status_code == 201, response.text
        call_id = response.json()["id"]
        joined = await asyncio.gather(
            *[
                p[0].post(f"/api/calls/{call_id}/join", json={"client_id": devices[i]})
                for i, p in enumerate(people)
                if i
            ]
        )
        assert sorted(r.status_code for r in joined) == [200, 200, 200, 409]
        await people[0][0].post(
            f"/api/calls/{call_id}/leave", json={"client_id": devices[0]}
        )
        row = await store.one("SELECT ended_at FROM calls WHERE id=?", (call_id,))
        assert row["ended_at"] is None
        assert (
            await store.one(
                "SELECT count(*) AS n FROM call_participants WHERE call_id=? AND state='joined'",
                (call_id,),
            )
        )["n"] == 3
    finally:
        for p in people[3:]:
            await p[0].aclose()
