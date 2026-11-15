"""Small WebRTC rooms: D1 owns state; existing user inboxes carry signaling hints.

No media is proxied by a Worker and no billable relay service is enabled.
All transitions have database guards, including a cross-room busy lock and capacity.
"""

import json
import uuid
from typing import Literal

from fastapi import Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.realtime import publish
from backend.security import now

LIMIT = 4
LEASE = 75_000
RING = 45_000
MAX_DURATION = 2 * 3600_000


class Device(BaseModel):
    client_id: str = Field(pattern=r"^[a-f0-9-]{36}$")


class Start(Device):
    conversation_id: str = Field(max_length=60)
    kind: Literal["voice", "video"]


class Media(Device):
    microphone: bool = True
    camera: bool = False
    sharing: bool = False


class Description(BaseModel):
    type: Literal["offer", "answer"]
    sdp: str = Field(max_length=32000)


class Candidate(BaseModel):
    candidate: str = Field(max_length=2048)
    sdpMid: str | None = Field(default=None, max_length=32)
    sdpMLineIndex: int | None = Field(default=None, ge=0, le=20)
    usernameFragment: str | None = Field(default=None, max_length=256)


class Signal(Device):
    target_id: str = Field(max_length=60)
    target_client: str = Field(pattern=r"^[a-f0-9-]{36}$")
    nonce: str = Field(pattern=r"^[a-f0-9-]{36}$")
    description: Description | None = None
    candidates: list[Candidate] = Field(default_factory=list, max_length=24)


def changed(results):
    return results[0].get("changes", results[0].get("meta", {}).get("changes", 0)) == 1


