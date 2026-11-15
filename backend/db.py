"""The same parameterized SQL runs on local SQLite and Cloudflare D1."""

import os
from pathlib import Path


class Database:
    def __init__(self, binding=None, path=None):
        self.binding = binding
        self.connection = None
        if binding is None:
            import sqlite3

            target = path or os.getenv("DATABASE_PATH", "data/ripple.db")
            if target != ":memory:":
                Path(target).parent.mkdir(parents=True, exist_ok=True)
            self.connection = sqlite3.connect(target, check_same_thread=False)
            self.connection.row_factory = sqlite3.Row
            self.connection.execute("PRAGMA foreign_keys=ON")
            self.connection.execute("PRAGMA journal_mode=WAL")
            self.connection.execute("PRAGMA busy_timeout=5000")
            self.connection.execute(
                "CREATE TABLE IF NOT EXISTS _schema_migrations(name TEXT PRIMARY KEY)"
            )
            for migration in sorted(
                (Path(__file__).parent / "migrations").glob("*.sql")
            ):
                if not self.connection.execute(
                    "SELECT 1 FROM _schema_migrations WHERE name=?", (migration.name,)
                ).fetchone():
                    self.connection.executescript(migration.read_text())
                    self.connection.execute(
                        "INSERT INTO _schema_migrations VALUES(?)", (migration.name,)
                    )
            self.connection.commit()

    async def all(self, sql, args=()):
        if self.binding is not None:
            args = tuple(int(a) if isinstance(a, bool) else a for a in args)
            result = await self.binding.prepare(sql).bind(*args).all()
            return (result if isinstance(result, dict) else result.to_py())["results"]
        return [dict(row) for row in self.connection.execute(sql, args).fetchall()]

    async def one(self, sql, args=()):
        rows = await self.all(sql, args)
        return rows[0] if rows else None

    async def batch(self, statements):
        """An atomic transaction: domain writes and durable event hints commit together."""
        if self.binding is not None:
            prepared = [
                self.binding.prepare(sql).bind(
                    *(int(a) if isinstance(a, bool) else a for a in args)
                )
                for sql, args in statements
            ]
            # workers-runtime-sdk converts Python lists and results at the binding boundary.
            result = await self.binding.batch(prepared)
            return result if isinstance(result, list) else result.to_py()
        with self.connection:
            results = []
            for sql, args in statements:
                cursor = self.connection.execute(sql, args)
                results.append(
                    {"changes": cursor.rowcount, "last_row_id": cursor.lastrowid}
                )
            return results


_local = None


def database(scope=None):
    env = (scope or {}).get("env")
    if env is not None and hasattr(env, "DB"):
        return Database(env.DB)
    global _local
    if _local is None:
        _local = Database()
    return _local
