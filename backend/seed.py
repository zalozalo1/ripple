"""Explicitly local, idempotent sample accounts. Never imported by the application."""

import asyncio
import base64
import math
import os
import struct
import uuid
import zlib
from backend.db import database
from backend.security import now, password_hash

DEMO_PASSWORD = "Ripple-demo-2026!"


def landscape(variant):
    width, height = 600, 400
    rows = bytearray()
    palettes = [
        ((218, 219, 188), (122, 147, 124), (62, 92, 73)),
        ((232, 207, 177), (164, 150, 108), (89, 117, 92)),
        ((211, 216, 219), (138, 153, 150), (82, 112, 107)),
    ]
    sky, hill, front = palettes[variant % 3]
    for y in range(height):
        rows.append(0)
        for x in range(width):
            noise = ((x * 7 + y * 19) % 13 - 6) * 0.5
            color = tuple(int(c + (1 - y / height) * 12) for c in sky)
            if (x - width * 0.76) ** 2 + (y - height * 0.24) ** 2 < 32**2:
                color = (240, 225, 186)
            if (
                y
                > height * 0.57
                + math.sin(x / 95 + variant) * 32
                + math.cos(x / 43) * 12
            ):
                color = hill
            if y > height * 0.77 + math.sin(x / 130 + variant) * 29:
                color = front
            if (
                variant == 2
                and y > height * 0.67
                and x > width * 0.12 + math.sin(y / 35) * 30
                and x < width * 0.85 + math.sin(y / 50) * 25
            ):
                color = (176 - y // 16, 187 - y // 20, 179 - y // 22)
            rows.extend(max(0, min(255, int(c + noise))) for c in color)

    def chunk(name, data):
        return (
            struct.pack("!I", len(data))
            + name
            + data
            + struct.pack("!I", zlib.crc32(name + data) & 0xFFFFFFFF)
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack("!2I5B", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(rows)))
        + chunk(b"IEND", b"")
    )


