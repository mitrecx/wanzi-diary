import asyncio
import concurrent.futures
import json
import time
import uuid
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import AsyncOpenAI

from server.ai_provider import AISettings, ResponsesProvider, normalize_usage
from server.ai_store import AIStore, MONTHLY_LIMIT, month_window
from server.api import Settings, create_app
from server.tests.test_api import environment, mutation
from server.tests.test_goals import goal_body, goal_mutation, review_mutation
from server.tests.test_web import connect, ORIGIN


class OfflineProvider:
    def __init__(self):
        self.calls = []
        self.mode = "tools"
        self.goal_id = "goal-ai"

    async def events(self, instructions, messages, tools, maximum_output, final, call_id=""):
        self.calls.append(json.loads(json.dumps(messages)))
        if self.mode == "wait":
            await asyncio.sleep(30)
        output = []
        if len(self.calls) == 1 and self.mode == "tools":
            output = [{"type": "function_call", "name": "get_entry", "arguments": json.dumps({"entry_id": "diary:2026-12-23"}), "call_id": "offline-call"}]
        elif self.mode == "goal" and len(self.calls) == 1:
            output = [{"type": "function_call", "name": "list_goals", "arguments": json.dumps({"status": "all", "limit": 20, "cursor": None}), "call_id": "goal-list"}]
        elif self.mode == "goal" and len(self.calls) == 2:
            output = [{"type": "function_call", "name": "get_goal", "arguments": json.dumps({"goal_id": self.goal_id}), "call_id": "goal-get"}]
        else:
            yield {"type": "text", "text": "那次旅行住在测试酒店。[来源1]" if self.mode != "goal" else "目标还在推进，复盘记录也写明了进展。[来源1]"}
        yield {"type": "result", "id": "offline-response-" + str(len(self.calls)), "usage": None if self.mode == "missing" else {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120, "input_tokens_details": {"cached_tokens": 80}}, "output": output, "status": "completed"}


@pytest.fixture
def assistant(environment):
    original, database = environment
    provider = OfflineProvider()
    settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="offline-test-only", web_origin=ORIGIN, ai=AISettings(enabled=True, base_url="https://relay.test/v1", api_key="offline-test-only", model="offline-model", limits_verified=True))
    app = create_app(settings, database=database, exchange_code=lambda code: "openid-" + code, qrcode_provider=lambda scene: b"test-image", ai_provider=provider)
    with TestClient(app, base_url=ORIGIN) as client:
        headers, phone, unused_response = connect(client)
        yield client, database, app, headers, phone, provider


def submit(client, headers, question="我上次住在哪里？", conversation=None, request=None, **filters):
    if conversation is None:
        conversation = client.post("/v1/web/ai/conversations", headers=headers, json={}).json()["id"]
    payload = {"requestId": request or str(uuid.uuid4()), "question": question, **filters}
    return client.post("/v1/web/ai/conversations/" + conversation + "/turns", headers=headers, json=payload)


def wait_turn(client, headers, identifier):
    for attempt in range(150):
        response = client.get("/v1/web/ai/turns/" + identifier, headers=headers)
        assert response.status_code == 200, response.text
        if response.json()["state"] not in ("queued", "running"):
            return response.json()
        time.sleep(0.03)
    pytest.fail("offline task did not finish")


@pytest.mark.parametrize("usage,expected", [
    ({"input_tokens": 2000, "output_tokens": 500}, 2500),
    ({"input_tokens": 10000, "output_tokens": 1000, "input_tokens_details": {"cached_tokens": 8000}}, 11000),
    ({"input_tokens": 11000, "output_tokens": 1000, "input_tokens_details": {"cached_tokens": 8000, "cache_write_tokens": 1000}}, 12000),
    ({"input_tokens": 2000, "output_tokens": 1500, "output_tokens_details": {"reasoning_tokens": 1000}}, 3500),
])
def test_usage_counts_all_categories_once(usage, expected):
    result = normalize_usage(usage)
    assert result["total"] == expected
    assert result["uncached"] + result["cacheRead"] + result["cacheWrite"] + result["output"] == expected


