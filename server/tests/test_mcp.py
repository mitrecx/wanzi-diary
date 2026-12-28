import hashlib
import base64
import asyncio
import socket
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import httpx
import httpx2
import uvicorn
from fastapi.testclient import TestClient
from mcp import Client

from server.api import Settings, create_app
from server.tests.test_api import environment, login, mutation


PUBLIC_URL = "https://diary.test/wanzi-api/mcp/"


@pytest.fixture
def remote(environment):
    original, database = environment
    settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only")
    settings.mcp_url = PUBLIC_URL
    app = create_app(settings, database=database, exchange_code=lambda code: "openid-" + code)
    with TestClient(app, base_url="https://diary.test") as client:
        yield client, database, app


def connect(client, account="alice", name="我的测试助手"):
    session = login(client, account)
    response = client.post("/v1/mcp/connections", headers=session, json={"name": name})
    assert response.status_code == 201, response.text
    result = response.json()
    return session, {"Authorization": "Bearer " + result["token"]}, result


def rpc(client, headers, method, params=None):
    response = client.post("/mcp/", headers={**headers, "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})
    assert response.status_code == 200, response.text
    return response.json()


def call(client, headers, name, arguments=None):
    response = rpc(client, headers, "tools/call", {"name": name, "arguments": arguments or {}})
    assert "error" not in response, response
    result = response["result"]
    assert not result.get("isError", False), result
    return result["structuredContent"]


def test_management_requires_login_and_only_returns_a_new_secret_once(remote):
    client, database, app = remote
    assert client.get("/v1/mcp/connections").status_code == 401
    assert client.post("/v1/mcp/connections", json={"name": "anonymous"}).status_code == 401
    session, access, result = connect(client)
    assert result["url"] == PUBLIC_URL
    assert result["token"].startswith("wzmcp_")
    assert result["connection"]["name"] == "我的测试助手"
    assert result["connection"]["expiresAt"] is None
    listing = client.get("/v1/mcp/connections", headers=session)
    assert listing.status_code == 200
    assert listing.json()["configured"] is True
    assert len(listing.json()["connections"]) == 1
    assert result["token"] not in listing.text
    with database.pool.connection() as connection:
        stored = connection.execute("SELECT token_hash,resource_url FROM mcp_connections").fetchone()
    assert stored["token_hash"] == hashlib.sha256(result["token"].encode()).hexdigest()
    assert stored["resource_url"] == PUBLIC_URL


def test_separate_accounts_cannot_list_or_revoke_each_others_connections(remote):
    client, database, app = remote
    alice, access, result = connect(client)
    bob = login(client, "bob")
    assert client.get("/v1/mcp/connections", headers=bob).json()["connections"] == []
    assert client.delete("/v1/mcp/connections/" + result["connection"]["id"], headers=bob).status_code == 404
    assert len(client.get("/v1/mcp/connections", headers=alice).json()["connections"]) == 1


def test_mcp_credentials_are_read_only_and_cannot_be_used_as_an_application_session(remote):
    client, database, app = remote
    session, access, result = connect(client)
    assert client.get("/v1/sync/pull", headers=access).status_code == 401
    assert client.post("/v1/sync/push", headers=access, json=mutation()).status_code == 401
    assert client.post("/v1/mcp/connections", headers=access, json={"name": "not allowed"}).status_code == 401
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    for headers in [{}, session, {"Authorization": "Bearer forged"}]:
        assert client.post("/mcp/", headers={**headers, "Accept": "application/json, text/event-stream"}, json=request).status_code == 401


def test_real_mcp_initialization_and_tool_discovery(remote):
    client, database, app = remote
    session, access, result = connect(client)
    initialized = rpc(client, access, "initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "wanzi-integration-test", "version": "1.0"}})
    assert "serverInfo" in initialized["result"]
    response = rpc(client, access, "tools/list")
    tools = response["result"]["tools"]
    assert {tool["name"] for tool in tools} == {"list_entries", "search_entries", "get_entry", "list_goals", "get_goal"}
    assert all(tool["annotations"]["readOnlyHint"] is True for tool in tools)
    assert all(tool["annotations"]["destructiveHint"] is False for tool in tools)


def test_mcp_reads_complete_original_text_and_enforces_account_isolation(remote):
    client, database, app = remote
    alice, alice_access, alice_result = connect(client)
    bob, bob_access, bob_result = connect(client, "bob")
    content = "原文🙂\n" + "长日记不能被摘要替换。" * 800
    assert client.post("/v1/sync/push", headers=alice, json=mutation(content)).status_code == 200
    assert client.post("/v1/sync/push", headers=bob, json=mutation("Bob 自己的日记")).status_code == 200
    record = call(client, alice_access, "get_entry", {"entry_id": "diary:2026-12-23"})
    assert record["entry"]["content"] == content
    assert call(client, bob_access, "get_entry", {"entry_id": "diary:2026-12-23"})["entry"]["content"] == "Bob 自己的日记"
    assert client.post("/v1/sync/push", headers=alice, json=mutation("Alice 的独立片段", "moment-alice-only")).status_code == 200
    missing = rpc(client, bob_access, "tools/call", {"name": "get_entry", "arguments": {"entry_id": "moment-alice-only"}})["result"]
    assert missing["isError"] is True
    assert "Alice" not in str(missing)
    assert client.post("/v1/sync/push", headers=alice, json=mutation(revision=1, deleted=True)).status_code == 200
    removed = rpc(client, alice_access, "tools/call", {"name": "get_entry", "arguments": {"entry_id": "diary:2026-12-23"}})["result"]
    assert removed["isError"] is True
    assert "长日记" not in str(removed)


def test_mcp_listing_is_paginated_date_filtered_and_does_not_repeat_entries(remote):
    client, database, app = remote
    session, access, result = connect(client)
    for index in range(7):
        payload = mutation("当天片段" + str(index), "moment-page-" + str(index))
        payload["entry"]["date"] = "2026-12-22" if index < 2 else "2026-12-23"
        assert client.post("/v1/sync/push", headers=session, json=payload).status_code == 200
    found = []
    cursor = None
    while True:
        arguments = {"start_date": "2026-12-23", "end_date": "2026-12-23", "limit": 2}
        if cursor:
            arguments["cursor"] = cursor
        page = call(client, access, "list_entries", arguments)
        found.extend(page["entries"])
        if not page["hasMore"]:
            assert page["nextCursor"] is None
            break
        cursor = page["nextCursor"]
        assert isinstance(cursor, str) and cursor
        assert len(found) < 10
    assert len(found) == 5
    assert len({entry["id"] for entry in found}) == 5
    assert all(entry["date"] == "2026-12-23" for entry in found)


def test_mcp_searches_literal_chinese_keywords_and_validates_inputs(remote):
    client, database, app = remote
    session, access, result = connect(client)
    assert client.post("/v1/sync/push", headers=session, json=mutation("今天晨跑后很开心")).status_code == 200
    assert client.post("/v1/sync/push", headers=session, json=mutation("另外一件事", "moment-unrelated")).status_code == 200
    page = call(client, access, "search_entries", {"query": "晨跑"})
    assert [entry["id"] for entry in page["entries"]] == ["diary:2026-12-23"]
    assert call(client, access, "search_entries", {"query": "%_' OR 1=1 --"})["entries"] == []
    for name, arguments in [
        ("search_entries", {"query": " "}),
        ("list_entries", {"start_date": "2026-02-30"}),
        ("list_entries", {"start_date": "2026-12-24", "end_date": "2026-12-23"}),
        ("list_entries", {"limit": 1000}),
        ("list_entries", {"cursor": "not-a-valid-cursor"}),
    ]:
        response = rpc(client, access, "tools/call", {"name": name, "arguments": arguments})
        assert "error" in response or response["result"].get("isError") is True


def test_expired_revoked_or_wrong_resource_tokens_cannot_read(remote):
    client, database, app = remote
    session, access, result = connect(client)
    assert client.delete("/v1/mcp/connections/" + result["connection"]["id"], headers=session).status_code == 204
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    headers = {**access, "Accept": "application/json, text/event-stream"}
    assert client.post("/mcp/", headers=headers, json=body).status_code == 401
    for field, value in [("expires_at", datetime.now(timezone.utc) - timedelta(seconds=1)), ("resource_url", "https://another.test/mcp/")]:
        session, access, result = connect(client)
        with database.pool.connection() as connection:
            connection.execute("UPDATE mcp_connections SET " + field + "=%s WHERE id=%s", (value, uuid.UUID(result["connection"]["id"])))
        assert client.post("/mcp/", headers={**access, "Accept": "application/json, text/event-stream"}, json=body).status_code == 401


def test_connection_creation_limits_and_validation(remote):
    client, database, app = remote
    session = login(client)
    for payload in [{"name": " "}, {"name": "a" * 65}, {"name": "test", "ownerId": "forged"}]:
        assert client.post("/v1/mcp/connections", headers=session, json=payload).status_code == 422
    for index in range(10):
        assert client.post("/v1/mcp/connections", headers=session, json={"name": "连接 " + str(index)}).status_code == 201
    assert client.post("/v1/mcp/connections", headers=session, json={"name": "超出上限"}).status_code == 409


def test_invalid_cursor_structure_returns_error_instead_of_empty_history(remote):
    client, database, app = remote
    session, access, result = connect(client)
    cursor = base64.urlsafe_b64encode(b'[null,"moment-test"]').decode().rstrip("=")
    response = rpc(client, access, "tools/call", {"name": "list_entries", "arguments": {"cursor": cursor}})
    assert response["result"].get("isError") is True


def test_official_sdk_over_real_http_keeps_concurrent_accounts_isolated(environment):
    original, database = environment
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(32)
    port = listener.getsockname()[1]
    address = f"http://127.0.0.1:{port}"
    settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only", mcp_url=address + "/mcp/")
    app = create_app(settings, database=database, exchange_code=lambda code: "sdk-openid-" + code)
    service = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    thread = threading.Thread(target=service.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()

    class BearerAuth(httpx2.Auth):
        def __init__(self, token):
            self.token = token

        def auth_flow(self, request):
            request.headers["Authorization"] = "Bearer " + self.token
            yield request

    async def verify(first_token, second_token):
        async with Client(address + "/mcp/", auth=BearerAuth(first_token)) as first:
            async with Client(address + "/mcp/", auth=BearerAuth(second_token)) as second:
                tools = await first.list_tools()
                assert {tool.name for tool in tools.tools} == {"list_entries", "search_entries", "get_entry", "list_goals", "get_goal"}

                async def check(client, expected):
                    result = await client.call_tool("get_entry", {"entry_id": "diary:2026-12-23"})
                    assert not result.is_error
                    assert result.structured_content["entry"]["content"] == expected

                await asyncio.gather(*(check(first if index % 2 == 0 else second, "Alice 的 SDK 日记" if index % 2 == 0 else "Bob 的 SDK 日记") for index in range(12)))
                page = await first.call_tool("search_entries", {"query": "SDK"})
                assert not page.is_error
                assert len(page.structured_content["entries"]) == 1
                assert page.structured_content["entries"][0]["id"] == "diary:2026-12-23"

    try:
        deadline = time.monotonic() + 10
        while not service.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(.03)
        assert service.started
        with httpx.Client(base_url=address, timeout=20) as client:
            alice, first_access, first = connect(client, "alice-sdk")
            bob, second_access, second = connect(client, "bob-sdk")
            assert client.post("/v1/sync/push", headers=alice, json=mutation("Alice 的 SDK 日记")).status_code == 200
            assert client.post("/v1/sync/push", headers=bob, json=mutation("Bob 的 SDK 日记")).status_code == 200
            asyncio.run(verify(first["token"], second["token"]))
            assert client.delete("/v1/mcp/connections/" + first["connection"]["id"], headers=alice).status_code == 204
            response = client.post("/mcp/", headers={**first_access, "Accept": "application/json, text/event-stream"}, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
            assert response.status_code == 401
    finally:
        service.should_exit = True
        thread.join(timeout=10)
        listener.close()
        assert not thread.is_alive()

def test_connection_accepts_optional_expiry_days(remote):
    client, database, app = remote
    session = login(client)
    response = client.post("/v1/mcp/connections", headers=session, json={"name": "一月有效", "expiresDays": 30})
    assert response.status_code == 201, response.text
    expires = datetime.fromisoformat(response.json()["connection"]["expiresAt"].replace("Z", "+00:00"))
    assert expires > datetime.now(timezone.utc)
    for payload in [{"name": "invalid", "expiresDays": 0}, {"name": "invalid", "expiresDays": 366}]:
        assert client.post("/v1/mcp/connections", headers=session, json=payload).status_code == 422