async def main():
    if os.getenv("APP_ENV") == "production":
        raise SystemExit("Demo data is disabled in production.")
    store = database()
    await store.batch([('UPDATE users SET email_verified_at=? WHERE email LIKE ? AND email_verified_at IS NULL', (now(), '%@ripple.local'))])
    if await store.one("SELECT id FROM users WHERE username='alex'"):
        print("Local demo is ready. alex / Ripple-demo-2026!")
        return
    stamp = now()
    password = await password_hash(DEMO_PASSWORD)
    people = [
        (
            "alex",
            "Alex Morgan",
            "#839b82",
            "Collecting little moments. Usually with a coffee. ☕",
        ),
        (
            "jamie",
            "Jamie Chen",
            "#c2967b",
            "Designing things. Taking the scenic route.",
        ),
        ("sofia", "Sofia Rivera", "#a298b6", "More outside, less online. 🌿"),
        ("oliver", "Oliver Park", "#94a3b5", "Good coffee. Better company."),
        ("mia", "Mia Thompson", "#bd969d", "A little bit of everything. ✨"),
        ("leo", "Leo Bennett", "#c0ab78", "Making room for good things."),
    ]
    ids = {name: str(uuid.uuid4()) for name, *_ in people}
    await store.batch(
        [
            (
                "INSERT INTO users(id,email,username,name,password,color,bio,last_active,created_at,email_verified_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (
                    ids[handle],
                    f"{handle}@ripple.local",
                    handle,
                    name,
                    password,
                    color,
                    bio,
                    stamp - ((i + 1) * 150000),
                    stamp - 86400000 * 8,
                    stamp,
                ),
            )
            for i, (handle, name, color, bio) in enumerate(people)
        ]
    )
    conversations = [
        (
            "weekend",
            "group",
            "The weekend people",
            ["alex", "jamie", "sofia", "oliver"],
        ),
        ("jamie", "direct", "", ["alex", "jamie"]),
        ("sofia", "direct", "", ["alex", "sofia"]),
        ("studio", "group", "The little studio", ["alex", "mia", "leo"]),
        ("oliver", "direct", "", ["alex", "oliver"]),
        ("mia", "direct", "", ["alex", "mia"]),
    ]
    cids = {key: str(uuid.uuid4()) for key, *_ in conversations}
    for key, kind, name, members in conversations:
        cid = cids[key]
        pair = ":".join(sorted(ids[p] for p in members)) if kind == "direct" else None
        await store.batch(
            [
                (
                    "INSERT INTO conversations VALUES(?,?,?,?,?,?)",
                    (cid, kind, name, pair, ids["alex"], stamp - 86400000 * 7),
                )
            ]
            + [
                (
                    "INSERT INTO members(conversation_id,user_id,role,pinned) VALUES(?,?,?,?)",
                    (
                        cid,
                        ids[p],
                        "admin" if p == "alex" else "member",
                        int(key in ("weekend", "jamie") and p == "alex"),
                    ),
                )
                for p in members
            ]
        )
    samples = [
        ("mia", "mia", "Your playlist has been on repeat all morning. 🎶", -86400000),
        ("oliver", "oliver", "Same time next week? Coffee’s on me.", -72000000),
        (
            "studio",
            "leo",
            "The new direction feels really good. Nice work, team ✨",
            -54000000,
        ),
        ("sofia", "sofia", "A small reminder to go outside today 🌿", -26000000),
        (
            "jamie",
            "jamie",
            "Found the perfect little café for our next catch-up ☕",
            -7200000,
        ),
        ("jamie", "alex", "Already looking forward to it!", -7000000),
        ("jamie", "jamie", "Saturday morning? The pastries look incredible.", -3600000),
        (
            "weekend",
            "sofia",
            "Okay, I think I found our spot for the weekend 🌿",
            -3600000,
        ),
        ("weekend", "jamie", "Wait. That looks like exactly what we need.", -3500000),
        (
            "weekend",
            "alex",
            "A little fresh air, good food, and absolutely no plans? Count me in.",
            -3400000,
        ),
        (
            "weekend",
            "oliver",
            "I can bring the coffee. Very important contribution. ☕",
            -3300000,
        ),
        (
            "weekend",
            "sofia",
            "And I’ll bring the camera. The light out there is unreal.",
            -3200000,
        ),
        (
            "weekend",
            "alex",
            "This is already my favorite plan of the week. 🤍",
            -3100000,
        ),
    ]
    for key, sender, text, offset in samples:
        await store.batch(
            [
                (
                    "INSERT INTO messages(conversation_id,sender_id,client_id,text,created_at) VALUES(?,?,?,?,?)",
                    (cids[key], ids[sender], str(uuid.uuid4()), text, stamp + offset),
                )
            ]
        )
    aid_list = []
    for variant, name in enumerate(
        [
            "The quiet way out.png",
            "A slower kind of morning.png",
            "Somewhere by the water.png",
        ]
    ):
        aid = str(uuid.uuid4())
        content = landscape(variant)
        aid_list.append(aid)
        await store.batch(
            [
                (
                    "INSERT INTO attachments VALUES(?,?,?,?,?,?)",
                    (
                        aid,
                        ids["sofia"],
                        name,
                        "image/png",
                        len(content),
                        stamp - 3000000,
                    ),
                ),
                (
                    "INSERT INTO attachment_chunks VALUES(?,?,?)",
                    (aid, 0, base64.b64encode(content).decode()),
                ),
                ("INSERT INTO attachment_access VALUES(?,?)", (aid, cids["weekend"])),
            ]
        )
        await store.batch(
            [
                (
                    "INSERT INTO messages(conversation_id,sender_id,client_id,text,attachment_id,created_at) VALUES(?,?,?,?,?,?)",
                    (
                        cids["weekend"],
                        ids["sofia"],
                        str(uuid.uuid4()),
                        "A few little previews of our escape." if variant == 0 else "",
                        aid,
                        stamp - 3000000 + variant * 1000,
                    ),
                )
            ]
        )
    last = await store.one(
        "SELECT max(id) AS id FROM messages WHERE conversation_id=?", (cids["weekend"],)
    )
    await store.batch(
        [
            (
                "INSERT INTO messages(conversation_id,sender_id,client_id,text,reply_id,created_at) VALUES(?,?,?,?,?,?)",
                (
                    cids["weekend"],
                    ids["jamie"],
                    str(uuid.uuid4()),
                    "Saving these for when Monday happens 😂",
                    last["id"],
                    stamp - 2400000,
                ),
            ),
            (
                "INSERT INTO messages(conversation_id,sender_id,client_id,text,created_at) VALUES(?,?,?,?,?)",
                (
                    cids["weekend"],
                    ids["sofia"],
                    str(uuid.uuid4()),
                    "Somewhere with no notifications. Except from you lot. 💚",
                    stamp - 1800000,
                ),
            ),
        ]
    )
    await store.batch(
        [
            (
                "UPDATE members SET last_read=(SELECT COALESCE(max(id),0) FROM messages WHERE conversation_id=members.conversation_id)-CASE WHEN user_id=? THEN 1 ELSE 0 END,last_delivered=(SELECT COALESCE(max(id),0) FROM messages WHERE conversation_id=members.conversation_id)",
                (ids["alex"],),
            ),
            ("INSERT INTO reactions VALUES(?,?,?)", (last["id"], ids["alex"], "❤️")),
            ("INSERT INTO reactions VALUES(?,?,?)", (last["id"], ids["oliver"], "❤️")),
        ]
    )
    print(
        "Local demo created. Sign in as alex, jamie, sofia, oliver, mia, or leo. Password: Ripple-demo-2026!"
    )


if __name__ == "__main__":
    asyncio.run(main())