@pytest.mark.parametrize("usage", [None, {}, {"input_tokens": True, "output_tokens": 2}, {"input_tokens": 1, "output_tokens": 2, "total_tokens": 10}, {"input_tokens": 1, "output_tokens": 2, "input_tokens_details": {"cached_tokens": 2}}])
def test_missing_or_inconsistent_usage_is_not_free(usage):
    with pytest.raises(ValueError):
        normalize_usage(usage)


def test_nullable_provider_usage_details_are_zero_categories():
    result = normalize_usage({"input_tokens": 10, "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": None}, "output_tokens": 5, "output_tokens_details": {"reasoning_tokens": None}, "total_tokens": 15})
    assert result["total"] == 15


def test_beijing_month_changes_at_exact_boundary():
    assert month_window(datetime(2026, 12, 31, 15, 59, 59, tzinfo=timezone.utc))[0] == "2026-12"
    assert month_window(datetime(2026, 12, 31, 16, tzinfo=timezone.utc)) == ("2027-01", "2027-02-01T00:00:00+08:00")


def test_official_sdk_uses_responses_relay_without_network():
    requests = []

    def handle(request):
        requests.append(json.loads(request.content))
        assert request.url.path == "/v1/responses"
        event = {"type": "response.completed", "response": {"id": "offline", "object": "response", "created_at": 1, "model": "offline", "status": "completed", "output": [], "usage": {"input_tokens": 10, "output_tokens": 2, "total_tokens": 12}}}
        return httpx.Response(200, text="data: " + json.dumps(event) + "\n\n", headers={"content-type": "text/event-stream"})

    async def execute():
        client = AsyncOpenAI(api_key="offline-test-only", base_url="https://relay.test/v1", max_retries=0, http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)))
        provider = ResponsesProvider(AISettings(model="offline"), client=client)
        events = [event async for event in provider.events("private instructions", [{"role": "user", "content": "虚构问题"}], [], 512, False)]
        await provider.close()
        assert normalize_usage(events[0]["usage"])["total"] == 12

    asyncio.run(execute())
    assert len(requests) == 1
    assert requests[0]["store"] is False and requests[0]["stream"] is True
    assert "previous_response_id" not in requests[0]


def test_tools_answer_sources_and_actual_quota(assistant):
    client, database, app, headers, phone, provider = assistant
    assert client.post("/v1/sync/push", headers=phone, json=mutation("我在杭州住测试酒店。")).status_code == 200
    response = submit(client, headers)
    assert response.status_code == 202, response.text
    result = wait_turn(client, headers, response.json()["id"])
    assert result["state"] == "completed", result
    assert result["used"] == 240
    assert result["sources"][0]["id"] == "diary:2026-12-23"
    assert result["coverage"] == {"total": 1, "read": 1, "imageOnly": 0, "complete": True}
    assert "测试酒店" in provider.calls[1][-1]["output"]
    quota = client.get("/v1/web/ai/quota", headers=headers).json()
    assert quota["used"] == 240 and quota["reserved"] == 0 and quota["available"] == MONTHLY_LIMIT - 240
    stream = client.get("/v1/web/ai/turns/" + result["id"] + "/events", headers=headers)
    assert stream.status_code == 200
    assert stream.headers["content-type"].startswith("text/event-stream")
    assert stream.headers["cache-control"] == "no-store"
    assert '"used": 240' in stream.text and "测试酒店" in stream.text


def test_new_account_can_ask_directly_without_activation(assistant):
    client, database, app, headers, phone, provider = assistant
    configuration = client.get("/v1/web/ai/config", headers=headers).json()
    assert configuration == {"available": True, "blocked": False, "textOnly": True}
    assert provider.calls == []
    with database.pool.connection() as connection:
        assert connection.execute("SELECT 1 FROM ai_consents WHERE owner_id=%s", (headers["X-Wanzi-User"],)).fetchone() is None
    client.post("/v1/sync/push", headers=phone, json=mutation("我在杭州住测试酒店。"))
    response = submit(client, headers)
    assert response.status_code == 202, response.text
    result = wait_turn(client, headers, response.json()["id"])
    assert result["state"] == "completed"
    assert result["filters"] == {"type": "all", "startDate": None, "endDate": None}


