"""Optional SMTP delivery and a local administrator recovery command."""

import asyncio
import os
import secrets
import smtplib
import sys
from email.message import EmailMessage
from backend.db import database
from backend.security import now, token_hash


def send_recovery(email, token, origin):
    message = EmailMessage()
    message["From"] = os.environ["SMTP_FROM"]
    message["To"] = email
    message["Subject"] = "Reset your Ripple password"
    message.set_content(
        f"Reset your password within 30 minutes:\n{origin}/?reset={token}\n\nIf you did not request this, ignore this email."
    )
    with smtplib.SMTP(
        os.environ["SMTP_HOST"], int(os.getenv("SMTP_PORT", "587")), timeout=15
    ) as smtp:
        smtp.starttls()
        smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        smtp.send_message(message)


async def main():
    store = database()
    email = sys.argv[1] if len(sys.argv) > 1 else input("Account email: ").strip()
    user = await store.one("SELECT id FROM users WHERE email=?", (email,))
    if not user:
        raise SystemExit("Account not found")
    token = secrets.token_urlsafe(32)
    await store.batch(
        [
            ("DELETE FROM recovery WHERE user_id=?", (user["id"],)),
            (
                "INSERT INTO recovery VALUES(?,?,?)",
                (token_hash(token), user["id"], now() + 30 * 60_000),
            ),
        ]
    )
    print(f"{os.getenv('APP_ORIGIN', 'http://127.0.0.1:3000')}/?reset={token}")


if __name__ == "__main__":
    asyncio.run(main())
