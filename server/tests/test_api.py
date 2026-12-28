import concurrent.futures
import os
import socket
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest
import uvicorn
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import make_conninfo

from server.api import Settings, create_app
from server.database import Database


@pytest.fixture
def environment(tmp_path):
    address = os.environ["WANZI_TEST_DATABASE_URL"]
    schema = "wanzi_test_" + uuid.uuid4().hex
    with psycopg.connect(address, autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {} ").format(sql.Identifier(schema)))
    database = Database(make_conninfo(address, options="-c search_path=" + schema))
    database.open()
    database.migrate()

    def exchange(code):
        if code == "invalid-code":
            return None
        return "openid-" + code

    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-server-secret", media_dir=str(tmp_path / "media")), database=database, exchange_code=exchange)
    with TestClient(app) as client:
        yield client, database
    database.close()
    with psycopg.connect(address, autocommit=True) as connection:
        connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def login(client, code="alice"):
    response = client.post("/v1/auth/wechat", json={"code": code})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["userId"]
    assert "openid" not in result and "session_key" not in result
    return {"Authorization": "Bearer " + result["token"]}


def mutation(content="今天的一点想法🙂", entry_id="diary:2026-12-23", revision=0, deleted=False):
    return {
        "mutationId": str(uuid.uuid4()), "entryId": entry_id, "baseRevision": revision, "deleted": deleted,
        "entry": None if deleted else {"type": "diary" if entry_id.startswith("diary:") else "moment", "date": "2026-12-23", "title": "", "content": content, "mood": "calm", "createdAt": "2026-12-23T00:00:00.000Z"},
    }


def test_unauthenticated_requests_and_forged_identity_are_rejected(environment):
    client, database = environment
    assert client.get("/v1/sync/pull").status_code == 401
    assert client.post("/v1/sync/push", json=mutation()).status_code == 401
    assert client.get("/v1/sync/pull", headers={"Authorization": "Bearer forged"}).status_code == 401
    assert client.post("/v1/auth/wechat", json={"code": "invalid-code"}).status_code == 401
    headers = login(client)
    payload = mutation()
    payload["ownerId"] = "someone-else"
    response = client.post("/v1/sync/push", headers=headers, json=payload)
    assert response.status_code == 422
    assert "今天" not in response.text


def test_diary_unique_multiple_moments_and_cross_account_isolation(environment):
    client, database = environment
    alice = login(client)
    bob = login(client, "bob")
    assert client.post("/v1/sync/push", headers=alice, json=mutation("Alice 的私密日记")).status_code == 200
    duplicate = client.post("/v1/sync/push", headers=alice, json=mutation("第二篇"))
    assert duplicate.status_code == 409
    for index in range(3):
        assert client.post("/v1/sync/push", headers=alice, json=mutation(str(index), "moment-test-" + str(index))).status_code == 200
    assert client.get("/v1/sync/pull", headers=bob).json()["entries"] == []
    assert client.post("/v1/sync/push", headers=bob, json=mutation("Bob 的日记")).status_code == 200
    entries = client.get("/v1/sync/pull", headers=alice).json()["entries"]
    assert len(entries) == 4
    assert [value["entry"]["content"] for value in entries if value["entry"]["type"] == "diary"] == ["Alice 的私密日记"]
    guessed = client.post("/v1/sync/push", headers=bob, json=mutation("越权更新", "moment-test-0", revision=1))
    assert guessed.status_code == 409
    assert guessed.json()["current"] is None
    assert "Alice" not in guessed.text


def test_retry_is_idempotent_and_reusing_operation_for_different_content_is_rejected(environment):
    client, database = environment
    headers = login(client)
    payload = mutation(entry_id="moment-idempotent")
    first = client.post("/v1/sync/push", headers=headers, json=payload)
    retry = client.post("/v1/sync/push", headers=headers, json=payload)
    assert first.status_code == retry.status_code == 200
    assert first.json() == retry.json()
    assert retry.json()["current"]["revision"] == 1
    payload["entry"]["content"] = "同一个编号不能换内容"
    assert client.post("/v1/sync/push", headers=headers, json=payload).status_code == 409
    assert len(client.get("/v1/sync/pull", headers=headers).json()["entries"]) == 1


def test_stale_update_and_delete_cannot_overwrite_a_new_version(environment):
    client, database = environment
    headers = login(client)
    client.post("/v1/sync/push", headers=headers, json=mutation("最初"))
    assert client.post("/v1/sync/push", headers=headers, json=mutation("新版本", revision=1)).status_code == 200
    response = client.post("/v1/sync/push", headers=headers, json=mutation("旧版本覆盖", revision=1))
    assert response.status_code == 409
    assert response.json()["current"]["entry"]["content"] == "新版本"
    assert client.post("/v1/sync/push", headers=headers, json=mutation(revision=1, deleted=True)).status_code == 409


def test_concurrent_updates_only_one_can_commit(environment):
    client, database = environment
    headers = login(client)
    client.post("/v1/sync/push", headers=headers, json=mutation("最初"))
    def update(content):
        return client.post("/v1/sync/push", headers=headers, json=mutation(content, revision=1)).status_code
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        statuses = list(executor.map(update, ["设备一", "设备二"]))
    assert sorted(statuses) == [200, 409]
    assert client.get("/v1/sync/pull", headers=headers).json()["entries"][0]["revision"] == 2


def test_incremental_pagination_and_deleted_content_removal(environment):
    client, database = environment
    headers = login(client)
    for index in range(5):
        client.post("/v1/sync/push", headers=headers, json=mutation("记忆" + str(index), "moment-page-" + str(index)))
    cursor = 0
    received = []
    while True:
        page = client.get("/v1/sync/pull", headers=headers, params={"after": cursor, "limit": 2}).json()
        received.extend(page["entries"])
        assert page["cursor"] > cursor
        cursor = page["cursor"]
        if not page["hasMore"]:
            break
    assert len(received) == 5
    assert len({entry["id"] for entry in received}) == 5
    response = client.post("/v1/sync/push", headers=headers, json=mutation(entry_id="moment-page-0", revision=1, deleted=True))
    assert response.status_code == 200
    deletion = client.get("/v1/sync/pull", headers=headers, params={"after": cursor}).json()["entries"]
    assert len(deletion) == 1 and deletion[0]["deleted"] is True
    assert deletion[0]["entry"] is None
    with database.pool.connection() as connection:
        assert connection.execute("SELECT content FROM entries WHERE entry_id='moment-page-0'").fetchone()["content"] == ""


def test_expired_and_revoked_sessions_are_rejected_and_raw_token_not_stored(environment):
    client, database = environment
    headers = login(client)
    token = headers["Authorization"].split(" ")[1]
    with database.pool.connection() as connection:
        stored = connection.execute("SELECT token_hash FROM sessions").fetchone()["token_hash"]
        assert token != stored
        connection.execute("UPDATE sessions SET expires_at=%s", (datetime.now(timezone.utc) - timedelta(minutes=1),))
    assert client.get("/v1/sync/pull", headers=headers).status_code == 401
    headers = login(client)
    assert client.delete("/v1/auth/session", headers=headers).status_code == 204
    assert client.get("/v1/sync/pull", headers=headers).status_code == 401


@pytest.mark.parametrize("modify", [
    lambda payload: payload["entry"].update(content="字" * 10001),
    lambda payload: payload["entry"].update(content=" \n "),
    lambda payload: payload["entry"].update(date="2026-02-30"),
    lambda payload: payload["entry"].update(date="2099-01-01"),
    lambda payload: payload.update(entryId="diary:2026-12-22"),
    lambda payload: payload.update(baseRevision=True),
])
def test_invalid_payloads_do_not_create_records(environment, modify):
    client, database = environment
    headers = login(client)
    payload = mutation()
    modify(payload)
    assert client.post("/v1/sync/push", headers=headers, json=payload).status_code in [400, 422]
    assert client.get("/v1/sync/pull", headers=headers).json()["entries"] == []


def test_missing_secret_keeps_login_closed_and_health_has_no_credentials(environment):
    client, database = environment
    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret=""), database=database)
    with TestClient(app) as closed:
        response = closed.post("/v1/auth/wechat", json={"code": "alice"})
        assert response.status_code == 503
        health = closed.get("/v1/ready")
        assert health.status_code == 200
        assert health.json()["loginConfigured"] is False
        assert "postgres" not in health.text and "secret" not in health.text


