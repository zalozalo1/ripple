"""Read development mail from local SQLite only. Never contacts production."""

import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read_code(recipient, cloudflare=False):
    if cloudflare:
        paths = list((ROOT / "backend/.wrangler/state/v3/d1").glob("**/*.sqlite"))
    else:
        paths = [ROOT / "data/ripple.db"]
    for path in paths:
        if not path.exists():
            continue
        with sqlite3.connect(
            path.resolve().as_uri() + "?mode=ro", uri=True
        ) as connection:
            try:
                row = connection.execute(
                    "SELECT body FROM development_emails WHERE recipient=? ORDER BY id DESC LIMIT 1",
                    (recipient,),
                ).fetchone()
            except sqlite3.OperationalError:
                continue
            if row:
                match = re.search(r"code is (\d{6})", row[0])
                if match:
                    return match[1]
    raise RuntimeError("No local captured verification email found")


if __name__ == "__main__":
    print(read_code(sys.argv[1], "--cloudflare" in sys.argv))
