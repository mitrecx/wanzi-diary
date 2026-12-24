import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from server.api import Settings, create_app
from server.tests.test_api import environment, login, mutation


ORIGIN = "https://diary.test"


@pytest.fixture
def browser(environment):
    original, database = environment
    images = []

    def image(scene):
        images.append(scene)
        return b"test-image"

    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only", web_origin=ORIGIN), database=database, exchange_code=lambda code: "openid-" + code, qrcode_provider=image)
    with TestClient(app, base_url=ORIGIN) as client:
        yield client, database, app, images


def start(client, remember=False):
    response = client.post("/v1/web/login", headers={"Origin": ORIGIN}, json={"remember": remember})
    assert response.status_code == 200, response.text
    assert len(response.json()["id"]) == 32
    assert response.json()["scanUrl"] == f"{ORIGIN}/wanzi-login/{response.json()['id']}"
    assert "HttpOnly" in response.headers["set-cookie"] and "Secure" in response.headers["set-cookie"]
    return response.json()["id"]


def connect(client, code="alice", remember=False):
    phone = login(client, code)
    request_id = start(client, remember)
    assert client.get(f"/v1/web/login/{request_id}/scan", headers=phone).status_code == 200
    assert client.post(f"/v1/web/login/{request_id}/decision", headers=phone, json={"confirm": True}).status_code == 200
    response = client.post(f"/v1/web/login/{request_id}/claim", headers={"Origin": ORIGIN})
    assert response.status_code == 200, response.text
    session = response.json()
    return {"Origin": ORIGIN, "X-Wanzi-CSRF": session["csrfToken"], "X-Wanzi-User": session["userId"]}, phone, response


def test_login_requires_phone_confirmation_original_browser_and_one_time_claim(browser):
    client, database, app, images = browser
    request_id = start(client)
    secret = client.cookies.get("wanzi_login")
    assert client.post(f"/v1/web/login/{request_id}/claim", headers={"Origin": ORIGIN}).status_code == 409
    with TestClient(app, base_url=ORIGIN) as stranger:
        assert stranger.get(f"/v1/web/login/{request_id}").status_code == 404
        assert stranger.get(f"/v1/web/login/{request_id}/qr").status_code == 404
    phone = login(client)
    assert client.get(f"/v1/web/login/{request_id}/scan", headers=phone).json()["origin"] == ORIGIN
    assert client.get(f"/v1/web/login/{request_id}").json()["state"] == "scanned"
    assert client.post(f"/v1/web/login/{request_id}/decision", headers=phone, json={"confirm": True}).status_code == 200
    response = client.post(f"/v1/web/login/{request_id}/claim", headers={"Origin": ORIGIN})
    assert response.status_code == 200
    assert "token" not in response.json() and "openid" not in response.text
    assert "Max-Age" not in response.headers.get_list("set-cookie")[0]
    client.cookies.set("wanzi_login", secret)
    assert client.post(f"/v1/web/login/{request_id}/claim", headers={"Origin": ORIGIN}).status_code == 409
    assert client.get("/v1/web/session").json()["userId"] == response.json()["userId"]


def test_qr_is_browser_bound_cached_and_expired_requests_are_rejected(browser):
    client, database, app, images = browser
    request_id = start(client)
    for attempt in range(2):
        response = client.get(f"/v1/web/login/{request_id}/qr")
        assert response.status_code == 200 and response.headers["content-type"] == "image/png"
        assert response.headers["cache-control"] == "no-store"
    assert images == [request_id]
    with database.pool.connection() as connection:
        connection.execute("UPDATE web_login_requests SET expires_at=now()-interval '1 minute' WHERE id=%s", (request_id,))
    assert client.get(f"/v1/web/login/{request_id}").json()["state"] == "expired"
    assert client.get(f"/v1/web/login/{request_id}/qr").status_code == 410
    assert client.get(f"/v1/web/login/{request_id}/scan", headers=login(client)).status_code == 410


def test_refresh_invalidates_previous_request_and_cancel_cannot_be_claimed(browser):
    client, database, app, images = browser
    first = start(client)
    second = start(client)
    assert client.get(f"/v1/web/login/{first}").status_code == 404
    phone = login(client)
    client.get(f"/v1/web/login/{second}/scan", headers=phone)
    client.post(f"/v1/web/login/{second}/decision", headers=phone, json={"confirm": False})
    assert client.get(f"/v1/web/login/{second}").json()["state"] == "cancelled"
    assert client.post(f"/v1/web/login/{second}/claim", headers={"Origin": ORIGIN}).status_code == 409