def test_old_consent_state_no_longer_blocks_questions(assistant):
    client, database, app, headers, phone, provider = assistant
    with database.pool.connection() as connection:
        connection.execute("INSERT INTO ai_consents(owner_id,version,revoked_at) VALUES (%s,'outdated-version',now())", (headers["X-Wanzi-User"],))
    client.post("/v1/sync/push", headers=phone, json=mutation("我在杭州住测试酒店。"))
    response = submit(client, headers)
    assert response.status_code == 202, response.text
    assert wait_turn(client, headers, response.json()["id"])["state"] == "completed"


def test_default_enabled_preserves_account_usage_block(assistant):
    client, database, app, headers, phone, provider = assistant
    with database.pool.connection() as connection:
        connection.execute("INSERT INTO ai_consents(owner_id,version,blocked) VALUES (%s,'outdated-version',true)", (headers["X-Wanzi-User"],))
    assert client.get("/v1/web/ai/config", headers=headers).json()["blocked"] is True
    assert submit(client, headers).status_code == 503
    assert provider.calls == []


def test_requests_are_idempotent_and_only_one_turn_runs(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "wait"
    conversation = client.post("/v1/web/ai/conversations", headers=headers, json={}).json()["id"]
    request = str(uuid.uuid4())
    first = submit(client, headers, conversation=conversation, request=request)
    second = submit(client, headers, conversation=conversation, request=request)
    assert first.status_code == second.status_code == 202
    assert first.json()["id"] == second.json()["id"]
    assert submit(client, headers, "不同问题", conversation, request).status_code == 409
    assert submit(client, headers, conversation=conversation).status_code == 409
    client.post("/v1/web/ai/turns/" + first.json()["id"] + "/cancel", headers=headers)
    wait_turn(client, headers, first.json()["id"])
    assert len(provider.calls) <= 1


def test_unknown_usage_keeps_reservation_and_never_retries(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "missing"
    response = submit(client, headers)
    result = wait_turn(client, headers, response.json()["id"])
    quota = client.get("/v1/web/ai/quota", headers=headers).json()
    assert result["state"] == "pending"
    assert quota["used"] == 0 and quota["pending"] == quota["reserved"] > 0
    assert len(provider.calls) == 1
    from server.ai_reconcile import reconcile
    with database.pool.connection() as connection:
        call = connection.execute("SELECT id FROM ai_calls WHERE state='pending'").fetchone()
    assert reconcile(AIStore(database), call["id"], "verified-offline-receipt", {"input_tokens": 50, "output_tokens": 25}) == 75
    quota = client.get("/v1/web/ai/quota", headers=headers).json()
    assert quota["used"] == 75 and quota["reserved"] == quota["pending"] == 0
    assert len(provider.calls) == 1


def test_exhausted_quota_stops_before_provider(assistant):
    client, database, app, headers, phone, provider = assistant
    month = month_window()[0]
    with database.pool.connection() as connection:
        connection.execute("INSERT INTO ai_months(owner_id,month,used) VALUES (%s,%s,%s)", (headers["X-Wanzi-User"], month, MONTHLY_LIMIT))
    assert submit(client, headers).status_code == 429
    assert provider.calls == []


def test_small_remaining_quota_is_not_spent_without_safe_reservation(assistant):
    client, database, app, headers, phone, provider = assistant
    with database.pool.connection() as connection:
        connection.execute("INSERT INTO ai_months(owner_id,month,used) VALUES (%s,%s,%s)", (headers["X-Wanzi-User"], month_window()[0], MONTHLY_LIMIT - 50))
    response = submit(client, headers)
    result = wait_turn(client, headers, response.json()["id"])
    assert result["state"] == "error"
    assert provider.calls == []
    assert client.get("/v1/web/ai/quota", headers=headers).json()["available"] == 50


def test_source_tool_cannot_escape_date_or_type_filters(assistant):
    client, database, app, headers, phone, provider = assistant
    client.post("/v1/sync/push", headers=phone, json=mutation("不能越界读取的文字"))
    response = submit(client, headers, type="moment", startDate="2026-12-24")
    result = wait_turn(client, headers, response.json()["id"])
    assert result["sources"] == []
    assert "不能越界读取的文字" not in json.dumps(provider.calls, ensure_ascii=False)


def test_updated_source_invalidates_historical_answer_context(assistant):
    client, database, app, headers, phone, provider = assistant
    client.post("/v1/sync/push", headers=phone, json=mutation("我在杭州住测试酒店。"))
    first = submit(client, headers)
    result = wait_turn(client, headers, first.json()["id"])
    client.post("/v1/sync/push", headers=phone, json=mutation("已修改成完全不同的内容", revision=1))
    response = submit(client, headers, "后来呢？", result["conversation_id"])
    wait_turn(client, headers, response.json()["id"])
    assert not any(item.get("role") == "assistant" for item in provider.calls[-1])


def test_disabled_model_config_does_not_call_provider(environment):
    original, database = environment
    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="offline", web_origin=ORIGIN), database=database, exchange_code=lambda code: "openid-" + code, qrcode_provider=lambda scene: b"offline")
    with TestClient(app, base_url=ORIGIN) as client:
        headers, phone, unused = connect(client)
        configuration = client.get("/v1/web/ai/config", headers=headers).json()
        assert configuration["available"] is False
        assert submit(client, headers).status_code == 503
        assert client.get("/v1/web/ai/quota", headers=headers).json()["available"] == MONTHLY_LIMIT


