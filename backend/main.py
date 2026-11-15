import base64
import json
import os
import re
import secrets
import uuid
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import (
    FastAPI,
    Depends,
    HTTPException,
    Request,
    Response,
    UploadFile,
    File,
    WebSocket,
    WebSocketDisconnect,
    Query,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.db import database
from backend.security import now, token_hash, password_hash, DUMMY_PASSWORD_HASH
from backend.realtime import hub, publish
from backend.calls import install as install_calls
from backend import verification
from backend.mail import send_mail, MailDeliveryError

COOKIE = "ripple_session"
SESSION_AGE = 30 * 86400
COLORS = ["#8b7beb", "#6f9f8e", "#cb8c71", "#778fc0", "#b37ba6"]


def setting(scope, key, default=""):
    env = scope.get("env")
    return (
        str(getattr(env, key, default)) if env is not None else os.getenv(key, default)
    )


def client_address(request):
    # Cloudflare supplies this trusted edge header; ASGI may have no TCP client.
    if "env" in request.scope:
        return request.headers.get("cf-connecting-ip") or "local-worker"
    return request.client.host if request.client else "unknown"


@asynccontextmanager
async def lifespan(app):
    yield


app = FastAPI(title="Ripple API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("APP_ORIGIN", "http://127.0.0.1:3000")],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)


@app.middleware("http")
async def security_headers(request, call_next):
    origin = request.headers.get("origin")
    allowed = setting(request.scope, "APP_ORIGIN", "http://127.0.0.1:3000")
    if (
        request.method in ("POST", "PATCH", "DELETE", "PUT")
        and origin
        and origin != allowed
    ):
        return JSONResponse({"detail": "Origin is not allowed"}, status_code=403)
    if request.method in ("POST", "PATCH", "PUT"):
        maximum = 2_400_000 if request.url.path == "/api/attachments" else 100_000
        try:
            if int(request.headers.get("content-length", "0")) > maximum:
                return JSONResponse({"detail": "Request is too large"}, status_code=413)
        except ValueError:
            return JSONResponse({"detail": "Invalid content length"}, status_code=400)
        chunks, size = [], 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > maximum:
                return JSONResponse({"detail": "Request is too large"}, status_code=413)
            chunks.append(chunk)
        request._body = b"".join(chunks)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Cache-Control"] = "no-store"
    if origin == allowed:
        response.headers["Access-Control-Allow-Origin"] = allowed
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"
    return response


def db(request: Request):
    return database(request.scope)


async def current_user(request: Request, store=Depends(db)):
    token = request.cookies.get(COOKIE, "")
    user = await store.one(
        "SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>?",
        (token_hash(token), now()),
    )
    if not user:
        raise HTTPException(401, "Please sign in to continue")
    return user


async def public_user(store, user, own=False):
    fields = ("id", "username", "name", "avatar_id", "color", "bio")
    result = {key: user[key] for key in fields}
    result["last_active"] = user["last_active"] if user["show_presence"] else None
    result["online"] = bool(user["show_presence"] and user["online_until"] > now())
    if own:
        result["email_verified"] = user["email_verified_at"] is not None
        result.update(
            {
                key: user[key]
                for key in (
                    "email",
                    "show_presence",
                    "read_receipts",
                    "notifications",
                    "sounds",
                )
            }
        )
    return result


async def rate_limit(store, key, limit=30, seconds=60):
    timestamp = now()
    await store.batch(
        [
            (
                "INSERT INTO rate_limits(key,count,reset_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN reset_at<? THEN 1 ELSE count+1 END, reset_at=CASE WHEN reset_at<? THEN excluded.reset_at ELSE reset_at END",
                (key, timestamp + seconds * 1000, timestamp, timestamp),
            )
        ]
    )
    value = await store.one("SELECT count FROM rate_limits WHERE key=?", (key,))
    if value["count"] > limit:
        raise HTTPException(429, "A little too fast. Please try again shortly.")


async def member(store, conversation_id, user_id):
    row = await store.one(
        "SELECT m.*,c.kind,c.created_by FROM members m JOIN conversations c ON c.id=m.conversation_id WHERE m.conversation_id=? AND m.user_id=?",
        (conversation_id, user_id),
    )
    if not row:
        raise HTTPException(404, "Conversation not found")
    return row


async def recipients(store, conversation_id):
    return [
        r["user_id"]
        for r in await store.all(
            "SELECT user_id FROM members WHERE conversation_id=?", (conversation_id,)
        )
    ]


async def allow_interaction(store, conversation_id, user_id):
    blocked = await store.one(
        "SELECT 1 FROM conversations c JOIN members m ON m.conversation_id=c.id AND m.user_id<>? JOIN blocks b ON (b.blocker_id=? AND b.blocked_id=m.user_id) OR (b.blocked_id=? AND b.blocker_id=m.user_id) WHERE c.id=? AND c.kind='direct' LIMIT 1",
        (user_id, user_id, user_id, conversation_id),
    )
    if blocked:
        raise HTTPException(403, "Messaging is unavailable for this conversation")


def event_statements(users, kind="conversation", conversation_id=None, payload=None):
    return [
        (
            "INSERT INTO events(user_id,kind,conversation_id,payload,created_at) VALUES(?,?,?,?,?)",
            (uid, kind, conversation_id, json.dumps(payload or {}), now()),
        )
        for uid in set(users)
    ]


async def change(
    store,
    request,
    statements,
    users,
    kind="conversation",
    conversation_id=None,
    payload=None,
):
    await store.batch(
        statements + event_statements(users, kind, conversation_id, payload)
    )
    await publish(request.scope, users)


class Register(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    username: str = Field(pattern=r"^[a-zA-Z0-9_]{3,24}$")
    name: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=10, max_length=128)


class Login(BaseModel):
    login: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)


async def create_session(store, response, request, user_id):
    token = secrets.token_urlsafe(32)
    await store.batch(
        [
            (
                "INSERT INTO sessions VALUES(?,?,?,?)",
                (token_hash(token), user_id, now() + SESSION_AGE * 1000, now()),
            ),
            ("UPDATE users SET last_active=? WHERE id=?", (now(), user_id)),
        ]
    )
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_AGE,
        httponly=True,
        secure=setting(request.scope, "COOKIE_SECURE", "false") == "true",
        samesite="lax",
        path="/",
    )


@app.get("/api/health")
async def health(store=Depends(db)):
    await store.one("SELECT 1")
    return {"status": "ok", "version": "1.0.0"}


async def mail_budget(store, email):
    await rate_limit(store, "mail-recipient:" + email, 5, 3600)
    await rate_limit(store, "mail-hourly", 40, 3600)
    await rate_limit(store, "mail-daily", 200, 86400)


