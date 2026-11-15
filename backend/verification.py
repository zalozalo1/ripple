"""Single-use email challenges. Verification secrets never enter API responses."""

import hmac
import html
import logging
import secrets

from fastapi import HTTPException

from backend.mail import send_mail
from backend.security import now, token_hash

logger = logging.getLogger("ripple")
LIFETIME = 10 * 60_000
COOLDOWN = 60_000


def changed(results):
    return results[0].get("changes", results[0].get("meta", {}).get("changes", 0)) == 1


def digest(ticket, code):
    return token_hash(ticket + ":" + code)


def response(ticket, email, expires_at, next_send_at, sent):
    return {
        "verification_required": True,
        "verification_token": ticket,
        "email": email,
        "expires_at": expires_at,
        "resend_at": next_send_at,
        "delivery_sent": sent,
    }


async def deliver(scope, store, email, code):
    text = f"Your Ripple verification code is {code}.\n\nEnter this code to verify your email and finish signing in. It expires in 10 minutes. Only the newest code works.\n\nIf you did not request this, ignore this email. Never share your code."
    markup = f"""<div style="background:#f4f5ef;padding:32px;font-family:Arial,sans-serif;color:#29372d"><div style="max-width:440px;margin:auto;background:white;padding:32px;border-radius:16px"><h1 style="font-size:26px;margin:0 0 24px">ripple.</h1><h2 style="font-size:22px">A little closer.</h2><p>Verify your email to finish signing in.</p><p style="font-size:34px;letter-spacing:9px;font-weight:bold;background:#eaf0e5;padding:20px;text-align:center;border-radius:10px">{html.escape(code)}</p><p style="color:#69766b;font-size:13px;line-height:1.7">This code expires in 10 minutes. Only your newest code works. If you did not request it, ignore this email. Never share your code.</p></div></div>"""
    try:
        await send_mail(scope, store, email, "Verify your Ripple email", text, markup)
        return True
    except Exception as error:  # noqa: BLE001 - Preserve the retry ticket on any transport/configuration failure; log only the exception type.
        # The pending ticket is kept so the user can safely retry delivery.
        logger.warning(
            "Verification email delivery failed (%s)",
            type(error.__cause__ or error).__name__,
        )
        return False


async def start(
    store, scope, email, *, username=None, name=None, password=None, user_id=None
):
    stamp = now()
    pending = await store.one(
        "SELECT next_send_at FROM verification_challenges WHERE email=?", (email,)
    )
    if pending and pending["next_send_at"] > stamp:
        raise HTTPException(
            429,
            "A code was just sent to this address. Please wait a minute before trying again.",
        )
    ticket, code = secrets.token_urlsafe(32), f"{secrets.randbelow(1_000_000):06d}"
    await store.batch(
        [
            (
                "DELETE FROM verification_challenges WHERE created_at<?",
                (stamp - 3600_000,),
            ),
            ("DELETE FROM development_emails WHERE created_at<?", (stamp - 86400_000,)),
            ("DELETE FROM verification_challenges WHERE email=?", (email,)),
            (
                "INSERT INTO verification_challenges(token_hash,user_id,email,username,name,password,code_hash,expires_at,next_send_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (
                    token_hash(ticket),
                    user_id,
                    email,
                    username,
                    name,
                    password,
                    digest(ticket, code),
                    stamp + LIFETIME,
                    stamp + COOLDOWN,
                    stamp,
                ),
            ),
        ]
    )
    sent = await deliver(scope, store, email, code)
    if not sent:
        await store.batch(
            [
                (
                    "UPDATE verification_challenges SET next_send_at=? WHERE token_hash=?",
                    (stamp + 10_000, token_hash(ticket)),
                )
            ]
        )
    return response(
        ticket, email, stamp + LIFETIME, stamp + (COOLDOWN if sent else 10_000), sent
    )


async def resend(store, scope, ticket):
    stamp = now()
    row = await store.one(
        "SELECT * FROM verification_challenges WHERE token_hash=?",
        (token_hash(ticket),),
    )
    if not row or row["created_at"] < stamp - 3600_000:
        raise HTTPException(410, "This registration has expired. Please start again.")
    if row["next_send_at"] > stamp:
        raise HTTPException(429, "Please wait before requesting another code.")
    if row["sends"] >= 5:
        raise HTTPException(429, "Too many codes requested. Please try again later.")
    code, previous = f"{secrets.randbelow(1_000_000):06d}", row["code_hash"]
    result = await store.batch(
        [
            (
                "UPDATE verification_challenges SET code_hash=?,expires_at=?,next_send_at=?,attempts=0,sends=sends+1 WHERE token_hash=? AND code_hash=? AND next_send_at<=? AND claim_id IS NULL",
                (
                    digest(ticket, code),
                    stamp + LIFETIME,
                    stamp + COOLDOWN,
                    token_hash(ticket),
                    previous,
                    stamp,
                ),
            )
        ]
    )
    if not changed(result):
        raise HTTPException(
            409, "Another code was just requested. Use the newest email."
        )
    sent = await deliver(scope, store, row["email"], code)
    if not sent:
        await store.batch(
            [
                (
                    "UPDATE verification_challenges SET next_send_at=? WHERE token_hash=? AND code_hash=?",
                    (stamp + 10_000, token_hash(ticket), digest(ticket, code)),
                )
            ]
        )
    return response(
        ticket,
        row["email"],
        stamp + LIFETIME,
        stamp + (COOLDOWN if sent else 10_000),
        sent,
    )


async def check(store, ticket, code):
    hashed = token_hash(ticket)
    row = await store.one(
        "SELECT * FROM verification_challenges WHERE token_hash=?", (hashed,)
    )
    if not row:
        raise HTTPException(
            400, "This verification has already been used or has expired."
        )
    if row["expires_at"] <= now():
        raise HTTPException(410, "This code has expired. Request a new one.")
    if row["attempts"] >= 5:
        raise HTTPException(429, "Too many incorrect attempts. Request a new code.")
    result = await store.batch(
        [
            (
                "UPDATE verification_challenges SET attempts=attempts+1 WHERE token_hash=? AND attempts<5 AND claim_id IS NULL",
                (hashed,),
            )
        ]
    )
    if not changed(result):
        raise HTTPException(429, "Too many attempts. Request a new code.")
    if not hmac.compare_digest(row["code_hash"], digest(ticket, code)):
        raise HTTPException(
            400,
            "That code is not correct. Use the newest six-digit code from your email.",
        )
    return row