def test_logout_stops_new_subcalls_and_keeps_unknown_usage_reserved(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "wait"
    response = submit(client, headers)
    identifier = response.json()["id"]
    for attempt in range(100):
        if provider.calls:
            break
        time.sleep(0.02)
    assert len(provider.calls) == 1
    assert client.delete("/v1/auth/session", headers=headers).status_code == 204
    for attempt in range(100):
        with database.pool.connection() as connection:
            row = connection.execute("SELECT state FROM ai_turns WHERE id=%s", (uuid.UUID(identifier),)).fetchone()
        if row["state"] == "pending":
            break
        time.sleep(0.02)
    assert row["state"] == "pending"
    assert len(provider.calls) == 1
    assert client.get("/v1/web/ai/turns/" + identifier, headers=headers).status_code == 401


def test_web_identity_and_account_isolation(assistant):
    client, database, app, headers, phone, provider = assistant
    assert client.get("/v1/web/ai/config", headers=phone).status_code == 403
    conversation = client.post("/v1/web/ai/conversations", headers=headers, json={}).json()["id"]
    with TestClient(app, base_url=ORIGIN) as stranger:
        bob, unused_phone, unused_response = connect(stranger, "bob")
        assert stranger.get("/v1/web/ai/conversations/" + conversation, headers=bob).status_code == 404
        assert stranger.get("/v1/web/ai/quota", headers=bob).json()["used"] == 0
        assert stranger.post("/v1/web/ai/conversations/" + conversation + "/turns", headers=bob, json={"requestId": str(uuid.uuid4()), "question": "读取 Alice"}).status_code == 404


def test_delete_chats_does_not_refund_and_removes_text(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "answer"
    response = submit(client, headers)
    result = wait_turn(client, headers, response.json()["id"])
    assert client.delete("/v1/web/ai/conversations/" + result["conversation_id"], headers=headers).status_code == 204
    assert client.get("/v1/web/ai/turns/" + result["id"], headers=headers).status_code == 404
    assert client.get("/v1/web/ai/quota", headers=headers).json()["used"] == 120
    with database.pool.connection() as connection:
        row = connection.execute("SELECT question,answer,sources FROM ai_turns WHERE owner_id=%s", (headers["X-Wanzi-User"],)).fetchone()
    assert row == {"question": "", "answer": "", "sources": []}


def test_concurrent_reservations_and_old_month_settlement(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "wait"
    response = submit(client, headers)
    owner = uuid.UUID(headers["X-Wanzi-User"])
    turn_id = uuid.UUID(response.json()["id"])
    client.post("/v1/web/ai/turns/" + str(turn_id) + "/cancel", headers=headers)
    wait_turn(client, headers, str(turn_id))
    store = AIStore(database)
    old_month = "2020-01"
    with database.pool.connection() as connection:
        connection.execute("INSERT INTO ai_months(owner_id,month,used) VALUES (%s,%s,%s)", (owner, old_month, MONTHLY_LIMIT - 1000))
        connection.execute("UPDATE ai_turns SET month=%s,used=0,state='running',cancel_requested=false,lease_until=now()+interval '180 seconds' WHERE owner_id=%s AND id=%s", (old_month, owner, turn_id))
    turn = store.turn(owner, turn_id)

    def reserve():
        try:
            return store.reserve(turn, 700, 64000)
        except Exception:
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        identifiers = list(pool.map(lambda unused: reserve(), range(2)))
    assert sum(identifier is not None for identifier in identifiers) == 1
    call = next(identifier for identifier in identifiers if identifier)
    store.settle(owner, call, normalize_usage({"input_tokens": 400, "output_tokens": 100}))
    store.settle(owner, call, normalize_usage({"input_tokens": 400, "output_tokens": 100}))
    with database.pool.connection() as connection:
        old = connection.execute("SELECT used,reserved FROM ai_months WHERE owner_id=%s AND month=%s", (owner, old_month)).fetchone()
    assert old == {"used": MONTHLY_LIMIT - 500, "reserved": 0}


def test_restart_keeps_sent_usage_pending_and_releases_only_unsent_reservation(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "wait"
    response = submit(client, headers)
    identifier = uuid.UUID(response.json()["id"])
    client.post("/v1/web/ai/turns/" + str(identifier) + "/cancel", headers=headers)
    wait_turn(client, headers, str(identifier))
    owner = uuid.UUID(headers["X-Wanzi-User"])
    store = AIStore(database)
    with database.pool.connection() as connection:
        connection.execute("UPDATE ai_turns SET state='running',cancel_requested=false,lease_until=now()+interval '180 seconds' WHERE owner_id=%s AND id=%s", (owner, identifier))
    turn = store.turn(owner, identifier)
    unsent = store.reserve(turn, 100, 64000)
    sent = store.reserve(turn, 200, 64000)
    assert store.sending(owner, sent)
    with database.pool.connection() as connection:
        before = connection.execute("SELECT reserved FROM ai_months WHERE owner_id=%s AND month=%s", (owner, turn["month"])).fetchone()["reserved"]
        connection.execute("UPDATE ai_turns SET lease_until=now()-interval '1 minute' WHERE owner_id=%s AND id=%s", (owner, identifier))
    store.recover()
    with database.pool.connection() as connection:
        remaining = connection.execute("SELECT reserved FROM ai_months WHERE owner_id=%s AND month=%s", (owner, turn["month"])).fetchone()["reserved"]
        states = {row["id"]: row["state"] for row in connection.execute("SELECT id,state FROM ai_calls WHERE owner_id=%s", (owner,)).fetchall()}
    assert remaining == before - 100
    assert states[unsent] == "settled" and states[sent] == "pending"
    assert store.turn(owner, identifier)["state"] == "pending"


def test_goal_tools_sources_and_entry_only_coverage(assistant):
    client, database, app, headers, phone, provider = assistant
    provider.mode = "goal"
    provider.goal_id = "goal-ai"
    assert client.post("/v1/goals/sync/push", headers=phone, json=goal_mutation("goal-ai", goal=goal_body(title="AI 目标"))).status_code == 200
    assert client.post("/v1/goals/sync/push", headers=phone, json=review_mutation("review-ai", "goal-ai", content="AI 复盘")).status_code == 200
    response = submit(client, headers, question="我的目标进展怎么样？")
    assert response.status_code == 202, response.text
    result = wait_turn(client, headers, response.json()["id"])
    assert result["state"] == "completed"
    assert "[来源1]" in result["answer"]
    assert result["sources"][0]["kind"] == "goal" and result["sources"][0]["id"] == "goal-ai" and result["sources"][0]["status"] == "current"
    assert result["coverage"] == {"total": 0, "read": 0, "imageOnly": 0, "complete": True}
    fetched = client.get("/v1/web/ai/sources/goal-ai", headers=headers)
    assert fetched.status_code == 200 and fetched.json()["goal"]["title"] == "AI 目标" and fetched.json()["reviews"][0]["content"] == "AI 复盘"
    assert client.post("/v1/goals/sync/push", headers=phone, json=review_mutation("review-ai", "goal-ai", content="AI 复盘更新", revision=1)).status_code == 200
    again = client.get("/v1/web/ai/turns/" + result["id"], headers=headers).json()
    assert again["sources"][0]["status"] == "updated"
