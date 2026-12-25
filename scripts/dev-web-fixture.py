import base64
import os
import shutil
import tempfile
import uuid

import psycopg
import uvicorn
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from server.api import Settings, create_app
from server.database import Database


def main():
    address = os.environ.get("WANZI_TEST_DATABASE_URL", "")
    if not address or conninfo_to_dict(address).get("host") not in ("127.0.0.1", "localhost"):
        raise RuntimeError("仅允许 WANZI_TEST_DATABASE_URL 指向本机临时测试数据库")
    schema = "wanzi_web_dev_" + uuid.uuid4().hex
    media_directory = tempfile.mkdtemp(prefix="wanzi-web-fixture-media-")
    with psycopg.connect(address, autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
    database = Database(make_conninfo(address, options="-c search_path=" + schema))
    database.open()
    try:
        database.migrate()
        pixel = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="local-fixture-only", web_origin="http://127.0.0.1:5173", web_secure_cookies=False, media_dir=media_directory)
        app = create_app(settings, database=database, exchange_code=lambda code: "local-web-fixture-" + code, qrcode_provider=lambda scene: pixel)
        print("本机专用验收实例：微信与小程序码使用测试替身，数据为独立临时 schema，不连接真实账号。", flush=True)
        uvicorn.run(app, host="127.0.0.1", port=8640, access_log=False, log_level="warning")
    finally:
        database.close()
        shutil.rmtree(media_directory, ignore_errors=True)
        with psycopg.connect(address, autocommit=True) as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


if __name__ == "__main__":
    main()
