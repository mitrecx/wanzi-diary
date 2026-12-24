import hashlib
import json
import os
import secrets
import threading
import time
import uuid
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal

import httpx
import psycopg
from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg_pool import PoolTimeout
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator

from server.database import Database
from server.errors import ApiError
from server.mcp_service import create_mcp_service, install_mcp_routes
from server.weather import install_weather_routes
from server.web import install_web_routes, web_identity


@dataclass
class Settings:
    database_url: str = field(repr=False)
    app_id: str = ""
    app_secret: str = field(default="", repr=False)
    session_days: int = 30
    web_origin: str = ""
    web_secure_cookies: bool = True
    qr_environment: str = "release"
    mcp_url: str = ""

    @classmethod
    def from_environment(cls):
        address = os.environ.get("WANZI_DATABASE_URL", "")
        if not address:
            raise RuntimeError("请在服务端配置 WANZI_DATABASE_URL")
        return cls(address, os.environ.get("WANZI_WECHAT_APP_ID", ""), os.environ.get("WANZI_WECHAT_APP_SECRET", ""),
                   web_origin=os.environ.get("WANZI_WEB_ORIGIN", "").rstrip("/"),
                   web_secure_cookies=os.environ.get("WANZI_WEB_LOCAL_HTTP", "") != "1",
                   qr_environment=os.environ.get("WANZI_WECHAT_QR_ENV", "release"),
                   mcp_url=os.environ.get("WANZI_MCP_URL", ""))


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: StrictStr = Field(min_length=1, max_length=128)


class EntryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["diary", "moment"]
    date: StrictStr
    title: StrictStr = Field(default="", max_length=40)
    content: StrictStr
    mood: Literal["", "calm", "happy", "moved", "low", "tired"] = ""
    place: StrictStr | None = Field(default=None, max_length=80)
    weather: StrictStr | None = Field(default=None, max_length=60)
    createdAt: StrictStr

    @field_validator("date")
    @classmethod
    def validate_date(cls, value):
        if date.fromisoformat(value).isoformat() != value:
            raise ValueError("日期格式不正确")
        return value

    @field_validator("createdAt")
    @classmethod
    def validate_timestamp(cls, value):
        timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            raise ValueError("记录时间必须带时区")
        return value

    @model_validator(mode="after")
    def validate_content(self):
        self.content = self.content.replace("\r\n", "\n").replace("\r", "\n")
        self.title = self.title.strip() if self.type == "diary" else ""
        if self.type == "moment":
            self.place = ""
            self.weather = ""
        else:
            if self.place is not None:
                self.place = self.place.strip()
            if self.weather is not None:
                self.weather = self.weather.strip()
        if not self.content.strip() or len(self.content) > (10000 if self.type == "diary" else 1000):
            raise ValueError("正文为空或超过字数限制")
        return self


class MutationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mutationId: StrictStr = Field(pattern=r"^[a-zA-Z0-9_-]{8,120}$")
    entryId: StrictStr = Field(pattern=r"^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$")
    baseRevision: StrictInt = Field(ge=0, le=9007199254740000)
    deleted: StrictBool
    entry: EntryInput | None

    @model_validator(mode="after")
    def validate_entry(self):
        if self.deleted != (self.entry is None):
            raise ValueError("删除标记与正文不一致")
        if self.entry:
            if self.entry.type == "diary" and self.entryId != "diary:" + self.entry.date:
                raise ValueError("日记标识必须与日期一致")
            if self.entry.type == "moment" and not self.entryId.startswith("moment-"):
                raise ValueError("片段标识不正确")
        return self


def iso(timestamp):
    return timestamp.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def serialize_entry(row):
    if row is None:
        return None
    entry = None if row["deleted"] else {
        "id": row["entry_id"], "type": row["kind"], "date": row["entry_date"].isoformat(),
        "title": row["title"], "content": row["content"], "mood": row["mood"],
        "place": row["place"], "weather": row["weather"],
        "revision": row["revision"], "createdAt": iso(row["created_at"]), "updatedAt": iso(row["updated_at"]),
    }
    return {"id": row["entry_id"], "revision": row["revision"], "sequence": row["change_seq"], "deleted": row["deleted"], "entry": entry}


class LoginLimiter:
    def __init__(self):
        self.clients = OrderedDict()
        self.lock = threading.Lock()

    def check(self, address):
        with self.lock:
            current = time.monotonic()
            history = self.clients.pop(address, deque())
            while history and history[0] < current - 60:
                history.popleft()
            if len(history) >= 30:
                self.clients[address] = history
                raise ApiError("RATE_LIMITED", "登录请求较多，请一分钟后重试。", 429)
            history.append(current)
            self.clients[address] = history
            if len(self.clients) > 10000:
                self.clients.popitem(last=False)