class Room:
    def __init__(self, store, scope):
        self.db, self.scope = store, scope

    async def notify(self, room, durable=True):
        people = await self.db.all(
            "SELECT user_id FROM call_participants WHERE call_id=?", (room["id"],)
        )
        ids = [p["user_id"] for p in people]
        if durable:
            await self.db.batch(
                [
                    (
                        "INSERT INTO events(user_id,kind,conversation_id,payload,created_at) VALUES(?,?,?,?,?)",
                        (
                            uid,
                            "call",
                            room["conversation_id"],
                            json.dumps({"call_id": room["id"]}),
                            now(),
                        ),
                    )
                    for uid in ids
                ]
            )
        await publish(self.scope, ids, {"kind": "call", "call_id": room["id"]})
        if durable:
            await publish(self.scope, ids)

    async def allowed(self, room, uid):
        if not await self.db.one(
            "SELECT 1 FROM members WHERE conversation_id=? AND user_id=?",
            (room["conversation_id"], uid),
        ):
            raise HTTPException(404, "Call not found")
        blocked = await self.db.one(
            "SELECT 1 FROM blocks b JOIN call_participants p ON p.call_id=? AND (p.state='joined' OR p.user_id=?) WHERE (b.blocker_id=? AND b.blocked_id=p.user_id) OR (b.blocked_id=? AND b.blocker_id=p.user_id)",
            (room["id"], room["created_by"], uid, uid),
        )
        if blocked:
            raise HTTPException(403, "Calling is unavailable for this conversation")

    async def get(self, call_id, uid):
        room = await self.db.one(
            "SELECT c.*,v.kind AS conversation_kind,v.name AS conversation_name FROM calls c JOIN conversations v ON v.id=c.conversation_id WHERE c.id=?",
            (call_id,),
        )
        if not room:
            raise HTTPException(404, "Call not found")
        await self.allowed(room, uid)
        return room

    async def finish(self, room, reason="completed", condition="1", args=()):
        stamp = min(now(), room["created_at"] + MAX_DURATION)
        if reason == "missed":
            stamp = min(stamp, room["ring_until"])
        result = await self.db.batch(
            [
                (
                    f"UPDATE calls SET ended_at=?,end_reason=? WHERE id=? AND ended_at IS NULL AND ({condition})",
                    (stamp, reason, room["id"], *args),
                ),
                (
                    "UPDATE call_participants SET state=CASE WHEN state='joined' THEN 'left' ELSE state END WHERE call_id=? AND EXISTS(SELECT 1 FROM calls WHERE id=? AND ended_at IS NOT NULL)",
                    (room["id"], room["id"]),
                ),
                (
                    "UPDATE messages SET text=(SELECT CASE WHEN kind='video' THEN 'Video call' ELSE 'Voice call' END || ' · ' || CASE WHEN answered_at IS NOT NULL THEN 'Completed' WHEN end_reason='declined' THEN 'Declined' ELSE 'Missed' END FROM calls WHERE id=?),call_data=(SELECT json_object('id',id,'kind',kind,'status',CASE WHEN answered_at IS NOT NULL THEN 'completed' WHEN end_reason='declined' THEN 'declined' ELSE 'missed' END,'answered_at',answered_at,'ended_at',ended_at,'participants',json((SELECT json_group_array(user_id) FROM call_participants WHERE call_id=calls.id AND client_id IS NOT NULL)),'duration',CASE WHEN answered_at IS NULL THEN 0 ELSE max(0,(ended_at-answered_at)/1000) END) FROM calls WHERE id=?) WHERE client_id=? AND EXISTS(SELECT 1 FROM calls WHERE id=? AND ended_at IS NOT NULL)",
                    (room["id"], room["id"], "call:" + room["id"], room["id"]),
                ),
                (
                    "DELETE FROM call_signals WHERE call_id=? AND EXISTS(SELECT 1 FROM calls WHERE id=? AND ended_at IS NOT NULL)",
                    (room["id"], room["id"]),
                ),
            ]
        )
        if changed(result):
            await self.notify(room)
        return changed(result)

    async def tidy(self, room):
        if room["ended_at"] is not None:
            return
        stamp = now()
        # A removed member, a blocked peer, or an abandoned browser cannot hold a room.
        result = await self.db.batch(
            [
                (
                    "UPDATE call_participants SET state='left' WHERE call_id=? AND state='joined' AND (last_seen<? OR NOT EXISTS(SELECT 1 FROM members WHERE conversation_id=? AND user_id=call_participants.user_id) OR EXISTS(SELECT 1 FROM blocks b JOIN call_participants p ON p.call_id=? AND p.state='joined' WHERE (b.blocker_id=call_participants.user_id AND b.blocked_id=p.user_id) OR (b.blocked_id=call_participants.user_id AND b.blocker_id=p.user_id)))",
                    (room["id"], stamp - LEASE, room["conversation_id"], room["id"]),
                )
            ]
        )
        if await self.finish(
            room,
            "missed" if room["answered_at"] is None else "completed",
            "created_at<? OR (answered_at IS NULL AND ring_until<?) OR (answered_at IS NOT NULL AND (SELECT count(*) FROM call_participants WHERE call_id=calls.id AND state='joined')<2) OR NOT EXISTS(SELECT 1 FROM call_participants WHERE call_id=calls.id AND state='joined')",
            (stamp - MAX_DURATION, stamp),
        ):
            return
        if changed(result):
            await self.notify(room)

    async def view(self, room):
        latest = await self.db.one("SELECT * FROM calls WHERE id=?", (room["id"],))
        people = await self.db.all(
            "SELECT p.*,u.name,u.username,u.color,u.avatar_id FROM call_participants p JOIN users u ON u.id=p.user_id WHERE p.call_id=? ORDER BY p.user_id",
            (room["id"],),
        )
        return {
            **latest,
            "conversation_kind": room.get("conversation_kind"),
            "conversation_name": room.get("conversation_name"),
            "participants": people,
            "max_participants": LIMIT,
        }