def test_missing_app_id_keeps_login_closed_without_using_another_application(environment, monkeypatch):
    client, database = environment
    monkeypatch.setenv("WANZI_DATABASE_URL", database.address)
    monkeypatch.setenv("WANZI_WECHAT_APP_SECRET", "test-only-secret")
    monkeypatch.delenv("WANZI_WECHAT_APP_ID", raising=False)
    settings = Settings.from_environment()
    assert settings.app_id == ""

    def reject_exchange(code):
        pytest.fail("缺少 AppID 时不应调用微信换码")

    app = create_app(settings, database=database, exchange_code=reject_exchange)
    with TestClient(app) as closed:
        assert closed.post("/v1/auth/wechat", json={"code": "alice"}).status_code == 503
        assert closed.get("/v1/ready").json()["loginConfigured"] is False


def test_actual_miniprogram_sync_modules_over_http_and_postgresql(environment):
    client, database = environment
    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="integration-test-only"), database=database, exchange_code=lambda code: "openid-" + code)
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    service = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    thread = threading.Thread(target=service.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    try:
        for attempt in range(100):
            if service.started:
                break
            time.sleep(0.05)
        assert service.started
        result = subprocess.run(["node", "scripts/test-sync-integration.cjs"], env={**os.environ, "WANZI_INTEGRATION_API": f"http://127.0.0.1:{port}/v1"}, text=True, capture_output=True, timeout=45)
        assert result.returncode == 0, result.stdout + result.stderr
        assert '"passed":true' in result.stdout
    finally:
        service.should_exit = True
        thread.join(timeout=10)
        listener.close()


def test_database_migration_is_repeatable_and_boundaries_are_checked(environment):
    client, database = environment
    database.migrate()
    headers = login(client)
    assert client.get("/v1/sync/pull", headers=headers, params={"after": 1}).status_code == 409
    assert client.post("/v1/sync/push", headers=headers, content=b"x" * 131073).status_code == 413


def test_chunked_request_body_is_limited_without_content_length(environment):
    client, database = environment
    headers = {**login(client), "Content-Type": "application/json"}
    response = client.post("/v1/sync/push", headers=headers, content=(b"x" * 8192 for index in range(20)))
    assert response.status_code == 413


def test_failure_after_entry_write_rolls_back_entry_and_sync_sequence(environment):
    client, database = environment
    headers = login(client)
    with database.pool.connection() as connection:
        connection.execute("CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test storage failure'; END $$")
        connection.execute("CREATE TRIGGER reject_mutation BEFORE INSERT ON mutations FOR EACH ROW EXECUTE FUNCTION reject_mutation()")
    response = client.post("/v1/sync/push", headers=headers, json=mutation("必须全部回滚"))
    assert response.status_code == 503
    assert "必须全部回滚" not in response.text
    result = client.get("/v1/sync/pull", headers=headers).json()
    assert result == {"entries": [], "cursor": 0, "hasMore": False}


def test_packaged_macos_metadata_is_not_executed_as_a_migration(environment, tmp_path):
    client, database = environment
    destination = tmp_path / "server"
    shutil.copytree(Path(__file__).parents[1], destination, ignore=shutil.ignore_patterns("__pycache__", "tests"))
    (destination / "migrations" / "._001_initial.sql").write_bytes(b"MacOS archive metadata is not SQL")
    result = subprocess.run([sys.executable, "-m", "server.migrate"], cwd=tmp_path, env={**os.environ, "PYTHONPATH": str(tmp_path), "WANZI_DATABASE_URL": database.address}, text=True, capture_output=True, timeout=15)
    assert result.returncode == 0, result.stdout + result.stderr


def test_obsolete_mood_is_ignored_and_stored_empty(environment):
    client, database = environment
    headers = login(client)
    payload = mutation("不再记录心情")
    payload["entry"]["mood"] = "happy"
    response = client.post("/v1/sync/push", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["current"]["entry"]["mood"] == ""
    with database.pool.connection() as connection:
        assert connection.execute("SELECT mood FROM entries WHERE entry_id=%s", ("diary:2026-12-23",)).fetchone()["mood"] == ""


def test_yesterday_entries_can_be_created_but_earlier_dates_are_rejected(environment):
    client, database = environment
    headers = login(client)
    now = datetime.now(timezone.utc)
    created_at = now.isoformat().replace("+00:00", "Z")
    yesterday = (now - timedelta(days=1)).date().isoformat()
    diary = mutation("补记昨天的日记", entry_id=f"diary:{yesterday}")
    diary["entry"]["date"] = yesterday
    diary["entry"]["createdAt"] = created_at
    response = client.post("/v1/sync/push", headers=headers, json=diary)
    assert response.status_code == 200, response.text
    assert response.json()["current"]["entry"]["date"] == yesterday
    moment = mutation("补记昨天的片段", entry_id="moment-yesterday")
    moment["entry"]["date"] = yesterday
    moment["entry"]["createdAt"] = created_at
    response = client.post("/v1/sync/push", headers=headers, json=moment)
    assert response.status_code == 200, response.text
    assert response.json()["current"]["entry"]["date"] == yesterday
    earlier = (now - timedelta(days=2)).date().isoformat()
    rejected = mutation("补记前天", entry_id=f"diary:{earlier}")
    rejected["entry"]["date"] = earlier
    rejected["entry"]["createdAt"] = created_at
    response = client.post("/v1/sync/push", headers=headers, json=rejected)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "PAST_DATE"
    assert response.json()["error"]["message"] == "只能记录今天或昨天的日记或此刻动态，更早的日期不能新增。"


def test_past_entries_cannot_be_created_but_existing_ones_can_be_edited(environment):
    client, database = environment
    headers = login(client)
    payload = mutation("补记过去", entry_id="diary:2020-01-01")
    payload["entry"]["date"] = "2020-01-01"
    payload["entry"]["createdAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    rejected = client.post("/v1/sync/push", headers=headers, json=payload)
    assert rejected.status_code == 422
    assert rejected.json()["error"]["code"] == "PAST_DATE"
    historical = mutation("历史记录", entry_id="diary:2020-01-01")
    historical["entry"]["date"] = "2020-01-01"
    historical["entry"]["createdAt"] = "2020-01-01T00:00:00.000Z"
    assert client.post("/v1/sync/push", headers=headers, json=historical).status_code == 200
    edited = mutation("修改历史记录", entry_id="diary:2020-01-01", revision=1)
    edited["entry"]["date"] = "2020-01-01"
    edited["entry"]["createdAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    response = client.post("/v1/sync/push", headers=headers, json=edited)
    assert response.status_code == 200
    assert response.json()["current"]["entry"]["content"] == "修改历史记录"
