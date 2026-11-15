"""Live-test helper: read only the verification message for a unique sender-owned alias."""

import email
import imaplib
import json
import re
import sys
import time
from pathlib import Path

sender, recipient, secret_path = sys.argv[1:]
if (
    not sender.endswith("@gmail.com")
    or not recipient.startswith(sender.split("@")[0] + "+verify_")
    or not recipient.endswith("@gmail.com")
    or not re.fullmatch(r"[a-zA-Z0-9_+@.]+", recipient)
):
    raise SystemExit(
        "Only a unique verification alias of the configured Gmail sender is allowed"
    )
password = json.loads(Path(secret_path).read_text())["SMTP_PASSWORD"]
with imaplib.IMAP4_SSL("imap.gmail.com", 993, timeout=20) as inbox:
    inbox.login(sender, password)
    inbox.select("INBOX", readonly=True)
    for _ in range(30):
        _, found = inbox.search(
            None,
            "FROM",
            f'"{sender}"',
            "TO",
            f'"{recipient}"',
            "SUBJECT",
            '"Verify your Ripple email"',
        )
        for identity in reversed(found[0].split()):
            _, parts = inbox.fetch(identity, "(BODY.PEEK[])")
            raw = next(part[1] for part in parts if isinstance(part, tuple))
            message = email.message_from_bytes(raw)
            for part in message.walk():
                if part.get_content_type() == "text/plain":
                    body = part.get_payload(decode=True).decode(
                        "utf-8", errors="replace"
                    )
                    code = re.search(r"code is (\d{6})", body)
                    if code:
                        print(code[1])
                        raise SystemExit(0)
        time.sleep(2)
raise SystemExit("The verification email did not arrive within 60 seconds")