@app.post("/api/auth/register", status_code=202)
async def register(
    body: Register, request: Request, response: Response, store=Depends(db)
):
    await rate_limit(
        store,
        "register:" + client_address(request),
        10 if setting(request.scope, "APP_ENV", "development") == "production" else 200,
        3600,
    )
    email, username = body.email.strip().lower(), body.username.lower()
    if (
        not re.fullmatch(
            r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}",
            email,
        )
        or not body.name.strip()
    ):
        raise HTTPException(422, "Enter a valid email address and name")
    if await store.one(
        "SELECT id FROM users WHERE email=? OR username=?", (email, username)
    ):
        raise HTTPException(409, "This email or username is already registered")
    password = await password_hash(body.password, cloud="env" in request.scope)
    await mail_budget(store, email)
    return await verification.start(
        store,
        request.scope,
        email,
        username=username,
        name=body.name.strip(),
        password=password,
    )


class VerifyEmail(BaseModel):
    verification_token: str = Field(min_length=30, max_length=100)
    code: str = Field(pattern=r"^[0-9]{6}$")


class ResendEmail(BaseModel):
    verification_token: str = Field(min_length=30, max_length=100)


@app.post("/api/auth/resend-verification")
async def resend_verification(body: ResendEmail, request: Request, store=Depends(db)):
    await rate_limit(store, "resend:" + client_address(request), 20, 3600)
    row = await store.one(
        "SELECT * FROM verification_challenges WHERE token_hash=?",
        (token_hash(body.verification_token),),
    )
    if not row:
        raise HTTPException(410, "This registration has expired. Please start again.")
    if row["next_send_at"] > now():
        raise HTTPException(429, "Please wait before requesting another code.")
    await mail_budget(store, row["email"])
    return await verification.resend(store, request.scope, body.verification_token)


@app.post("/api/auth/verify-email")
async def verify_email(
    body: VerifyEmail, request: Request, response: Response, store=Depends(db)
):
    await rate_limit(store, "verify:" + client_address(request), 60, 3600)
    pending = await verification.check(store, body.verification_token, body.code)
    hashed, claim = token_hash(body.verification_token), str(uuid.uuid4())
    result = await store.batch(
        [
            (
                "UPDATE verification_challenges SET claim_id=? WHERE token_hash=? AND code_hash=? AND claim_id IS NULL AND expires_at>? AND attempts<=5",
                (claim, hashed, pending["code_hash"], now()),
            )
        ]
    )
    if not verification.changed(result):
        raise HTTPException(
            409, "This code was already used or replaced. Use the newest email."
        )
    uid = pending["user_id"] or str(uuid.uuid4())
    recovery_key = None if pending["user_id"] else secrets.token_urlsafe(32)
    guard = "EXISTS(SELECT 1 FROM verification_challenges WHERE token_hash=? AND claim_id=?)"
    if pending["user_id"]:
        statements = [
            (
                f"UPDATE users SET email_verified_at=? WHERE id=? AND email=? AND {guard}",
                (now(), uid, pending["email"], hashed, claim),
            )
        ]
    else:
        statements = [
            (
                f"INSERT INTO users(id,email,username,name,password,color,last_active,created_at,email_verified_at) SELECT ?,?,?,?,?,?,?,?,? WHERE {guard}",
                (
                    uid,
                    pending["email"],
                    pending["username"],
                    pending["name"],
                    pending["password"],
                    secrets.choice(COLORS),
                    now(),
                    now(),
                    now(),
                    hashed,
                    claim,
                ),
            ),
            (
                f"INSERT INTO recovery_keys SELECT ?,?,? WHERE {guard}",
                (uid, token_hash(recovery_key), now(), hashed, claim),
            ),
        ]
    try:
        await store.batch(
            statements
            + [
                (
                    "DELETE FROM verification_challenges WHERE token_hash=? AND claim_id=?",
                    (hashed, claim),
                )
            ]
        )
    except Exception as exc:
        await store.batch(
            [
                (
                    "UPDATE verification_challenges SET claim_id=NULL WHERE token_hash=? AND claim_id=?",
                    (hashed, claim),
                )
            ]
        )
        if "UNIQUE" in str(exc).upper():
            raise HTTPException(
                409,
                "This email or username was just registered. Please start again with another.",
            ) from exc
        raise
    user = await store.one("SELECT * FROM users WHERE id=?", (uid,))
    if not user or user["email_verified_at"] is None:
        raise HTTPException(409, "Verification changed. Please sign in again.")
    await create_session(store, response, request, uid)
    result = await public_user(store, user, True)
    if recovery_key:
        result["recovery_key"] = recovery_key
    return result


@app.post("/api/auth/login")
async def login(body: Login, request: Request, response: Response, store=Depends(db)):
    identity = body.login.strip().lower()
    await rate_limit(
        store,
        "login:" + identity,
        15 if setting(request.scope, "APP_ENV", "development") == "production" else 100,
        300,
    )
    user = await store.one(
        "SELECT * FROM users WHERE email=? OR username=?", (identity, identity)
    )
    # A dummy hash keeps unknown-user checks close to normal authentication cost.
    encoded = user["password"] if user else DUMMY_PASSWORD_HASH
    valid = await password_hash(body.password, encoded, cloud="env" in request.scope)
    if not user or not valid:
        raise HTTPException(401, "Email, username, or password is incorrect")
    if user["email_verified_at"] is None:
        await mail_budget(store, user["email"])
        return await verification.start(
            store, request.scope, user["email"], user_id=user["id"]
        )
    await create_session(store, response, request, user["id"])
    return await public_user(store, user, True)


@app.post("/api/auth/logout")
async def logout(request: Request, response: Response, store=Depends(db)):
    await store.batch(
        [
            (
                "DELETE FROM sessions WHERE token_hash=?",
                (token_hash(request.cookies.get(COOKIE, "")),),
            )
        ]
    )
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/me")
async def me(user=Depends(current_user), store=Depends(db)):
    return await public_user(store, user, True)


@app.post("/api/auth/logout-all")
async def logout_all(
    request: Request, response: Response, user=Depends(current_user), store=Depends(db)
):
    await store.batch([("DELETE FROM sessions WHERE user_id=?", (user["id"],))])
    response.delete_cookie(COOKIE, path="/")
    await publish(request.scope, [user["id"]], {"kind": "auth"})
    return {"ok": True}


class Profile(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    username: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_]{3,24}$")
    bio: str | None = Field(default=None, max_length=160)
    avatar_id: str | None = None
    show_presence: bool | None = None
    read_receipts: bool | None = None
    notifications: bool | None = None
    sounds: bool | None = None


