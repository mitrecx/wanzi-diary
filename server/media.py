import hashlib
import io
import re
from datetime import timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, Request
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError

from server.errors import ApiError


MEDIA_ID = re.compile(r"^[a-zA-Z0-9_-]{16,80}$")
MAX_ATTACHMENTS = 9
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 16_000_000
MAIN_EDGE = 2560
THUMB_EDGE = 480
CONTENT_TYPES = {"image/jpeg", "image/png", "image/webp"}
ORPHAN_DAYS = 30


def media_payload(row):
    return {
        "id": row["media_id"], "width": row["width"], "height": row["height"],
        "byteSize": row["byte_size"], "createdAt": row["created_at"].astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"), "uploaded": True,
    }


def attachment_payload(row):
    return {"id": row["media_id"], "width": row["width"], "height": row["height"]}


def media_paths(settings, owner, media_id):
    directory = Path(settings.media_dir) / str(owner) / media_id
    return directory / "main.jpg", directory / "thumb.jpg"


def _jpeg(image, quality):
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=quality, optimize=True, progressive=True)
    return output.getvalue()


def normalize_image(data):
    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"}:
                raise ValueError
            width, height = source.size
            if width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise ValueError
            source.load()
            image = ImageOps.exif_transpose(source)
            if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
                image = image.convert("RGBA")
                background = Image.new("RGB", image.size, "white")
                background.paste(image, mask=image.split()[-1])
                image = background
            else:
                image = image.convert("RGB")
            image.thumbnail((MAIN_EDGE, MAIN_EDGE), Image.Resampling.LANCZOS)
            main = _jpeg(image, 86)
            thumbnail = image.copy()
            thumbnail.thumbnail((THUMB_EDGE, THUMB_EDGE), Image.Resampling.LANCZOS)
            thumb = _jpeg(thumbnail, 80)
            return main, thumb, image.width, image.height
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise ApiError("INVALID_IMAGE", "只支持有效的 JPG、PNG 或 WebP 图片。", 422) from None


def _write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".partial")
    try:
        temporary.write_bytes(data)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _cleanup_orphans(connection, settings, owner):
    records = connection.execute(
        "DELETE FROM media_assets m WHERE owner_id=%s AND NOT referenced AND created_at<now()-(%s * interval '1 day') "
        "AND NOT EXISTS (SELECT 1 FROM entries e, jsonb_array_elements(e.attachments) a "
        "WHERE e.owner_id=m.owner_id AND a->>'id'=m.media_id) "
        "RETURNING media_id",
        (owner, ORPHAN_DAYS),
    ).fetchall()
    return [record["media_id"] for record in records]


def _delete_media_files(settings, owner, media_ids):
    for media_id in media_ids:
        paths = media_paths(settings, owner, media_id)
        for path in paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        try:
            paths[0].parent.rmdir()
        except OSError:
            pass


def install_media_routes(app, settings, database, identity):
    @app.put("/v1/media/{media_id}")
    async def upload(media_id: str, request: Request, session=Depends(identity)):
        if not MEDIA_ID.fullmatch(media_id):
            raise ApiError("INVALID_MEDIA_ID", "图片标识不正确。", 422)
        content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if content_type not in CONTENT_TYPES:
            raise ApiError("INVALID_IMAGE", "只支持有效的 JPG、PNG 或 WebP 图片。", 415)
        length = request.headers.get("content-length", "0")
        if not length.isdigit() or int(length) > MAX_UPLOAD_BYTES:
            raise ApiError("MEDIA_TOO_LARGE", "图片过大，请压缩后重试。", 413)
        data = await request.body()
        if not data or len(data) > MAX_UPLOAD_BYTES:
            raise ApiError("MEDIA_TOO_LARGE", "图片过大，请压缩后重试。", 413)
        digest = hashlib.sha256(data).hexdigest()
        owner = session["user_id"]
        with database.pool.connection() as connection:
            existing = connection.execute("SELECT * FROM media_assets WHERE owner_id=%s AND media_id=%s", (owner, media_id)).fetchone()
            if existing:
                if existing["sha256"] != digest:
                    raise ApiError("MEDIA_CONFLICT", "图片编号已被其他内容使用，请重新添加这张图片。", 409)
                return media_payload(existing)
        main, thumb, width, height = normalize_image(data)
        main_path, thumb_path = media_paths(settings, owner, media_id)
        with database.pool.connection() as connection:
            connection.execute("SELECT id FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()
            existing = connection.execute("SELECT * FROM media_assets WHERE owner_id=%s AND media_id=%s", (owner, media_id)).fetchone()
            if existing:
                if existing["sha256"] != digest:
                    raise ApiError("MEDIA_CONFLICT", "图片编号已被其他内容使用，请重新添加这张图片。", 409)
                return media_payload(existing)
            _write_atomic(main_path, main)
            _write_atomic(thumb_path, thumb)
            try:
                record = connection.execute(
                    "INSERT INTO media_assets(owner_id,media_id,sha256,width,height,byte_size,thumb_size) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING *",
                    (owner, media_id, digest, width, height, len(main), len(thumb)),
                ).fetchone()
            except Exception:
                main_path.unlink(missing_ok=True)
                thumb_path.unlink(missing_ok=True)
                raise
            orphaned = _cleanup_orphans(connection, settings, owner)
        _delete_media_files(settings, owner, orphaned)
        return media_payload(record)

    @app.get("/v1/media/{media_id}")
    def download(media_id: str, variant: Literal["main", "thumb"] = "main", session=Depends(identity)):
        if not MEDIA_ID.fullmatch(media_id):
            raise ApiError("INVALID_MEDIA_ID", "图片标识不正确。", 422)
        owner = session["user_id"]
        with database.pool.connection() as connection:
            record = connection.execute("SELECT media_id FROM media_assets WHERE owner_id=%s AND media_id=%s", (owner, media_id)).fetchone()
        if not record:
            raise ApiError("MEDIA_NOT_FOUND", "这张图片已不存在，请重新添加。", 404)
        path = media_paths(settings, owner, media_id)[0 if variant == "main" else 1]
        if not path.is_file():
            raise ApiError("MEDIA_NOT_FOUND", "这张图片暂时无法读取，请稍后重试。", 404)
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