def install(app, current_user, db, rate_limit):
    user_dependency = Depends(current_user)
    store_dependency = Depends(db)

    @app.get("/api/calls")
    async def current(request: Request, user=user_dependency, store=store_dependency):
        service = Room(store, request.scope)
        rows = await store.all(
            "SELECT c.*,v.kind AS conversation_kind,v.name AS conversation_name FROM calls c JOIN conversations v ON v.id=c.conversation_id JOIN members m ON m.conversation_id=c.conversation_id WHERE m.user_id=? AND c.ended_at IS NULL ORDER BY c.created_at DESC LIMIT 4",
            (user["id"],),
        )
        result = []
        for room in rows:
            await service.tidy(room)
            try:
                await service.allowed(room, user["id"])
            except HTTPException:
                continue
            view = await service.view(room)
            if view["ended_at"] is None:
                result.append(view)
        return {
            "calls": result,
            "ice_servers": [
                {
                    "urls": [
                        "stun:stun.cloudflare.com:3478",
                        "stun:stun.l.google.com:19302",
                    ]
                }
            ],
            "relay_enabled": False,
        }

    @app.post("/api/calls", status_code=201)
    async def start(
        body: Start, request: Request, user=user_dependency, store=store_dependency
    ):
        await rate_limit(store, "calls-start:" + user["id"], 20, 3600)
        conversation = await store.one(
            "SELECT c.* FROM conversations c JOIN members m ON m.conversation_id=c.id WHERE c.id=? AND m.user_id=?",
            (body.conversation_id, user["id"]),
        )
        if not conversation:
            raise HTTPException(404, "Conversation not found")
        service = Room(store, request.scope)
        # Release stale busy locks in the user's previous rooms before claiming a new one.
        old = await store.all(
            "SELECT c.* FROM calls c JOIN call_participants p ON p.call_id=c.id WHERE p.user_id=? AND p.state='joined' AND c.ended_at IS NULL UNION SELECT * FROM calls WHERE conversation_id=? AND ended_at IS NULL",
            (user["id"], body.conversation_id),
        )
        for room in old:
            await service.tidy(room)
        people = await store.all(
            "SELECT m.user_id,EXISTS(SELECT 1 FROM call_participants p WHERE p.user_id=m.user_id AND p.state='joined') AS busy FROM members m WHERE m.conversation_id=? AND NOT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=m.user_id) OR (blocked_id=? AND blocker_id=m.user_id))",
            (body.conversation_id, user["id"], user["id"]),
        )
        if len(people) < 2:
            raise HTTPException(403, "No available participants in this conversation")
        if conversation["kind"] == "direct" and any(p["busy"] for p in people):
            raise HTTPException(
                409, "Someone is already in a call. Please try again later."
            )
        call_id, stamp = str(uuid.uuid4()), now()
        room = {
            "id": call_id,
            "conversation_id": body.conversation_id,
            "created_by": user["id"],
            "kind": body.kind,
            "conversation_kind": conversation["kind"],
            "conversation_name": conversation["name"],
        }
        metadata = json.dumps(
            {"id": call_id, "kind": body.kind, "status": "ringing", "duration": 0}
        )
        statements = [
            (
                "INSERT INTO calls(id,conversation_id,created_by,kind,created_at,ring_until) VALUES(?,?,?,?,?,?)",
                (
                    call_id,
                    body.conversation_id,
                    user["id"],
                    body.kind,
                    stamp,
                    stamp + RING,
                ),
            )
        ]
        statements += [
            (
                "INSERT INTO call_participants(call_id,user_id,state,client_id,last_seen,camera) VALUES(?,?,?,?,?,?)",
                (
                    call_id,
                    p["user_id"],
                    "joined"
                    if p["user_id"] == user["id"]
                    else "busy"
                    if p["busy"]
                    else "invited",
                    body.client_id if p["user_id"] == user["id"] else None,
                    stamp,
                    body.kind == "video" and p["user_id"] == user["id"],
                ),
            )
            for p in people
        ]
        statements += [
            (
                "INSERT INTO messages(conversation_id,sender_id,client_id,text,created_at,call_data) VALUES(?,?,?,?,?,?)",
                (
                    body.conversation_id,
                    user["id"],
                    "call:" + call_id,
                    ("Video" if body.kind == "video" else "Voice") + " call · Ringing",
                    stamp,
                    metadata,
                ),
            )
        ]
        try:
            await store.batch(statements)
        except Exception as error:
            if "UNIQUE" in str(error).upper():
                raise HTTPException(
                    409,
                    "There is already an active call. Join it or end your current call.",
                ) from error
            raise
        await service.notify(room)
        return await service.view(room)

    @app.post("/api/calls/{call_id}/join")
    async def join(
        call_id: str,
        body: Media,
        request: Request,
        user=user_dependency,
        store=store_dependency,
    ):
        service = Room(store, request.scope)
        room = await service.get(call_id, user["id"])
        await service.tidy(room)
        if (await store.one("SELECT ended_at FROM calls WHERE id=?", (call_id,)))[
            "ended_at"
        ] is not None:
            raise HTTPException(410, "This call has ended")
        existing = await store.one(
            "SELECT * FROM call_participants WHERE call_id=? AND user_id=?",
            (call_id, user["id"]),
        )
        if (
            existing
            and existing["state"] == "joined"
            and existing["client_id"] != body.client_id
        ):
            raise HTTPException(
                409, "You are already in this call on another tab or device"
            )
        try:
            result = await store.batch(
                [
                    (
                        "INSERT INTO call_participants(call_id,user_id,state,client_id,last_seen,microphone,camera,sharing) SELECT ?,?,'joined',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM calls WHERE id=? AND ended_at IS NULL) AND (SELECT count(*) FROM call_participants WHERE call_id=? AND state='joined' AND user_id<>?)<? ON CONFLICT(call_id,user_id) DO UPDATE SET state='joined',client_id=excluded.client_id,last_seen=excluded.last_seen,microphone=excluded.microphone,camera=excluded.camera,sharing=excluded.sharing",
                        (
                            call_id,
                            user["id"],
                            body.client_id,
                            now(),
                            body.microphone,
                            body.camera,
                            body.sharing,
                            call_id,
                            call_id,
                            user["id"],
                            LIMIT,
                        ),
                    ),
                    (
                        "UPDATE calls SET answered_at=COALESCE(answered_at,?) WHERE id=? AND ended_at IS NULL AND (SELECT count(*) FROM call_participants WHERE call_id=? AND state='joined')>=2",
                        (now(), call_id, call_id),
                    ),
                ]
            )
        except Exception as error:
            if "UNIQUE" in str(error).upper():
                raise HTTPException(409, "You are already in another call") from error
            raise
        if not changed(result):
            raise HTTPException(409, "This call is full (four people maximum)")
        await service.notify(room)
        return await service.view(room)

    @app.post("/api/calls/{call_id}/media")
    async def media(
        call_id: str,
        body: Media,
        request: Request,
        user=user_dependency,
        store=store_dependency,
    ):
        service = Room(store, request.scope)
        room = await service.get(call_id, user["id"])
        result = await store.batch(
            [
                (
                    "UPDATE call_participants SET microphone=?,camera=?,sharing=?,last_seen=? WHERE call_id=? AND user_id=? AND client_id=? AND state='joined' AND EXISTS(SELECT 1 FROM calls WHERE id=? AND ended_at IS NULL)",
                    (
                        body.microphone,
                        body.camera,
                        body.sharing,
                        now(),
                        call_id,
                        user["id"],
                        body.client_id,
                        call_id,
                    ),
                )
            ]
        )
        if not changed(result):
            raise HTTPException(409, "This call is no longer active on this device")
        await service.notify(room, durable=False)
        return {"ok": True}

    @app.post("/api/calls/{call_id}/decline")
    async def decline(
        call_id: str, request: Request, user=user_dependency, store=store_dependency
    ):
        service = Room(store, request.scope)
        room = await service.get(call_id, user["id"])
        await store.batch(
            [
                (
                    "UPDATE call_participants SET state='declined' WHERE call_id=? AND user_id=? AND state IN ('invited','busy')",
                    (call_id, user["id"]),
                )
            ]
        )
        if room["conversation_kind"] == "direct":
            await service.finish(
                room,
                "declined",
                "answered_at IS NULL AND EXISTS(SELECT 1 FROM call_participants WHERE call_id=calls.id AND user_id=? AND state='declined')",
                (user["id"],),
            )
        else:
            await service.notify(room)
        return {"ok": True}

    @app.post("/api/calls/{call_id}/leave")
    async def leave(
        call_id: str,
        body: Device,
        request: Request,
        user=user_dependency,
        store=store_dependency,
    ):
        # Permit releasing a lease even when membership was removed or a peer blocked.
        service = Room(store, request.scope)
        room = await store.one(
            "SELECT c.*,v.kind AS conversation_kind FROM calls c JOIN conversations v ON v.id=c.conversation_id WHERE c.id=?",
            (call_id,),
        )
        if not room:
            raise HTTPException(404, "Call not found")
        result = await store.batch(
            [
                (
                    "UPDATE call_participants SET state='left' WHERE call_id=? AND user_id=? AND client_id=? AND state='joined'",
                    (call_id, user["id"], body.client_id),
                )
            ]
        )
        if changed(result):
            if room["conversation_kind"] == "direct" or room["answered_at"] is None:
                await service.finish(
                    room, "completed" if room["answered_at"] else "cancelled"
                )
            else:
                await service.tidy(room)
                await service.notify(room)
        return {"ok": True}

    @app.get("/api/calls/{call_id}/sync")
    async def sync(
        call_id: str,
        request: Request,
        client_id: str = Query(pattern=r"^[a-f0-9-]{36}$"),
        after: int = Query(default=0, ge=0),
        user=user_dependency,
        store=store_dependency,
    ):
        service = Room(store, request.scope)
        room = await service.get(call_id, user["id"])
        # Only this accepted device can read SDP/ICE or renew its participant lease.
        await store.batch(
            [
                (
                    "UPDATE call_participants SET last_seen=? WHERE call_id=? AND user_id=? AND client_id=? AND state='joined'",
                    (now(), call_id, user["id"], client_id),
                ),
                ("DELETE FROM call_signals WHERE created_at<?", (now() - 120_000,)),
            ]
        )
        await service.tidy(room)
        signals = await store.all(
            "SELECT s.* FROM call_signals s JOIN call_participants p ON p.call_id=s.call_id AND p.user_id=s.target_id AND p.client_id=s.target_client AND p.state='joined' WHERE s.call_id=? AND s.target_id=? AND s.target_client=? AND s.id>? ORDER BY s.id LIMIT 200",
            (call_id, user["id"], client_id, after),
        )
        return {
            "call": await service.view(room),
            "signals": [{**s, "payload": json.loads(s["payload"])} for s in signals],
            "cursor": signals[-1]["id"] if signals else after,
            "has_more": len(signals) == 200,
        }

    @app.post("/api/calls/{call_id}/signal")
    async def signal(
        call_id: str,
        body: Signal,
        request: Request,
        user=user_dependency,
        store=store_dependency,
    ):
        await rate_limit(store, "call-signal:" + user["id"], 1500, 300)
        service = Room(store, request.scope)
        room = await service.get(call_id, user["id"])
        if room["ended_at"] is not None:
            raise HTTPException(410, "This call has ended")
        await service.allowed(room, body.target_id)
        if body.target_id == user["id"] or (
            not body.description and not body.candidates
        ):
            raise HTTPException(422, "Invalid signaling target or empty payload")
        peers = await store.all(
            "SELECT * FROM call_participants WHERE call_id=? AND state='joined' AND last_seen>? AND ((user_id=? AND client_id=?) OR (user_id=? AND client_id=?))",
            (
                call_id,
                now() - LEASE,
                user["id"],
                body.client_id,
                body.target_id,
                body.target_client,
            ),
        )
        if len(peers) != 2:
            raise HTTPException(403, "Both devices must have accepted this call")
        data = body.model_dump(include={"description", "candidates"}, exclude_none=True)
        await store.batch(
            [
                (
                    "INSERT OR IGNORE INTO call_signals(call_id,sender_id,sender_client,target_id,target_client,nonce,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        call_id,
                        user["id"],
                        body.client_id,
                        body.target_id,
                        body.target_client,
                        body.nonce,
                        json.dumps(data),
                        now(),
                    ),
                )
            ]
        )
        await publish(
            request.scope, [body.target_id], {"kind": "call", "call_id": call_id}
        )
        return {"ok": True}
