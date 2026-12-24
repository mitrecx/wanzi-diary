import hashlib
from pathlib import Path

from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool


class Database:
    def __init__(self, address):
        self.address = address
        options = conninfo_to_dict(address).get("options", "") + " -c statement_timeout=10000 -c lock_timeout=5000"
        self.pool = ConnectionPool(
            address, min_size=1, max_size=4, timeout=8, open=False,
            kwargs={"row_factory": dict_row, "connect_timeout": 5, "options": options},
            check=ConnectionPool.check_connection,
        )

    def open(self):
        self.pool.open(wait=True, timeout=10)

    def close(self):
        self.pool.close()

    def migrate(self):
        with self.pool.connection() as connection:
            connection.execute("SELECT pg_advisory_xact_lock(78291403)")
            connection.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())")
            for filename in sorted(Path(__file__).with_name("migrations").glob("[0-9]*_*.sql")):
                version = int(filename.name.split("_")[0])
                statement = filename.read_text()
                digest = hashlib.sha256(statement.encode()).hexdigest()
                applied = connection.execute("SELECT digest FROM schema_migrations WHERE version=%s", (version,)).fetchone()
                if applied:
                    if applied["digest"] != digest:
                        raise RuntimeError("已应用的数据库迁移文件发生变化")
                    continue
                connection.execute(statement)
                connection.execute("INSERT INTO schema_migrations (version,digest) VALUES (%s,%s)", (version, digest))
