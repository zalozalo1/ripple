"""TLS SMTP delivery on CPython and Cloudflare's native TCP socket API."""

import asyncio
import base64
import os
from datetime import UTC, datetime
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import format_datetime, make_msgid

from backend.security import now


class MailDeliveryError(Exception):
    pass


def option(scope, name, default=""):
    env = scope.get("env")
    return (
        str(getattr(env, name, default))
        if env is not None
        else os.getenv(name, default)
    )


def message_for(sender, recipient, subject, text, html=None):
    message = EmailMessage(policy=SMTP)
    message["From"] = f"Ripple <{sender}>"
    message["To"] = recipient
    message["Subject"] = subject
    message["Date"] = format_datetime(datetime.now(UTC))
    message["Message-ID"] = make_msgid(
        domain="ripple-messenger.zalochkheidze.workers.dev"
    )
    message.set_content(text)
    if html:
        message.add_alternative(html, subtype="html")
    return message


def send_native(host, port, username, password, message):
    import smtplib
    import ssl

    if port == 465:
        smtp = smtplib.SMTP_SSL(
            host, port, timeout=20, context=ssl.create_default_context()
        )
    else:
        smtp = smtplib.SMTP(host, port, timeout=20)
        smtp.starttls(context=ssl.create_default_context())
    with smtp:
        smtp.login(username, password)
        smtp.send_message(message)


async def send_worker(host, port, username, password, recipient, message):
    from js import Object, Uint8Array
    from pyodide.ffi import to_js
    from workers import import_from_javascript

    if port != 465:
        raise MailDeliveryError(
            "The Worker mail transport requires implicit TLS on port 465"
        )
    sockets = import_from_javascript("cloudflare:sockets")
    js = lambda value: to_js(value, dict_converter=Object.fromEntries)
    connection = sockets.connect(
        js({"hostname": host, "port": port}), js({"secureTransport": "on"})
    )
    reader = connection.readable.getReader()
    writer = connection.writable.getWriter()
    buffer = b""

    async def reply(expected):
        nonlocal buffer
        for _ in range(60):
            while b"\r\n" not in buffer:
                packet = await reader.read()
                if packet.done:
                    raise MailDeliveryError("SMTP connection closed")
                buffer += bytes(packet.value.to_py())
                if len(buffer) > 65536:
                    raise MailDeliveryError("SMTP response is too large")
            line, buffer = buffer.split(b"\r\n", 1)
            if len(line) < 4 or not line[:3].isdigit():
                raise MailDeliveryError("Invalid SMTP response")
            if line[3:4] == b" ":
                code = int(line[:3])
                if code not in expected:
                    # Do not expose SMTP replies, authentication payloads, or credentials.
                    raise MailDeliveryError(f"SMTP status {code}")
                return
        raise MailDeliveryError("SMTP response has too many lines")

    async def command(value, expected):
        await writer.write(Uint8Array.new(list(value.encode("ascii") + b"\r\n")))
        await reply(expected)

    try:
        async with asyncio.timeout(25):
            await connection.opened
            await reply({220})
            await command("EHLO ripple-messenger.zalochkheidze.workers.dev", {250})
            authentication = base64.b64encode(
                f"\0{username}\0{password}".encode()
            ).decode()
            await command("AUTH PLAIN " + authentication, {235})
            await command(f"MAIL FROM:<{username}>", {250})
            await command(f"RCPT TO:<{recipient}>", {250, 251})
            await command("DATA", {354})
            payload = (
                message.as_bytes().replace(b"\r\n.", b"\r\n..").rstrip(b"\r\n")
                + b"\r\n.\r\n"
            )
            await writer.write(Uint8Array.new(list(payload)))
            await reply({250})
            await command("QUIT", {221})
    finally:
        try:
            await connection.close()
        except Exception:  # noqa: BLE001, S110 - Closing an already-failed socket can reject again.
            pass
        try:
            await connection.closed
        except Exception:  # noqa: BLE001, S110 - Observe the close promise without hiding the delivery error.
            pass


async def send_mail(scope, store, recipient, subject, text, html=None):
    environment = option(scope, "APP_ENV", "development")
    mode = option(
        scope, "MAIL_MODE", "smtp" if environment == "production" else "capture"
    )
    if mode == "capture":
        if environment != "development":
            raise MailDeliveryError(
                "Development mail capture is disabled in production"
            )
        await store.batch(
            [
                (
                    "INSERT INTO development_emails(recipient,subject,body,created_at) VALUES(?,?,?,?)",
                    (recipient, subject, text, now()),
                )
            ]
        )
        return
    host = option(scope, "SMTP_HOST", "smtp.gmail.com")
    port = int(option(scope, "SMTP_PORT", "465"))
    username, password = option(scope, "SMTP_USER"), option(scope, "SMTP_PASSWORD")
    if not username or not password:
        raise MailDeliveryError("Mail delivery is not configured")
    message = message_for(username, recipient, subject, text, html)
    try:
        if "env" in scope:
            await send_worker(host, port, username, password, recipient, message)
        else:
            await asyncio.to_thread(
                send_native, host, port, username, password, message
            )
    except Exception as error:
        raise MailDeliveryError("Mail delivery failed") from error