def create_app(settings, database=None, exchange_code=None, qrcode_provider=None, weather_provider=None):
    owns_database = database is None
    database = database or Database(settings.database_url)
    mcp_server, mcp_application = create_mcp_service(settings, database)

    @asynccontextmanager
    async def lifespan(application):
        if owns_database:
            database.open()
        with database.pool.connection() as connection:
            connection.execute("SELECT version FROM schema_migrations WHERE version=1").fetchone()
        try:
            if settings.mcp_url:
                async with mcp_server.session_manager.run():
                    yield
            else:
                yield
        finally:
            if owns_database:
                database.close()

    app = FastAPI(title="一万字日记同步服务", version="0.5.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, max_body_size=131072)
    limiter = LoginLimiter()
    bearer = HTTPBearer(auto_error=False)

    @app.middleware("http")
    async def protect_response(request, call_next):
        length = request.headers.get("content-length", "0")
        if not length.isdigit() or int(length) > 131072:
            return JSONResponse({"error": {"code": "BODY_TOO_LARGE", "message": "请求内容超过限制。"}}, status_code=413)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(ApiError)
    async def handle_api_error(request, error):
        return JSONResponse({"error": {"code": error.code, "message": error.message}, **error.details}, status_code=error.status)

    @app.exception_handler(RequestValidationError)
    async def handle_validation(request, error):
        return JSONResponse({"error": {"code": "INVALID_REQUEST", "message": "请求格式不正确，请检查日期、正文长度和记录标识。"}}, status_code=422)

    @app.exception_handler(psycopg.Error)
    @app.exception_handler(PoolTimeout)
    async def handle_database_error(request, error):
        return JSONResponse({"error": {"code": "DATABASE_UNAVAILABLE", "message": "同步服务暂时不可用，内容仍保存在本机，请稍后重试。"}}, status_code=503)

    def identity(request: Request, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
        if credentials is None:
            return web_identity(request, settings, database)
        if len(credentials.credentials) > 256:
            raise ApiError("UNAUTHORIZED", "请重新登录后同步。", 401)
        digest = hashlib.sha256(credentials.credentials.encode()).hexdigest()
        with database.pool.connection() as connection:
            session = connection.execute("SELECT user_id,token_hash FROM sessions WHERE token_hash=%s AND expires_at>now()", (digest,)).fetchone()
        if not session:
            raise ApiError("UNAUTHORIZED", "登录已过期，请重新同步。", 401)
        return session

    def wechat_open_id(code):
        if not settings.app_id or not settings.app_secret:
            raise ApiError("LOGIN_NOT_CONFIGURED", "服务器尚未配置微信登录，本机记录不受影响。", 503)
        if exchange_code:
            result = exchange_code(code)
        else:
            try:
                response = httpx.get("https://api.weixin.qq.com/sns/jscode2session", params={"appid": settings.app_id, "secret": settings.app_secret, "js_code": code, "grant_type": "authorization_code"}, timeout=8, follow_redirects=False)
                response.raise_for_status()
                payload = response.json()
                result = payload.get("openid") if not payload.get("errcode") else None
            except (httpx.HTTPError, ValueError):
                raise ApiError("WECHAT_UNAVAILABLE", "微信登录服务暂时不可用，请稍后重试。", 503) from None
        if not isinstance(result, str) or not result or len(result) > 128:
            raise ApiError("INVALID_LOGIN", "微信登录凭证无效，请重新打开小程序后同步。", 401)
        return result

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/v1/ready")
    def ready():
        with database.pool.connection() as connection:
            connection.execute("SELECT 1")
        return {"status": "ok", "loginConfigured": bool(settings.app_id and settings.app_secret)}

    @app.post("/v1/auth/wechat")
    def login(payload: LoginInput, request: Request):
        limiter.check(request.client.host if request.client else "unknown")
        open_id = wechat_open_id(payload.code)
        token = secrets.token_urlsafe(32)
        digest = hashlib.sha256(token.encode()).hexdigest()
        expires = datetime.now(timezone.utc) + timedelta(days=settings.session_days)
        with database.pool.connection() as connection:
            user = connection.execute("INSERT INTO users(id,app_id,open_id) VALUES (%s,%s,%s) ON CONFLICT (app_id,open_id) DO UPDATE SET app_id=excluded.app_id RETURNING id", (uuid.uuid4(), settings.app_id, open_id)).fetchone()
            connection.execute("DELETE FROM sessions WHERE user_id=%s AND expires_at<=now()", (user["id"],))
            connection.execute("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (%s,%s,%s)", (digest, user["id"], expires))
        return {"token": token, "userId": str(user["id"]), "expiresAt": iso(expires)}

    @app.delete("/v1/auth/session", status_code=204)
    def logout(session=Depends(identity)):
        with database.pool.connection() as connection:
            table = "web_sessions" if session.get("channel") == "web" else "sessions"
            connection.execute("DELETE FROM " + table + " WHERE token_hash=%s", (session["token_hash"],))
        response = Response(status_code=204)
        response.delete_cookie("wanzi_session", path="/", secure=settings.web_secure_cookies, httponly=True, samesite="strict")
        return response

    @app.get("/v1/sync/pull")
    def pull(after: Annotated[int, Query(ge=0, le=9007199254740000)] = 0, limit: Annotated[int, Query(ge=1, le=50)] = 50, session=Depends(identity)):
        with database.pool.connection() as connection:
            user = connection.execute("SELECT change_seq FROM users WHERE id=%s FOR SHARE", (session["user_id"],)).fetchone()
            if after > user["change_seq"]:
                raise ApiError("SERVER_ROLLBACK", "服务器同步版本发生回退，请联系维护者核对。", 409)
            records = connection.execute("SELECT * FROM entries WHERE owner_id=%s AND change_seq>%s AND change_seq<=%s ORDER BY change_seq LIMIT %s", (session["user_id"], after, user["change_seq"], limit + 1)).fetchall()
            has_more = len(records) > limit
            page = records[:limit]
            cursor = page[-1]["change_seq"] if has_more else user["change_seq"]
        return {"entries": [serialize_entry(record) for record in page], "cursor": cursor, "hasMore": has_more}

    @app.post("/v1/sync/push")
    def push(payload: MutationInput, session=Depends(identity)):
        owner = session["user_id"]
        digest = hashlib.sha256(json.dumps(payload.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        with database.pool.connection() as connection:
            user = connection.execute("SELECT change_seq FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()
            previous = connection.execute("SELECT * FROM mutations WHERE owner_id=%s AND mutation_id=%s", (owner, payload.mutationId)).fetchone()
            existing = connection.execute("SELECT * FROM entries WHERE owner_id=%s AND entry_id=%s", (owner, payload.entryId)).fetchone()
            if previous:
                if previous["request_digest"] != digest:
                    raise ApiError("MUTATION_REUSED", "操作编号重复且内容不同，请重新同步。", 409)
                if existing and previous["result_revision"] == existing["revision"]:
                    return {"current": serialize_entry(existing)}
                raise ApiError("CONFLICT", "记录已有新版本，请选择需要保留的内容。", 409, current=serialize_entry(existing))
            if (existing["revision"] if existing else 0) != payload.baseRevision:
                raise ApiError("CONFLICT", "记录已有新版本，请选择需要保留的内容。", 409, current=serialize_entry(existing))
            if not existing and payload.deleted:
                raise ApiError("NOT_FOUND", "这条云端记录不存在。", 404)
            entry = payload.entry
            if entry:
                if existing and (entry.type != existing["kind"] or entry.date != existing["entry_date"].isoformat()):
                    raise ApiError("INVALID_ENTRY", "编辑时不能更换类型或日期。")
                if not existing and date.fromisoformat(entry.date) > datetime.now(timezone.utc).date() + timedelta(days=1):
                    raise ApiError("FUTURE_DATE", "还不能记录未来的日期。")
            sequence = user["change_seq"] + 1
            revision = payload.baseRevision + 1
            created = existing["created_at"] if existing else datetime.fromisoformat(entry.createdAt.replace("Z", "+00:00"))
            place = "" if payload.deleted else (entry.place if entry.place is not None else (existing["place"] if existing else ""))
            weather = "" if payload.deleted else (entry.weather if entry.weather is not None else (existing["weather"] if existing else ""))
            values = (owner, payload.entryId, existing["kind"] if payload.deleted else entry.type, existing["entry_date"] if payload.deleted else date.fromisoformat(entry.date), "" if payload.deleted else entry.title, "" if payload.deleted else entry.content, "" if payload.deleted else entry.mood, "" if payload.deleted else place, "" if payload.deleted else weather, revision, sequence, payload.deleted, created)
            current = connection.execute("INSERT INTO entries(owner_id,entry_id,kind,entry_date,title,content,mood,place,weather,revision,change_seq,deleted,created_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (owner_id,entry_id) DO UPDATE SET title=excluded.title,content=excluded.content,mood=excluded.mood,place=excluded.place,weather=excluded.weather,revision=excluded.revision,change_seq=excluded.change_seq,deleted=excluded.deleted,updated_at=now() RETURNING *", values).fetchone()
            connection.execute("UPDATE users SET change_seq=%s WHERE id=%s", (sequence, owner))
            connection.execute("INSERT INTO mutations(owner_id,mutation_id,entry_id,request_digest,result_revision) VALUES (%s,%s,%s,%s,%s)", (owner, payload.mutationId, payload.entryId, digest, revision))
            return {"current": serialize_entry(current)}

    install_web_routes(app, settings, database, identity, limiter, qrcode_provider)
    install_weather_routes(app, identity, LoginLimiter(), weather_provider)
    install_mcp_routes(app, settings, database, identity)
    app.mount("/mcp", mcp_application)
    return app