def test_cookie_auth_csrf_origin_account_binding_and_logout(browser):
    client, database, app, images = browser
    headers, phone, response = connect(client)
    assert client.post("/v1/sync/push", headers=headers, json=mutation()).status_code == 200
    assert client.get("/v1/sync/pull", headers={"X-Wanzi-User": headers["X-Wanzi-User"]}).status_code == 200
    assert client.post("/v1/sync/push", json=mutation()).status_code == 409
    assert client.post("/v1/sync/push", headers={**headers, "X-Wanzi-CSRF": "wrong"}, json=mutation()).status_code == 403
    assert client.post("/v1/sync/push", headers={**headers, "Origin": "https://attacker.test"}, json=mutation()).status_code == 403
    assert client.get("/v1/sync/pull", headers={"X-Wanzi-User": str(uuid.uuid4())}).status_code == 409
    assert client.delete("/v1/auth/session", headers=headers).status_code == 204
    assert client.get("/v1/web/session").status_code == 401
    assert client.get("/v1/sync/pull", headers=phone).status_code == 200


def test_two_wechat_users_web_sessions_remain_isolated(browser):
    alice, database, app, images = browser
    alice_headers, phone, response = connect(alice)
    alice.post("/v1/sync/push", headers=alice_headers, json=mutation("Alice 的私密内容"))
    with TestClient(app, base_url=ORIGIN) as bob:
        bob_headers, bob_phone, response = connect(bob, "bob", remember=True)
        assert "Max-Age=604800" in response.headers.get_list("set-cookie")[0]
        assert bob.get("/v1/sync/pull", headers=bob_headers).json()["entries"] == []
        assert bob.get("/v1/sync/pull", headers=alice_headers).status_code == 409
        result = bob.post("/v1/search", headers=bob_headers, json={"query": "Alice", "type": "all"})
        assert result.json()["entries"] == []
        assert bob.get(f"/v1/web/login/{start(alice)}/scan", headers=bob_headers).status_code == 403


def test_phone_scan_cannot_be_switched_to_another_user(browser):
    client, database, app, images = browser
    request_id = start(client)
    alice = login(client)
    bob = login(client, "bob")
    assert client.get(f"/v1/web/login/{request_id}/scan", headers=alice).status_code == 200
    assert client.get(f"/v1/web/login/{request_id}/scan", headers=bob).status_code == 409
    assert client.post(f"/v1/web/login/{request_id}/decision", headers=bob, json={"confirm": True}).status_code == 409


def test_expired_session_and_untrusted_origin_do_not_allow_writes(browser):
    client, database, app, images = browser
    assert client.post("/v1/web/login", json={}).status_code == 403
    assert client.post("/v1/web/login", headers={"Origin": "https://other.test"}, json={}).status_code == 403
    headers, phone, response = connect(client)
    with database.pool.connection() as connection:
        record = connection.execute("SELECT token_hash,expires_at FROM web_sessions").fetchone()
        assert record["token_hash"] != client.cookies.get("wanzi_session")
        connection.execute("UPDATE web_sessions SET expires_at=%s", (datetime.now(timezone.utc) - timedelta(seconds=1),))
    assert client.post("/v1/sync/push", headers=headers, json=mutation()).status_code == 401


def test_keyword_search_is_literal_private_and_excludes_deleted(browser):
    client, database, app, images = browser
    headers, phone, response = connect(client)
    client.post("/v1/sync/push", headers=phone, json=mutation("100% 的平静_🙂"))
    client.post("/v1/sync/push", headers=phone, json=mutation("另一个想法", "moment-search"))
    assert len(client.post("/v1/search", headers=headers, json={"query": "%", "type": "all"}).json()["entries"]) == 1
    assert client.post("/v1/search", headers=headers, json={"query": "平静", "type": "moment"}).json()["entries"] == []
    assert client.post("/v1/search", headers=headers, json={"query": "' OR 1=1 --", "type": "all"}).json()["entries"] == []
    client.post("/v1/sync/push", headers=phone, json=mutation(entry_id="diary:2026-12-23", revision=1, deleted=True))
    assert client.post("/v1/search", headers=headers, json={"query": "平静", "type": "all"}).json()["entries"] == []
    assert client.post("/v1/search", headers=headers, json={"query": "   ", "type": "all"}).status_code == 400


def test_insecure_cookie_is_for_loopback_development_only(environment):
    client, database = environment
    with pytest.raises(RuntimeError, match="本机"):
        create_app(Settings(database_url=database.address, web_origin="http://public.test", web_secure_cookies=False), database=database)