@app.patch("/api/me")
async def update_profile(
    body: Profile, request: Request, user=Depends(current_user), store=Depends(db)
):
    values = body.model_dump(exclude_unset=True)
    if "avatar_id" in values and values["avatar_id"]:
        image = await store.one(
            "SELECT * FROM attachments WHERE id=? AND owner_id=?",
            (values["avatar_id"], user["id"]),
        )
        if not image or image["mime"] not in (
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
        ):
            raise HTTPException(422, "Choose an uploaded profile image")
    if values.get("name") is not None:
        values["name"] = values["name"].strip()
        if not values["name"]:
            raise HTTPException(422, "Name cannot be empty")
    if values.get("username"):
        values["username"] = values["username"].lower()
        if await store.one(
            "SELECT id FROM users WHERE username=? AND id<>?",
            (values["username"], user["id"]),
        ):
            raise HTTPException(409, "That username is taken")
    if any(v is None for k, v in values.items() if k != "avatar_id"):
        raise HTTPException(422, "Profile fields cannot be null")
    if values:
        peers = await store.all(
            "SELECT DISTINCT b.user_id FROM members a JOIN members b ON a.conversation_id=b.conversation_id WHERE a.user_id=?",
            (user["id"],),
        )
        await change(
            store,
            request,
            [
                (
                    f"UPDATE users SET {','.join(k + '=?' for k in values)} WHERE id=?",
                    (*values.values(), user["id"]),
                )
            ],
            [r["user_id"] for r in peers] + [user["id"]],
            "profile",
        )
    return await public_user(
        store, await store.one("SELECT * FROM users WHERE id=?", (user["id"],)), True
    )


class RecoveryRequest(BaseModel):
    email: str = Field(max_length=254)


class RecoveryReset(BaseModel):
    token: str = Field(max_length=128)
    password: str = Field(min_length=10, max_length=128)


class KeyReset(BaseModel):
    email: str = Field(max_length=254)
    recovery_key: str = Field(min_length=20, max_length=128)
    password: str = Field(min_length=10, max_length=128)


@app.post("/api/auth/recover-key")
async def recover_key(body: KeyReset, request: Request, store=Depends(db)):
    await rate_limit(store, "recovery-key:" + body.email.lower(), 5, 3600)
    row = await store.one(
        "SELECT k.user_id,k.token_hash FROM recovery_keys k JOIN users u ON u.id=k.user_id WHERE u.email=? AND k.token_hash=?",
        (body.email.strip().lower(), token_hash(body.recovery_key)),
    )
    if not row:
        raise HTTPException(400, "Email or recovery key is incorrect")
    password = await password_hash(body.password, cloud="env" in request.scope)
    replacement = secrets.token_urlsafe(32)
    await store.batch(
        [
            (
                "UPDATE users SET password=? WHERE id=? AND EXISTS(SELECT 1 FROM recovery_keys WHERE user_id=? AND token_hash=?)",
                (password, row["user_id"], row["user_id"], row["token_hash"]),
            ),
            (
                "UPDATE recovery_keys SET token_hash=?,created_at=? WHERE user_id=? AND token_hash=?",
                (token_hash(replacement), now(), row["user_id"], row["token_hash"]),
            ),
            ("DELETE FROM sessions WHERE user_id=?", (row["user_id"],)),
            ("DELETE FROM recovery WHERE user_id=?", (row["user_id"],)),
        ]
    )
    active = await store.one(
        "SELECT token_hash FROM recovery_keys WHERE user_id=?", (row["user_id"],)
    )
    if active["token_hash"] != token_hash(replacement):
        raise HTTPException(409, "The recovery key has already been used")
    await publish(request.scope, [row["user_id"]], {"kind": "auth"})
    return {"recovery_key": replacement}


@app.post("/api/auth/recover")
async def recover(body: RecoveryRequest, request: Request, store=Depends(db)):
    await rate_limit(store, "recovery:" + body.email.lower(), 3, 3600)
    user = await store.one(
        "SELECT id FROM users WHERE email=?", (body.email.strip().lower(),)
    )
    if user:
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
        await mail_budget(store, body.email.strip().lower())
        link = (
            setting(request.scope, "APP_ORIGIN", "http://127.0.0.1:3000")
            + "/?reset="
            + token
        )
        try:
            await send_mail(
                request.scope,
                store,
                body.email.strip().lower(),
                "Reset your Ripple password",
                f"Reset your Ripple password using this private link:\n\n{link}\n\nIt expires in 30 minutes. If you did not request it, ignore this email.",
            )
        except MailDeliveryError:
            pass
    return {
        "message": "If this address is registered, a recovery link will be sent. Check your inbox and spam folder."
    }


@app.post("/api/auth/reset")
async def reset(body: RecoveryReset, request: Request, store=Depends(db)):
    await rate_limit(store, "reset:" + client_address(request), 10, 300)
    recovery = await store.one(
        "SELECT * FROM recovery WHERE token_hash=? AND expires_at>?",
        (token_hash(body.token), now()),
    )
    if not recovery:
        raise HTTPException(400, "This recovery link is invalid or has expired")
    password = await password_hash(body.password, cloud="env" in request.scope)
    # Consumption is conditional; concurrent attempts cannot both reset the password.
    await store.batch(
        [
            (
                "UPDATE users SET password=? WHERE id=? AND EXISTS(SELECT 1 FROM recovery WHERE token_hash=? AND expires_at>?)",
                (password, recovery["user_id"], recovery["token_hash"], now()),
            ),
            ("DELETE FROM sessions WHERE user_id=?", (recovery["user_id"],)),
            ("DELETE FROM recovery WHERE user_id=?", (recovery["user_id"],)),
        ]
    )
    await publish(request.scope, [recovery["user_id"]], {"kind": "auth"})
    return {"ok": True}


@app.get("/api/users")
async def search_users(
    q: str = Query(default="", max_length=80),
    user=Depends(current_user),
    store=Depends(db),
):
    term = search_pattern(q)
    rows = await store.all(
        "SELECT * FROM users WHERE id<>? AND (name LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\') AND NOT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=users.id AND blocked_id=?) OR (blocked_id=users.id AND blocker_id=?)) ORDER BY name LIMIT 30",
        (user["id"], term, term, user["id"], user["id"]),
    )
    return [await public_user(store, row) for row in rows]


