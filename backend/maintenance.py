"""Bounded maintenance for the local database; does not contact Cloudflare.

The statements also run on D1 via an explicitly approved administrative command.
Durable events are retained: deleting them requires adding a snapshot/reset marker
to the replay protocol, rather than silently expiring active clients' cursors.
"""

import asyncio
from backend.db import database
from backend.security import now


async def main():
    store = database()
    stamp = now()
    await store.batch(
        [
            (
                "DELETE FROM call_signals WHERE id IN (SELECT id FROM call_signals WHERE created_at<? LIMIT 1000)",
                (stamp - 120_000,),
            ),
            (
                "DELETE FROM verification_challenges WHERE token_hash IN (SELECT token_hash FROM verification_challenges WHERE created_at<? LIMIT 1000)",
                (stamp - 3600_000,),
            ),
            (
                "DELETE FROM development_emails WHERE id IN (SELECT id FROM development_emails WHERE created_at<? LIMIT 1000)",
                (stamp - 86400_000,),
            ),
            (
                "DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at<? LIMIT 1000)",
                (stamp,),
            ),
            (
                "DELETE FROM recovery WHERE token_hash IN (SELECT token_hash FROM recovery WHERE expires_at<? LIMIT 1000)",
                (stamp,),
            ),
            (
                "DELETE FROM rate_limits WHERE key IN (SELECT key FROM rate_limits WHERE reset_at<? LIMIT 1000)",
                (stamp,),
            ),
            (
                "DELETE FROM attachment_access WHERE attachment_id IN (SELECT id FROM attachments a WHERE a.created_at<? AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.attachment_id=a.id) AND NOT EXISTS(SELECT 1 FROM users u WHERE u.avatar_id=a.id) LIMIT 50)",
                (stamp - 86400000,),
            ),
            (
                "DELETE FROM attachments WHERE id IN (SELECT id FROM attachments a WHERE a.created_at<? AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.attachment_id=a.id) AND NOT EXISTS(SELECT 1 FROM users u WHERE u.avatar_id=a.id) AND NOT EXISTS(SELECT 1 FROM attachment_access aa WHERE aa.attachment_id=a.id) LIMIT 50)",
                (stamp - 86400000,),
            ),
        ]
    )
    print(
        "Local cleanup complete. Messages, referenced files, and durable events were preserved."
    )


if __name__ == "__main__":
    asyncio.run(main())
