import asyncio
import re

import httpx
import pytest

from backend import db as dbmodule
from backend import verification
from backend.db import Database
from backend.mail import MailDeliveryError, send_mail
from backend.main import app
from backend.security import now


@pytest.fixture
async def account(monkeypatch):
    store = Database(path=":memory:")
    monkeypatch.setattr(dbmodule, "_local", store)
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("MAIL_MODE", "capture")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client, store
    store.connection.close()


async def register(client, store):
    result = await client.post(
        "/api/auth/register",
        json={
            "email": "new@example.com",
            "username": "newperson",
            "name": "New Person",
            "password": "a-strong-password",
        },
    )
    assert result.status_code == 202, result.text
    pending = result.json()
    mail = await store.one(
        "SELECT body FROM development_emails ORDER BY id DESC LIMIT 1"
    )
    code = re.search(r"code is (\d{6})", mail["body"])[1]
    return pending, code


def payload(pending, code):
    return {"verification_token": pending["verification_token"], "code": code}


async def test_new_account_has_no_access_until_single_use_verification(account):
    client, store = account
    pending, code = await register(client, store)
    assert "recovery_key" not in pending and "code" not in pending
    assert not client.cookies
    assert await store.one("SELECT id FROM users") is None
    assert (await client.get("/api/me")).status_code == 401
    wrong = "111111" if code != "111111" else "222222"
    assert (
        await client.post("/api/auth/verify-email", json=payload(pending, wrong))
    ).status_code == 400
    result = await client.post("/api/auth/verify-email", json=payload(pending, code))
    assert result.status_code == 200, result.text
    assert result.json()["email_verified"] is True
    assert len(result.json()["recovery_key"]) > 30
    assert "HttpOnly" in result.headers["set-cookie"]
    assert (await client.get("/api/me")).status_code == 200
    assert (
        await client.post("/api/auth/verify-email", json=payload(pending, code))
    ).status_code == 400


async def test_guess_limit_is_atomic_and_resend_replaces_code(account):
    client, store = account
    pending, code = await register(client, store)
    wrong = "111111" if code != "111111" else "222222"
    replies = await asyncio.gather(
        *[
            client.post("/api/auth/verify-email", json=payload(pending, wrong))
            for _ in range(9)
        ]
    )
    assert sum(r.status_code == 400 for r in replies) == 5
    assert (
        await client.post("/api/auth/verify-email", json=payload(pending, code))
    ).status_code == 429
    ticket = {"verification_token": pending["verification_token"]}
    assert (
        await client.post("/api/auth/resend-verification", json=ticket)
    ).status_code == 429
    await store.batch([("UPDATE verification_challenges SET next_send_at=0", ())])
    result = await client.post("/api/auth/resend-verification", json=ticket)
    assert result.status_code == 200, result.text
    mail = await store.one(
        "SELECT body FROM development_emails ORDER BY id DESC LIMIT 1"
    )
    newer = re.search(r"code is (\d{6})", mail["body"])[1]
    if newer != code:
        assert (
            await client.post("/api/auth/verify-email", json=payload(pending, code))
        ).status_code == 400
    assert (
        await client.post("/api/auth/verify-email", json=payload(pending, newer))
    ).status_code == 200


async def test_expired_code_and_wrong_ticket_cannot_verify(account):
    client, store = account
    pending, code = await register(client, store)
    assert (
        await client.post(
            "/api/auth/verify-email",
            json={"verification_token": "x" * 43, "code": code},
        )
    ).status_code == 400
    await store.batch(
        [("UPDATE verification_challenges SET expires_at=?", (now() - 1,))]
    )
    assert (
        await client.post("/api/auth/verify-email", json=payload(pending, code))
    ).status_code == 410
    assert await store.one("SELECT id FROM users") is None


async def test_concurrent_correct_codes_create_only_one_session(account):
    client, store = account
    pending, code = await register(client, store)
    results = await asyncio.gather(
        *[
            client.post("/api/auth/verify-email", json=payload(pending, code))
            for _ in range(4)
        ]
    )
    assert sum(r.status_code == 200 for r in results) == 1
    assert (await store.one("SELECT count(*) AS n FROM users"))["n"] == 1
    assert (await store.one("SELECT count(*) AS n FROM sessions"))["n"] == 1


async def test_failed_delivery_keeps_retry_ticket_without_leaking_code(
    account, monkeypatch
):
    client, store = account

    async def unavailable(*args, **kwargs):
        raise MailDeliveryError("Unavailable")

    monkeypatch.setattr(verification, "send_mail", unavailable)
    result = await client.post(
        "/api/auth/register",
        json={
            "email": "new@example.com",
            "username": "newperson",
            "name": "New Person",
            "password": "a-strong-password",
        },
    )
    assert result.status_code == 202
    assert result.json()["delivery_sent"] is False
    assert "code" not in result.json()
    assert await store.one("SELECT token_hash FROM verification_challenges")
    assert await store.one("SELECT id FROM users") is None


async def test_existing_accounts_verify_on_login_without_losing_identity(account):
    client, store = account
    pending, code = await register(client, store)
    original = (
        await client.post("/api/auth/verify-email", json=payload(pending, code))
    ).json()
    await client.post("/api/auth/logout")
    await store.batch([("UPDATE users SET email_verified_at=NULL", ())])
    login = await client.post(
        "/api/auth/login", json={"login": "newperson", "password": "a-strong-password"}
    )
    assert login.json()["verification_required"] is True
    assert (await client.get("/api/me")).status_code == 401
    mail = await store.one(
        "SELECT body FROM development_emails ORDER BY id DESC LIMIT 1"
    )
    code = re.search(r"code is (\d{6})", mail["body"])[1]
    result = await client.post(
        "/api/auth/verify-email", json=payload(login.json(), code)
    )
    assert result.json()["id"] == original["id"]
    assert "recovery_key" not in result.json()


async def test_production_cannot_capture_emails(account, monkeypatch):
    _, store = account
    monkeypatch.setenv("APP_ENV", "production")
    with pytest.raises(MailDeliveryError):
        await send_mail({}, store, "new@example.com", "Code", "Private")
    assert await store.one("SELECT id FROM development_emails") is None


async def test_email_recovery_sends_private_link_and_revokes_sessions(account):
    client, store = account
    pending, code = await register(client, store)
    await client.post('/api/auth/verify-email', json=payload(pending, code))
    result = await client.post('/api/auth/recover', json={'email': 'new@example.com'})
    assert result.status_code == 200
    assert 'reset=' not in result.text
    mail = await store.one('SELECT subject,body FROM development_emails ORDER BY id DESC LIMIT 1')
    assert mail['subject'] == 'Reset your Ripple password'
    reset_token = re.search(r'reset=([A-Za-z0-9_-]+)', mail['body'])[1]
    result = await client.post('/api/auth/reset', json={'token': reset_token, 'password': 'replacement-strong-password'})
    assert result.status_code == 200, result.text
    assert (await client.get('/api/me')).status_code == 401
    result = await client.post('/api/auth/login', json={'login': 'newperson', 'password': 'replacement-strong-password'})
    assert result.json()['email_verified'] is True
    assert (await client.post('/api/auth/reset', json={'token': reset_token, 'password': 'a-different-password'})).status_code == 400