def search_pattern(query):
    pattern = (
        "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    )
    if len(pattern.encode()) > 50:
        raise HTTPException(422, "Try a shorter search")
    return pattern


@app.get("/api/blocks")
async def blocks(user=Depends(current_user), store=Depends(db)):
    rows = await store.all(
        "SELECT u.* FROM users u JOIN blocks b ON b.blocked_id=u.id WHERE b.blocker_id=?",
        (user["id"],),
    )
    return [await public_user(store, row) for row in rows]


@app.post("/api/blocks/{user_id}")
async def block(
    user_id: str, request: Request, user=Depends(current_user), store=Depends(db)
):
    if user_id == user["id"] or not await store.one(
        "SELECT id FROM users WHERE id=?", (user_id,)
    ):
        raise HTTPException(404, "User not found")
    await change(
        store,
        request,
        [("INSERT OR IGNORE INTO blocks VALUES(?,?)", (user["id"], user_id))],
        [user["id"], user_id],
        "profile",
    )
    return {"ok": True}


@app.delete("/api/blocks/{user_id}")
async def unblock(
    user_id: str, request: Request, user=Depends(current_user), store=Depends(db)
):
    await change(
        store,
        request,
        [
            (
                "DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?",
                (user["id"], user_id),
            )
        ],
        [user["id"], user_id],
        "profile",
    )
    return {"ok": True}


async def conversation_data(store, row, user_id):
    cid = row["id"]
    people = await store.all(
        "SELECT u.*,m.role,m.last_read,m.last_delivered FROM members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=?",
        (cid,),
    )
    row["members"] = []
    for person in people:
        view = await public_user(store, person)
        view.update({k: person[k] for k in ("role", "last_delivered")})
        view["last_read"] = person["last_read"] if person["read_receipts"] else 0
        row["members"].append(view)
    own = await member(store, cid, user_id)
    row.update(
        {
            k: own[k]
            for k in ("pinned", "muted", "archived", "last_read", "deleted_until")
        }
    )
    row["latest"] = await store.one(
        "SELECT m.* FROM messages m WHERE conversation_id=? AND id>? AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=m.id AND h.user_id=?) ORDER BY id DESC LIMIT 1",
        (cid, own["deleted_until"], user_id),
    )
    row["unread"] = (
        await store.one(
            "SELECT count(*) AS n FROM messages m WHERE conversation_id=? AND sender_id<>? AND id>? AND deleted=0 AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=m.id AND h.user_id=?)",
            (cid, user_id, max(own["last_read"], own["deleted_until"]), user_id),
        )
    )["n"]
    other_ids = [p["id"] for p in people if p["id"] != user_id]
    row["blocked"] = False
    if row["kind"] == "direct" and other_ids:
        row["blocked"] = bool(
            await store.one(
                "SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
                (user_id, other_ids[0], other_ids[0], user_id),
            )
        )
    return row


@app.get("/api/conversations")
async def conversations(user=Depends(current_user), store=Depends(db)):
    rows = await store.all(
        "SELECT c.*,m.pinned,m.muted,m.archived,m.last_read,m.deleted_until FROM conversations c JOIN members m ON m.conversation_id=c.id WHERE m.user_id=? AND (m.deleted_until=0 OR EXISTS(SELECT 1 FROM messages x WHERE x.conversation_id=c.id AND x.id>m.deleted_until)) ORDER BY m.pinned DESC, COALESCE((SELECT max(id) FROM messages WHERE conversation_id=c.id),0) DESC LIMIT 100",
        (user["id"],),
    )
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in ids)
    people = await store.all(
        f"SELECT u.*,m.conversation_id,m.role,m.last_read,m.last_delivered FROM members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id IN ({placeholders})",
        ids,
    )
    latest = await store.all(
        "SELECT x.* FROM members m JOIN messages x ON x.id=(SELECT y.id FROM messages y WHERE y.conversation_id=m.conversation_id AND y.id>m.deleted_until AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.user_id=? AND h.message_id=y.id) ORDER BY y.id DESC LIMIT 1) WHERE m.user_id=?",
        (user["id"], user["id"]),
    )
    unread = await store.all(
        "SELECT x.conversation_id,count(*) AS n FROM messages x JOIN members m ON m.conversation_id=x.conversation_id WHERE m.user_id=? AND x.sender_id<>? AND x.deleted=0 AND x.id>max(m.last_read,m.deleted_until) AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=x.id AND h.user_id=?) GROUP BY x.conversation_id",
        (user["id"], user["id"], user["id"]),
    )
    blocked = await store.all(
        "SELECT blocker_id,blocked_id FROM blocks WHERE blocker_id=? OR blocked_id=?",
        (user["id"], user["id"]),
    )
    blocked_ids = {
        r["blocked_id"] if r["blocker_id"] == user["id"] else r["blocker_id"]
        for r in blocked
    }
    latest_by_id = {r["conversation_id"]: r for r in latest}
    unread_by_id = {r["conversation_id"]: r["n"] for r in unread}
    members_by_id = {}
    for person in people:
        view = await public_user(store, person)
        view.update(
            role=person["role"],
            last_read=person["last_read"] if person["read_receipts"] else 0,
            last_delivered=person["last_delivered"],
        )
        members_by_id.setdefault(person["conversation_id"], []).append(view)
    for row in rows:
        row.update(
            members=members_by_id.get(row["id"], []),
            latest=latest_by_id.get(row["id"]),
            unread=unread_by_id.get(row["id"], 0),
        )
        row["blocked"] = row["kind"] == "direct" and any(
            p["id"] in blocked_ids for p in row["members"]
        )
        if row["blocked"]:
            for person in row["members"]:
                if person["id"] != user["id"]:
                    person.update(online=False, last_active=None)
    return rows


class ConversationCreate(BaseModel):
    user_ids: list[str] = Field(min_length=1, max_length=15)
    name: str | None = Field(default=None, max_length=80)
    kind: Literal["direct", "group"] = "direct"


