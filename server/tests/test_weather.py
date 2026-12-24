import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from server.api import Settings, create_app
from server.errors import ApiError
from server.tests.test_api import environment, login, mutation
from server.weather import format_place, format_weather, weather_text


def weather_app(environment, provider):
    original, database = environment
    settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only")
    return create_app(settings, database=database, exchange_code=lambda code: "openid-" + code, weather_provider=provider)


def test_weather_requires_login_and_validates_coordinates(environment):
    calls = []
    app = weather_app(environment, lambda lat, lon: calls.append((lat, lon)) or {"place": "上海市 黄浦区", "weather": "晴 20°C"})
    client = TestClient(app)
    assert client.get("/v1/weather?lat=31.23&lon=121.47").status_code == 401
    session = login(client)
    response = client.get("/v1/weather?lat=31.23&lon=121.47", headers=session)
    assert response.status_code == 200
    assert response.json() == {"place": "上海市 黄浦区", "weather": "晴 20°C"}
    assert calls
    for query in ("lat=91&lon=121", "lat=31&lon=181", "lat=abc&lon=121"):
        assert client.get("/v1/weather?" + query, headers=session).status_code == 422


def test_weather_is_cached_by_rounded_location_and_provider_failure_is_503(environment):
    calls = []

    def provider(lat, lon):
        calls.append((lat, lon))
        return {"place": "北京市 朝阳区", "weather": "多云 8°C"}

    app = weather_app(environment, provider)
    client = TestClient(app)
    session = login(client)
    assert client.get("/v1/weather?lat=39.901&lon=116.401", headers=session).status_code == 200
    assert client.get("/v1/weather?lat=39.904&lon=116.404", headers=session).status_code == 200
    assert len(calls) == 1

    def unavailable(lat, lon):
        raise ApiError("WEATHER_UNAVAILABLE", "暂时无法获取天气，写日记不受影响。", 503)

    failing = weather_app(environment, unavailable)
    failing_client = TestClient(failing)
    failing_session = login(failing_client)
    response = failing_client.get("/v1/weather?lat=31.23&lon=121.47", headers=failing_session)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "WEATHER_UNAVAILABLE"


def test_weather_formatting_helpers():
    assert format_place({"principalSubdivision": "上海市", "city": "上海市", "locality": "黄浦区", "other": "x"}) == "上海市 黄浦区"
    assert format_place({"city": "深圳市", "locality": "南山区"}) == "深圳市 南山区"
    assert format_weather("晴", 19.6) == "晴 20°C"
    assert weather_text(0) == "晴"
    assert weather_text(61) == "小雨"
    with pytest.raises(ApiError):
        format_weather("雨", "bad")


def push(client, headers, content, fields):
    payload = mutation(content)
    payload["entry"].update(fields)
    return client.post("/v1/sync/push", headers=headers, json=payload)


def test_diary_place_and_weather_sync_and_old_client_updates_preserve_them(environment):
    original, database = environment
    settings = Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only")
    app = create_app(settings, database=database, exchange_code=lambda code: "openid-" + code)
    client = TestClient(app)
    session = login(client)
    first = push(client, session, "带位置天气的日记", {"place": "上海市 黄浦区", "weather": "晴 20°C"})
    assert first.status_code == 200, first.text
    assert first.json()["current"]["entry"]["place"] == "上海市 黄浦区"
    assert first.json()["current"]["entry"]["weather"] == "晴 20°C"
    pulled = client.get("/v1/sync/pull", headers=session).json()
    assert pulled["entries"][0]["entry"]["place"] == "上海市 黄浦区"
    assert pulled["entries"][0]["entry"]["weather"] == "晴 20°C"

    # Old client omits place/weather; existing values stay intact.
    old = mutation("旧客户端修改正文")
    old["baseRevision"] = 1
    updated = client.post("/v1/sync/push", headers=session, json=old)
    assert updated.status_code == 200, updated.text
    assert updated.json()["current"]["entry"]["content"] == "旧客户端修改正文"
    assert updated.json()["current"]["entry"]["place"] == "上海市 黄浦区"
    assert updated.json()["current"]["entry"]["weather"] == "晴 20°C"

    # New client can explicitly change or clear fields.
    revised = push(client, session, "再次修改", {"place": "北京市 朝阳区", "weather": "多云 8°C"})
    assert revised.status_code == 409
    revised_payload = mutation("再次修改")
    revised_payload["baseRevision"] = 2
    revised_payload["entry"].update({"place": "北京市 朝阳区", "weather": "多云 8°C"})
    changed = client.post("/v1/sync/push", headers=session, json=revised_payload)
    assert changed.status_code == 200
    assert changed.json()["current"]["entry"]["place"] == "北京市 朝阳区"

    moment_payload = mutation("片段不保存位置天气", "moment-place")
    moment_payload["entry"].update({"place": "应被忽略", "weather": "应被忽略"})
    moment = client.post("/v1/sync/push", headers=session, json=moment_payload)
    assert moment.status_code == 200
    assert moment.json()["current"]["entry"]["place"] == ""
    assert moment.json()["current"]["entry"]["weather"] == ""
