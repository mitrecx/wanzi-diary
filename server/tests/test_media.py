import io
import uuid

from fastapi.testclient import TestClient
from PIL import Image

from server.api import Settings, create_app
from server.tests.test_api import environment, login, mutation
from server.tests.test_web import ORIGIN, connect


def image_bytes(width=120, height=80, image_format="JPEG", color="red", exif=None):
    output = io.BytesIO()
    image = Image.new("RGB", (width, height), color)
    image.save(output, format=image_format, **({'exif': exif} if exif else {}))
    return output.getvalue()


def media_id():
    return "photo-" + uuid.uuid4().hex


def upload(client, headers, identifier, data=None, content_type="image/jpeg"):
    request_headers = {"Content-Type": content_type}
    if headers:
        request_headers.update(headers)
    return client.put(f"/v1/media/{identifier}", headers=request_headers, content=data or image_bytes())


def test_media_upload_is_private_normalized_idempotent_and_validated(environment):
    client, database = environment
    alice = login(client)
    bob = login(client, "bob")
    identifier = media_id()
    original = image_bytes(3000, 1500)
    assert upload(client, None, identifier, original).status_code == 401
    first = upload(client, alice, identifier, original)
    assert first.status_code == 200, first.text
    assert first.json()["width"] == 2560 and first.json()["height"] == 1280
    assert upload(client, alice, identifier, original).json() == first.json()
    assert upload(client, alice, identifier, image_bytes(color="blue")).status_code == 409
    assert upload(client, alice, media_id(), b"not an image").status_code == 422
    assert upload(client, alice, media_id(), b"GIF89a", "image/gif").status_code == 415
    assert client.get(f"/v1/media/{identifier}", headers=bob).status_code == 404
    assert upload(client, bob, identifier, original).status_code == 200

    main = client.get(f"/v1/media/{identifier}", headers=alice)
    assert main.status_code == 200 and main.headers["content-type"] == "image/jpeg"
    assert main.headers["cache-control"] == "private, no-store"
    with Image.open(io.BytesIO(main.content)) as processed:
        assert processed.size == (2560, 1280)
        assert not processed.getexif()
    thumb = client.get(f"/v1/media/{identifier}", params={"variant": "thumb"}, headers=alice)
    with Image.open(io.BytesIO(thumb.content)) as processed:
        assert processed.size == (480, 240)
    assert client.get(f"/v1/media/{identifier}", headers={"Authorization": "Bearer forged"}).status_code == 401


def test_entries_reference_owned_media_support_photo_only_and_old_clients_preserve_them(environment):
    client, database = environment
    alice = login(client)
    bob = login(client, "bob")
    first, second = media_id(), media_id()
    assert upload(client, alice, first).status_code == 200
    assert upload(client, alice, second).status_code == 200
    attachments = [{"id": first, "width": 1, "height": 1}, {"id": second}]
    payload = mutation("", "moment-photos")
    payload["entry"].update(attachments=attachments)
    created = client.post("/v1/sync/push", headers=alice, json=payload)
    assert created.status_code == 200, created.text
    entry = created.json()["current"]["entry"]
    assert entry["content"] == ""
    assert [item["id"] for item in entry["attachments"]] == [first, second]
    assert entry["attachments"][0]["width"] == 120 and entry["attachments"][0]["height"] == 80

    old = mutation("旧客户端补充文字", "moment-photos", revision=1)
    updated = client.post("/v1/sync/push", headers=alice, json=old)
    assert updated.status_code == 200, updated.text
    assert [item["id"] for item in updated.json()["current"]["entry"]["attachments"]] == [first, second]

    cleared = mutation("只保留文字", "moment-photos", revision=2)
    cleared["entry"]["attachments"] = []
    removed = client.post("/v1/sync/push", headers=alice, json=cleared)
    assert removed.status_code == 200 and removed.json()["current"]["entry"]["attachments"] == []

    missing = mutation("", "moment-missing")
    missing["entry"]["attachments"] = [{"id": first}, {"id": media_id()}]
    assert client.post("/v1/sync/push", headers=alice, json=missing).status_code == 422
    foreign = mutation("", "moment-foreign")
    foreign_id = media_id()
    assert upload(client, bob, foreign_id).status_code == 200
    foreign["entry"]["attachments"] = [{"id": foreign_id}]
    assert client.post("/v1/sync/push", headers=alice, json=foreign).status_code == 422
    duplicate = mutation("", "moment-duplicate")
    duplicate["entry"]["attachments"] = [{"id": first}, {"id": first}]
    assert client.post("/v1/sync/push", headers=alice, json=duplicate).status_code == 422
    empty = mutation("   ", "moment-empty")
    assert client.post("/v1/sync/push", headers=alice, json=empty).status_code == 422


def test_miniprogram_overwrites_stale_web_but_web_never_overwrites_newer_data(environment, tmp_path):
    original, database = environment
    app = create_app(Settings(database_url=database.address, app_id="wx0000000000000000", app_secret="test-only", web_origin=ORIGIN, media_dir=str(tmp_path / "media")), database=database, exchange_code=lambda code: "openid-" + code, qrcode_provider=lambda scene: b"qr")
    with TestClient(app, base_url=ORIGIN) as client:
        web, phone, _ = connect(client)
        first = mutation("网页先写")
        assert client.post("/v1/sync/push", headers=web, json=first).status_code == 200
        mini = mutation("小程序离线稿", revision=0)
        response = client.post("/v1/sync/push", headers=phone, json=mini)
        assert response.status_code == 200, response.text
        assert response.json()["current"]["entry"]["content"] == "小程序离线稿"
        assert response.json()["current"]["revision"] == 2
        stale_web = mutation("网页旧稿覆盖", revision=1)
        rejected = client.post("/v1/sync/push", headers=web, json=stale_web)
        assert rejected.status_code == 409
        assert rejected.json()["current"]["entry"]["content"] == "小程序离线稿"
        fresh_web = mutation("网页看到后继续修改", revision=2)
        assert client.post("/v1/sync/push", headers=web, json=fresh_web).status_code == 200
        stale_mini = mutation("小程序再次覆盖网页", revision=1)
        overwritten = client.post("/v1/sync/push", headers=phone, json=stale_mini)
        assert overwritten.status_code == 200 and overwritten.json()["current"]["revision"] == 4
        same_mini = mutation("另一个小程序旧版本", revision=2)
        assert client.post("/v1/sync/push", headers=phone, json=same_mini).status_code == 409
        deleted = mutation("", revision=4, deleted=True)
        assert client.post("/v1/sync/push", headers=phone, json=deleted).status_code == 200
        stale_delete = mutation("", revision=4, deleted=True)
        assert client.post("/v1/sync/push", headers=web, json=stale_delete).status_code == 409
        assert client.get("/v1/sync/pull", headers=phone).json()["entries"][0]["deleted"] is True


def test_media_applies_orientation_and_removes_exif_metadata(environment):
    from PIL import Image as PillowImage
    client, database = environment
    alice = login(client)
    identifier = media_id()
    exif = PillowImage.Exif()
    exif[0x0112] = 6
    exif[0x010E] = "私密描述"
    data = image_bytes(100, 50, exif=exif.tobytes())
    response = upload(client, alice, identifier, data)
    assert response.status_code == 200, response.text
    assert (response.json()["width"], response.json()["height"]) == (50, 100)
    main = client.get(f"/v1/media/{identifier}", headers=alice)
    with PillowImage.open(io.BytesIO(main.content)) as processed:
        assert processed.size == (50, 100)
        assert not processed.getexif()
        assert not processed.info.get("exif")