@app.post("/api/conversations", status_code=201)
async def create_conversation(
    body: ConversationCreate,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    await rate_limit(store, "conversations:" + user["id"], 20, 60)
    people = sorted(set(body.user_ids + [user["id"]]))
    if len(people) < 2 or (body.kind == "direct" and len(people) != 2):
        raise HTTPException(422, "Choose a person, or create a group")
    for uid in people:
        if not await store.one("SELECT id FROM users WHERE id=?", (uid,)):
            raise HTTPException(404, "A participant was not found")
        if uid != user["id"] and await store.one(
            "SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
            (user["id"], uid, uid, user["id"]),
        ):
            raise HTTPException(
                403, "You cannot start a conversation with a blocked person"
            )
    pair = ":".join(people) if body.kind == "direct" else None
    existing = (
        await store.one("SELECT * FROM conversations WHERE pair_key=?", (pair,))
        if pair
        else None
    )
    if existing:
        await change(
            store,
            request,
            [
                (
                    "UPDATE members SET deleted_until=0,archived=0 WHERE conversation_id=? AND user_id=?",
                    (existing["id"], user["id"]),
                )
            ],
            [user["id"]],
            conversation_id=existing["id"],
        )
        return await conversation_data(store, existing, user["id"])
    cid = str(uuid.uuid4())
    statements = [
        (
            "INSERT INTO conversations VALUES(?,?,?,?,?,?)",
            (
                cid,
                body.kind,
                (body.name or "New group").strip(),
                pair,
                user["id"],
                now(),
            ),
        )
    ]
    statements += [
        (
            "INSERT INTO members(conversation_id,user_id,role) VALUES(?,?,?)",
            (cid, uid, "admin" if uid == user["id"] else "member"),
        )
        for uid in people
    ]
    try:
        await change(store, request, statements, people, conversation_id=cid)
    except Exception as exc:
        if pair and "UNIQUE" in str(exc).upper():
            existing = await store.one(
                "SELECT * FROM conversations WHERE pair_key=?", (pair,)
            )
            return await conversation_data(store, existing, user["id"])
        raise
    return await conversation_data(
        store,
        await store.one("SELECT * FROM conversations WHERE id=?", (cid,)),
        user["id"],
    )


class ConversationUpdate(BaseModel):
    pinned: bool | None = None
    muted: bool | None = None
    archived: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=80)


@app.patch("/api/conversations/{cid}")
async def update_conversation(
    cid: str,
    body: ConversationUpdate,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    own = await member(store, cid, user["id"])
    statements, targets = [], [user["id"]]
    for key in ("pinned", "muted", "archived"):
        if getattr(body, key) is not None:
            statements.append(
                (
                    f"UPDATE members SET {key}=? WHERE conversation_id=? AND user_id=?",
                    (getattr(body, key), cid, user["id"]),
                )
            )
    if body.name is not None:
        if own["kind"] != "group" or own["role"] != "admin":
            raise HTTPException(403, "Only group admins can rename this conversation")
        if not body.name.strip():
            raise HTTPException(422, "Group name cannot be blank")
        statements.append(
            ("UPDATE conversations SET name=? WHERE id=?", (body.name.strip(), cid))
        )
        targets = await recipients(store, cid)
    await change(store, request, statements, targets, conversation_id=cid)
    return {"ok": True}


@app.delete("/api/conversations/{cid}")
async def delete_conversation(
    cid: str, request: Request, user=Depends(current_user), store=Depends(db)
):
    await member(store, cid, user["id"])
    latest = (
        await store.one(
            "SELECT COALESCE(max(id),0) AS n FROM messages WHERE conversation_id=?",
            (cid,),
        )
    )["n"]
    # -1 also hides an empty conversation, while allowing the next new message to restore it.
    await change(
        store,
        request,
        [
            (
                "UPDATE members SET deleted_until=?,archived=1 WHERE conversation_id=? AND user_id=?",
                (latest or -1, cid, user["id"]),
            )
        ],
        [user["id"]],
        conversation_id=cid,
    )
    return {"ok": True}


class AddMember(BaseModel):
    user_id: str


@app.post("/api/conversations/{cid}/members")
async def add_member(
    cid: str,
    body: AddMember,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    own = await member(store, cid, user["id"])
    if own["kind"] != "group" or own["role"] != "admin":
        raise HTTPException(403, "Only group admins can add participants")
    people = await recipients(store, cid)
    if len(people) >= 16:
        raise HTTPException(422, "Groups can have up to 16 people")
    if not await store.one("SELECT id FROM users WHERE id=?", (body.user_id,)):
        raise HTTPException(404, "User not found")
    if await store.one(
        "SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
        (user["id"], body.user_id, body.user_id, user["id"]),
    ):
        raise HTTPException(403, "This person cannot be added")
    await change(
        store,
        request,
        [
            (
                "INSERT OR IGNORE INTO members(conversation_id,user_id) VALUES(?,?)",
                (cid, body.user_id),
            )
        ],
        people + [body.user_id],
        conversation_id=cid,
    )
    return {"ok": True}


@app.delete("/api/conversations/{cid}/members/{uid}")
async def remove_member(
    cid: str, uid: str, request: Request, user=Depends(current_user), store=Depends(db)
):
    own = await member(store, cid, user["id"])
    if own["kind"] != "group" or (own["role"] != "admin" and uid != user["id"]):
        raise HTTPException(403, "You cannot remove this participant")
    if uid == own["created_by"]:
        raise HTTPException(422, "The group creator must remain in the group")
    people = await recipients(store, cid)
    await change(
        store,
        request,
        [("DELETE FROM members WHERE conversation_id=? AND user_id=?", (cid, uid))],
        people,
        conversation_id=cid,
    )
    return {"ok": True}


async def message_data(store, row, user_id):
    if row["deleted"]:
        row.update(text="", attachment_id=None, reply_id=None)
    row["reactions"] = (
        []
        if row["deleted"]
        else await store.all(
            "SELECT user_id,emoji FROM reactions WHERE message_id=?", (row["id"],)
        )
    )
    row["attachment"] = (
        await store.one(
            "SELECT id,name,mime,size FROM attachments WHERE id=?",
            (row["attachment_id"],),
        )
        if row["attachment_id"]
        else None
    )
    row["reply"] = None
    if row["reply_id"]:
        original = await store.one(
            "SELECT m.id,m.text,m.sender_id,m.deleted,m.attachment_id,u.name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=? AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=m.id AND h.user_id=?)",
            (row["reply_id"], user_id),
        )
        if original:
            if original["deleted"]:
                original["text"] = "Message unsent"
            row["reply"] = original
    return row


async def hydrate_messages(store, rows, user_id):
    """Three bounded reads hydrate a page, independent of its message count."""
    if not rows:
        return []
    mids = [r["id"] for r in rows]
    aids = list(
        {r["attachment_id"] for r in rows if r["attachment_id"] and not r["deleted"]}
    )
    replies = list({r["reply_id"] for r in rows if r["reply_id"] and not r["deleted"]})
    reactions = await store.all(
        f"SELECT * FROM reactions WHERE message_id IN ({','.join('?' for _ in mids)})",
        mids,
    )
    attachments = (
        await store.all(
            f"SELECT id,name,mime,size FROM attachments WHERE id IN ({','.join('?' for _ in aids)})",
            aids,
        )
        if aids
        else []
    )
    originals = (
        await store.all(
            f"SELECT m.id,m.text,m.sender_id,m.deleted,m.attachment_id,u.name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id IN ({','.join('?' for _ in replies)}) AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=m.id AND h.user_id=?)",
            (*replies, user_id),
        )
        if replies
        else []
    )
    reactions_by_id = {}
    for reaction in reactions:
        reactions_by_id.setdefault(reaction["message_id"], []).append(
            {"user_id": reaction["user_id"], "emoji": reaction["emoji"]}
        )
    attachments_by_id = {a["id"]: a for a in attachments}
    replies_by_id = {
        r["id"]: {**r, "text": "Message unsent" if r["deleted"] else r["text"]}
        for r in originals
    }
    for row in rows:
        if row["deleted"]:
            row.update(text="", attachment_id=None, reply_id=None)
        row.update(
            reactions=[] if row["deleted"] else reactions_by_id.get(row["id"], []),
            attachment=attachments_by_id.get(row["attachment_id"]),
            reply=replies_by_id.get(row["reply_id"]),
        )
    return rows


@app.get("/api/conversations/{cid}/messages")
async def messages(
    cid: str,
    before: int | None = None,
    around: int | None = None,
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=50, ge=1, le=99),
    user=Depends(current_user),
    store=Depends(db),
):
    own = await member(store, cid, user["id"])
    where, args = (
        "m.conversation_id=? AND m.id>? AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=m.id AND h.user_id=?)",
        [cid, max(0, own["deleted_until"]), user["id"]],
    )
    if before:
        where += " AND m.id<?"
        args.append(before)
    if around:
        where += " AND m.id<=?"
        args.append(around)
    if q:
        where += " AND m.deleted=0 AND m.text LIKE ? ESCAPE '\\'"
        args.append(search_pattern(q))
    rows = await store.all(
        f"SELECT m.* FROM messages m WHERE {where} ORDER BY m.id DESC LIMIT ?",
        (*args, limit + 1),
    )
    more = len(rows) > limit
    rows = rows[:limit]
    return {
        "messages": await hydrate_messages(store, list(reversed(rows)), user["id"]),
        "has_more": more,
    }


class SendMessage(BaseModel):
    client_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,80}$")
    text: str = Field(default="", max_length=8000)
    reply_id: int | None = None
    attachment_id: str | None = None
    forward_id: int | None = None


