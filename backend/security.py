import asyncio
import hashlib
import hmac
import secrets
import time
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError

PASSWORD_HASHER = PasswordHasher(
    time_cost=2,
    memory_cost=19 * 1024,
    parallelism=1,
    hash_len=32,
    salt_len=16,
    type=Type.ID,
)
DUMMY_PASSWORD_HASH = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$/B9gnwsmN2xO0NifPiaKvjuQ0stXB3QxGKqoh4wYVSw"


def now():
    return int(time.time() * 1000)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


async def password_hash(password, encoded=None, cloud=False):
    if encoded and encoded.startswith("pbkdf2_sha256$"):
        # Preserve existing local demo accounts; no legacy hashes reached production.
        if cloud:
            return False
        salt = bytes.fromhex(encoded.split("$")[1])
        digest = (
            await asyncio.to_thread(
                hashlib.pbkdf2_hmac, "sha256", password.encode(), salt, 600_000
            )
        ).hex()
        return hmac.compare_digest(f"pbkdf2_sha256${salt.hex()}${digest}", encoded)

    def derive_or_verify():
        if encoded:
            try:
                return PASSWORD_HASHER.verify(encoded, password)
            except (VerificationError, InvalidHashError):
                return False
        return PASSWORD_HASHER.hash(password, salt=secrets.token_bytes(16))

    # Pyodide has no Python worker threads. The API Durable Object provides the
    # CPU budget for native Argon2; 19 MiB, two passes, one lane fits its memory.
    return derive_or_verify() if cloud else await asyncio.to_thread(derive_or_verify)