@app.post("/api/conversations/{cid}/messages", status_code=201)
async def send_message(
    cid: str,
    body: SendMessage,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    own = await member(store, cid, user["id"])
    existing = await store.one(
        "SELECT * FROM messages WHERE sender_id=? AND client_id=?",
        (user["id"], body.client_id),
    )
    if existing:
        if existing["conversation_id"] != cid:
            raise HTTPException(409, "This message identifier has already been used")
        return await message_data(store, existing, user["id"])
    await rate_limit(store, "send:" + user["id"], 80, 60)
    targets = await recipients(store, cid)
    if own["kind"] == "direct":
        other = next(uid for uid in targets if uid != user["id"])
        if await store.one(
            "SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
            (other, user["id"], user["id"], other),
        ):
            raise HTTPException(403, "Messaging is unavailable for this conversation")
    text, attachment_id = body.text.strip(), body.attachment_id
    if body.forward_id:
        original = await store.one(
            "SELECT * FROM messages WHERE id=? AND deleted=0", (body.forward_id,)
        )
        if not original:
            raise HTTPException(404, "Original message not found")
        if original.get("call_data"):
            raise HTTPException(422, "Call records cannot be forwarded")
        original_membership = await member(
            store, original["conversation_id"], user["id"]
        )
        if original["id"] <= original_membership["deleted_until"] or await store.one(
            "SELECT 1 FROM hidden_messages WHERE message_id=? AND user_id=?",
            (original["id"], user["id"]),
        ):
            raise HTTPException(404, "Original message not found")
        text, attachment_id = original["text"], original["attachment_id"]
    if not text and not attachment_id:
        raise HTTPException(422, "Write a message or add an attachment")
    if body.reply_id and not await store.one(
        "SELECT id FROM messages WHERE id=? AND conversation_id=? AND id>? AND NOT EXISTS(SELECT 1 FROM hidden_messages WHERE message_id=? AND user_id=?)",
        (body.reply_id, cid, max(0, own["deleted_until"]), body.reply_id, user["id"]),
    ):
        raise HTTPException(
            422, "Reply must refer to a visible message in this conversation"
        )
    statements = []
    if attachment_id:
        accessible = await store.one(
            "SELECT a.id FROM attachments a WHERE a.id=? AND (a.owner_id=? OR EXISTS(SELECT 1 FROM messages x JOIN members m ON m.conversation_id=x.conversation_id WHERE x.attachment_id=a.id AND x.deleted=0 AND m.user_id=? AND x.id>m.deleted_until AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=x.id AND h.user_id=?)))",
            (attachment_id, user["id"], user["id"], user["id"]),
        )
        if not accessible:
            raise HTTPException(403, "Attachment is not accessible")
        statements.append(
            (
                "INSERT OR IGNORE INTO attachment_access VALUES(?,?)",
                (attachment_id, cid),
            )
        )
    statements += [
        (
            "INSERT OR IGNORE INTO messages(conversation_id,sender_id,client_id,text,reply_id,attachment_id,forwarded,created_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM members WHERE conversation_id=? AND user_id=?)",
            (
                cid,
                user["id"],
                body.client_id,
                text,
                body.reply_id,
                attachment_id,
                bool(body.forward_id),
                now(),
                cid,
                user["id"],
            ),
        ),
        ("UPDATE members SET archived=0 WHERE conversation_id=? AND muted=0", (cid,)),
    ]
    await change(
        store, request, statements, targets, "message", cid, {"sender_id": user["id"]}
    )
    result = await store.one(
        "SELECT * FROM messages WHERE sender_id=? AND client_id=?",
        (user["id"], body.client_id),
    )
    if not result:
        raise HTTPException(403, "You are no longer a member of this conversation")
    return await message_data(store, result, user["id"])


async def visible_message(store, mid, user_id):
    message = await store.one("SELECT * FROM messages WHERE id=?", (mid,))
    if not message:
        raise HTTPException(404, "Message not found")
    own = await member(store, message["conversation_id"], user_id)
    if mid <= own["deleted_until"] or await store.one(
        "SELECT 1 FROM hidden_messages WHERE user_id=? AND message_id=?", (user_id, mid)
    ):
        raise HTTPException(404, "Message not found")
    return message


@app.get("/api/messages/{mid}")
async def get_message(mid: int, user=Depends(current_user), store=Depends(db)):
    return await message_data(
        store, await visible_message(store, mid, user["id"]), user["id"]
    )


class EditMessage(BaseModel):
    text: str = Field(min_length=1, max_length=8000)
    version: int = Field(ge=1)


@app.patch("/api/messages/{mid}")
async def edit_message(
    mid: int,
    body: EditMessage,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    original = await visible_message(store, mid, user["id"])
    if original.get("call_data"):
        raise HTTPException(403, "Call history cannot be edited")
    await allow_interaction(store, original["conversation_id"], user["id"])
    if original["sender_id"] != user["id"]:
        raise HTTPException(403, "You can only edit your own messages")
    if original["deleted"] or original["version"] != body.version:
        raise HTTPException(409, "This message changed. Please refresh and try again.")
    if not body.text.strip():
        raise HTTPException(422, "Message cannot be blank")
    await change(
        store,
        request,
        [
            (
                "UPDATE messages SET text=?,edited_at=?,version=version+1 WHERE id=? AND version=? AND deleted=0",
                (body.text.strip(), now(), mid, body.version),
            )
        ],
        await recipients(store, original["conversation_id"]),
        conversation_id=original["conversation_id"],
        payload={"message_id": mid},
    )
    updated = await store.one("SELECT * FROM messages WHERE id=?", (mid,))
    if updated["text"] != body.text.strip() or updated["version"] != body.version + 1:
        raise HTTPException(409, "Another edit won. Reload this message.")
    return await message_data(store, updated, user["id"])


@app.delete("/api/messages/{mid}")
async def delete_message(
    mid: int,
    request: Request,
    everyone: bool = False,
    user=Depends(current_user),
    store=Depends(db),
):
    original = await visible_message(store, mid, user["id"])
    cid = original["conversation_id"]
    if everyone:
        if original["sender_id"] != user["id"]:
            raise HTTPException(403, "You can only unsend your own messages")
        statements = [
            (
                "UPDATE messages SET text='',attachment_id=NULL,deleted=1,version=version+1 WHERE id=?",
                (mid,),
            ),
            ("DELETE FROM reactions WHERE message_id=?", (mid,)),
        ]
        targets = await recipients(store, cid)
    else:
        statements = [
            ("INSERT OR IGNORE INTO hidden_messages VALUES(?,?)", (user["id"], mid))
        ]
        targets = [user["id"]]
    await change(
        store,
        request,
        statements,
        targets,
        conversation_id=cid,
        payload={"message_id": mid},
    )
    return {"ok": True}


class Reaction(BaseModel):
    emoji: Literal["❤️", "👍", "😂", "😮", "😢", "🔥", "🎉", "👀"] | None = None


@app.post("/api/messages/{mid}/reaction")
async def react(
    mid: int,
    body: Reaction,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    original = await visible_message(store, mid, user["id"])
    await allow_interaction(store, original["conversation_id"], user["id"])
    if original["deleted"]:
        raise HTTPException(409, "This message was unsent")
    await rate_limit(store, "reaction:" + user["id"], 120, 60)
    statement = (
        (
            "INSERT INTO reactions VALUES(?,?,?) ON CONFLICT(message_id,user_id) DO UPDATE SET emoji=excluded.emoji",
            (mid, user["id"], body.emoji),
        )
        if body.emoji
        else (
            "DELETE FROM reactions WHERE message_id=? AND user_id=?",
            (mid, user["id"]),
        )
    )
    await change(
        store,
        request,
        [statement],
        await recipients(store, original["conversation_id"]),
        conversation_id=original["conversation_id"],
        payload={"message_id": mid},
    )
    return {"ok": True}


class Receipt(BaseModel):
    message_id: int = Field(ge=1)
    seen: bool = True


@app.post("/api/conversations/{cid}/receipt")
async def receipt(
    cid: str,
    body: Receipt,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    own = await member(store, cid, user["id"])
    if not await store.one(
        "SELECT id FROM messages WHERE id=? AND conversation_id=?",
        (body.message_id, cid),
    ):
        raise HTTPException(422, "Receipt does not belong to this conversation")
    # Separate private read position from publicly visible seen receipts.
    seen = body.message_id if body.seen else own["last_read"]
    delivered = max(own["last_delivered"], body.message_id)
    if seen <= own["last_read"] and delivered <= own["last_delivered"]:
        return {"ok": True}
    targets = await recipients(store, cid)
    await change(
        store,
        request,
        [
            (
                "UPDATE members SET last_read=max(last_read,?),last_delivered=max(last_delivered,?) WHERE conversation_id=? AND user_id=?",
                (seen, delivered, cid, user["id"]),
            )
        ],
        targets,
        "receipt",
        cid,
    )
    return {"ok": True}


class Typing(BaseModel):
    typing: bool = True


@app.post("/api/conversations/{cid}/typing")
async def typing(
    cid: str,
    body: Typing,
    request: Request,
    user=Depends(current_user),
    store=Depends(db),
):
    await member(store, cid, user["id"])
    await allow_interaction(store, cid, user["id"])
    await rate_limit(store, "typing:" + user["id"], 60, 60)
    await publish(
        request.scope,
        await recipients(store, cid),
        {
            "kind": "typing",
            "conversation_id": cid,
            "user_id": user["id"],
            "name": user["name"],
            "typing": body.typing,
            "at": now(),
        },
    )
    return {"ok": True}


@app.get("/api/events")
async def events(
    after: int = Query(default=0, ge=0), user=Depends(current_user), store=Depends(db)
):
    rows = await store.all(
        "SELECT * FROM events WHERE user_id=? AND id>? ORDER BY id LIMIT 200",
        (user["id"], after),
    )
    return {
        "events": [{**row, "payload": json.loads(row["payload"])} for row in rows],
        "cursor": rows[-1]["id"] if rows else after,
        "has_more": len(rows) == 200,
    }


@app.get("/api/sync")
async def sync(user=Depends(current_user), store=Depends(db)):
    # Capture the cursor BEFORE reading snapshots. Concurrent writes are safely replayed.
    cursor = (
        await store.one(
            "SELECT COALESCE(max(id),0) AS n FROM events WHERE user_id=?", (user["id"],)
        )
    )["n"]
    return {"cursor": cursor, "conversations": await conversations(user, store)}


@app.post("/api/attachments", status_code=201)
async def upload(
    request: Request,
    file: UploadFile = File(...),
    user=Depends(current_user),
    store=Depends(db),
):
    await rate_limit(store, "upload:" + user["id"], 20, 3600)
    maximum = min(2097152, int(setting(request.scope, "MAX_UPLOAD_BYTES", "2097152")))
    content = await file.read(maximum + 1)
    await file.close()
    if len(content) > maximum or not content:
        raise HTTPException(
            413, f"Choose a file between 1 byte and {maximum // 1048576} MB"
        )
    quota = (
        await store.one(
            "SELECT COALESCE(sum(size),0) AS n FROM attachments WHERE owner_id=?",
            (user["id"],),
        )
    )["n"]
    if quota + len(content) > 100 * 1048576:
        raise HTTPException(413, "Your 100 MB attachment allowance is full")
    aid = str(uuid.uuid4())
    name = (file.filename or "attachment").replace("\\", "/").split("/")[-1][:180]
    mime = file.content_type or "application/octet-stream"
    safe = mime in {
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif",
        "video/mp4",
        "video/webm",
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "application/pdf",
        "text/plain",
        "application/zip",
    }
    mime = mime if safe else "application/octet-stream"
    # Bounded rows stay well under D1's row-size limit and need no R2 subscription.
    statements = [
        (
            "INSERT INTO attachments VALUES(?,?,?,?,?,?)",
            (aid, user["id"], name, mime, len(content), now()),
        )
    ]
    statements += [
        (
            "INSERT INTO attachment_chunks VALUES(?,?,?)",
            (aid, i // 65536, base64.b64encode(content[i : i + 65536]).decode()),
        )
        for i in range(0, len(content), 65536)
    ]
    # The 2 MB cap keeps the complete upload transaction below 50 D1 queries.
    await store.batch(statements)
    return {"id": aid, "name": name, "mime": mime, "size": len(content)}


@app.get("/api/attachments/{aid}")
async def attachment(
    aid: str,
    request: Request,
    download: bool = False,
    user=Depends(current_user),
    store=Depends(db),
):
    item = await store.one("SELECT * FROM attachments WHERE id=?", (aid,))
    if not item:
        raise HTTPException(404, "Attachment not found")
    authorized = item["owner_id"] == user["id"]
    if not authorized:
        authorized = bool(
            await store.one(
                "SELECT 1 FROM messages x JOIN members m ON m.conversation_id=x.conversation_id WHERE x.attachment_id=? AND x.deleted=0 AND m.user_id=? AND x.id>m.deleted_until AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=x.id AND h.user_id=?) LIMIT 1",
                (aid, user["id"], user["id"]),
            )
        )
    if not authorized:
        authorized = bool(
            await store.one("SELECT 1 FROM users WHERE avatar_id=? LIMIT 1", (aid,))
        )
    if not authorized:
        raise HTTPException(404, "Attachment not found")
    chunks = await store.all(
        "SELECT data FROM attachment_chunks WHERE attachment_id=? ORDER BY part", (aid,)
    )
    content = b"".join(base64.b64decode(row["data"]) for row in chunks)
    from urllib.parse import quote

    inline = item["mime"].startswith(("image/", "video/", "audio/")) and not download
    disposition = "inline" if inline else "attachment"
    headers = {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(item['name'])}",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Accept-Ranges": "bytes",
    }
    status = 200
    range_header = request.headers.get("range", "")
    if range_header.startswith("bytes="):
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
        if not match or not any(match.groups()):
            return Response(
                status_code=416, headers={"Content-Range": f"bytes */{len(content)}"}
            )
        start = int(match[1]) if match[1] else max(0, len(content) - int(match[2]))
        end = (
            min(int(match[2]), len(content) - 1)
            if match[2] and match[1]
            else len(content) - 1
        )
        if start > end or start >= len(content):
            return Response(
                status_code=416, headers={"Content-Range": f"bytes */{len(content)}"}
            )
        headers["Content-Range"] = f"bytes {start}-{end}/{len(content)}"
        content, status = content[start : end + 1], 206
    return Response(
        content, status_code=status, media_type=item["mime"], headers=headers
    )


@app.get("/api/conversations/{cid}/media")
async def media(cid: str, user=Depends(current_user), store=Depends(db)):
    own = await member(store, cid, user["id"])
    return await store.all(
        "SELECT a.id,a.name,a.mime,a.size,x.id AS message_id FROM messages x JOIN attachments a ON a.id=x.attachment_id WHERE x.conversation_id=? AND x.deleted=0 AND x.id>? AND NOT EXISTS(SELECT 1 FROM hidden_messages h WHERE h.message_id=x.id AND h.user_id=?) ORDER BY x.id DESC LIMIT 60",
        (cid, max(0, own["deleted_until"]), user["id"]),
    )


async def touch(store, uid):
    await store.batch(
        [
            (
                "UPDATE users SET last_active=?,online_until=? WHERE id=?",
                (now(), now() + 55_000, uid),
            )
        ]
    )


async def announce_presence(store, scope, uid, online):
    person = await store.one(
        "SELECT show_presence,last_active FROM users WHERE id=?", (uid,)
    )
    peers = await store.all(
        "SELECT DISTINCT b.user_id FROM members a JOIN members b ON b.conversation_id=a.conversation_id WHERE a.user_id=? AND b.user_id<>? AND NOT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=b.user_id) OR (blocked_id=? AND blocker_id=b.user_id))",
        (uid, uid, uid, uid),
    )
    await publish(
        scope,
        [p["user_id"] for p in peers],
        {
            "kind": "presence",
            "user_id": uid,
            "online": bool(online and person["show_presence"]),
            "last_active": person["last_active"] if person["show_presence"] else None,
        },
    )


@app.websocket("/ws")
async def websocket(ws: WebSocket):
    store = database(ws.scope)
    if ws.headers.get("origin") != setting(
        ws.scope, "APP_ORIGIN", "http://127.0.0.1:3000"
    ):
        await ws.close(1008)
        return
    hashed = token_hash(ws.cookies.get(COOKIE, ""))
    session = await store.one(
        "SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?",
        (hashed, now()),
    )
    if not session:
        await ws.close(1008)
        return
    uid = session["user_id"]
    await ws.accept()
    hub.sockets.setdefault(uid, set()).add(ws)
    await touch(store, uid)
    await announce_presence(store, ws.scope, uid, True)
    await ws.send_json({"kind": "sync"})
    try:
        while True:
            message = await ws.receive_text()
            if len(message) > 200:
                await ws.close(1009)
                break
            if not await store.one(
                "SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?",
                (hashed, now()),
            ):
                await ws.close(1008)
                break
            await touch(store, uid)
            await announce_presence(store, ws.scope, uid, True)
            latest = await store.one(
                "SELECT COALESCE(max(id),0) AS n FROM events WHERE user_id=?", (uid,)
            )
            await ws.send_json({"kind": "pong", "cursor": latest["n"]})
    except WebSocketDisconnect:
        pass
    finally:
        hub.sockets.get(uid, set()).discard(ws)
        if not hub.sockets.get(uid):
            await store.batch([("UPDATE users SET online_until=0 WHERE id=?", (uid,))])
            await announce_presence(store, ws.scope, uid, False)


install_calls(app, current_user, db, rate_limit)
