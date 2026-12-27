import hashlib
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

from server.errors import ApiError


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def timestamp(value):
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def require_origin(request, settings):
    if not settings.web_origin or request.headers.get("origin") != settings.web_origin:
        raise ApiError("ORIGIN_REJECTED", "请从日记网站重新发起操作。", 403)


def web_identity(request, settings, database):
    token = request.cookies.get("wanzi_session", "")
    if not settings.web_origin or not token or len(token) > 128:
        raise ApiError("UNAUTHORIZED", "请用微信扫码登录。", 401)
    with database.pool.connection() as connection:
        session = connection.execute("SELECT user_id,token_hash,csrf_token,expires_at FROM web_sessions WHERE token_hash=%s AND expires_at>now()", (digest(token),)).fetchone()
    if not session:
        raise ApiError("UNAUTHORIZED", "登录已到期，请重新扫码。未同步的文字仍在此浏览器。", 401)
    if not request.url.path.endswith("/web/session") and request.headers.get("x-wanzi-user") != str(session["user_id"]):
        raise ApiError("ACCOUNT_CHANGED", "此浏览器的登录账号已变化，请重新打开日记页面。", 409)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        require_origin(request, settings)
        if not secrets.compare_digest(request.headers.get("x-wanzi-csrf", ""), session["csrf_token"]):
            raise ApiError("CSRF_REJECTED", "页面验证已过期，请刷新后重试。", 403)
    return {**session, "channel": "web"}


class StartLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    remember: StrictBool = False


class LoginDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: StrictBool


class SearchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: StrictStr = Field(min_length=1, max_length=100)
    type: str = Field(default="all", pattern=r"^(all|diary|moment)$")


class WechatQrcode:
    def __init__(self, settings):
        self.settings = settings
        self.access_token = ""
        self.expires = 0
        self.lock = threading.Lock()

    def __call__(self, scene):
        if not self.settings.app_id or not self.settings.app_secret:
            raise ApiError("LOGIN_NOT_CONFIGURED", "微信登录尚未配置，请联系维护者。", 503)
        try:
            with self.lock:
                if time.monotonic() >= self.expires:
                    response = httpx.post("https://api.weixin.qq.com/cgi-bin/stable_token", json={"grant_type": "client_credential", "appid": self.settings.app_id, "secret": self.settings.app_secret, "force_refresh": False}, timeout=8)
                    response.raise_for_status()
                    payload = response.json()
                    if not payload.get("access_token"):
                        raise ValueError("token unavailable")
                    self.access_token = payload["access_token"]
                    self.expires = time.monotonic() + max(0, int(payload.get("expires_in", 7200)) - 120)
                token = self.access_token
            response = httpx.post("https://api.weixin.qq.com/wxa/getwxacodeunlimit", params={"access_token": token}, json={"scene": scene, "page": "pages/web-login/web-login", "check_path": self.settings.qr_environment == "release", "env_version": self.settings.qr_environment, "width": 430, "line_color": {"r": 33, "g": 79, "b": 67}}, timeout=10)
            response.raise_for_status()
            if not response.headers.get("content-type", "").startswith("image/") or len(response.content) > 512000:
                self.expires = 0
                raise ValueError("image unavailable")
            return response.content
        except (httpx.HTTPError, ValueError, TypeError):
            raise ApiError("QR_UNAVAILABLE", "暂时无法生成微信小程序码，请稍后刷新。", 503) from None


def install_web_routes(app, settings, database, identity, limiter, qrcode_provider):
    if settings.web_origin:
        address = urlsplit(settings.web_origin)
        if address.path or address.query or address.fragment or not address.netloc or address.scheme not in ("https", "http"):
            raise RuntimeError("WANZI_WEB_ORIGIN 必须是完整网站来源，不含路径")
        if not settings.web_secure_cookies and not (address.scheme == "http" and address.hostname in ("127.0.0.1", "localhost", "::1")):
            raise RuntimeError("非 HTTPS Cookie 仅允许本机开发")
        if settings.web_secure_cookies and address.scheme != "https":
            raise RuntimeError("正式 Web 登录必须使用 HTTPS")
    if settings.qr_environment not in ("release", "trial", "develop"):
        raise RuntimeError("WANZI_WECHAT_QR_ENV 配置不正确")
    qrcode = qrcode_provider or WechatQrcode(settings)

    def browser_request(request, request_id, connection, lock=False):
        secret = request.cookies.get("wanzi_login", "")
        record = connection.execute("SELECT * FROM web_login_requests WHERE id=%s" + (" FOR UPDATE" if lock else ""), (request_id,)).fetchone()
        if not record or not secret or len(secret) > 128 or not secrets.compare_digest(record["browser_hash"], digest(secret)):
            raise ApiError("LOGIN_REQUEST_INVALID", "登录请求无效，请刷新小程序码。", 404)
        return record

    def phone_request(request_id, session, connection):
        if session.get("channel") == "web":
            raise ApiError("PHONE_REQUIRED", "请在微信小程序中确认登录。", 403)
        record = connection.execute("SELECT * FROM web_login_requests WHERE id=%s FOR UPDATE", (request_id,)).fetchone()
        if not record or record["expires_at"] <= datetime.now(timezone.utc) or record["state"] not in ("waiting", "scanned"):
            raise ApiError("LOGIN_EXPIRED", "电脑登录请求已过期或已处理，请在电脑刷新后再试。", 410)
        if record["user_id"] and record["user_id"] != session["user_id"]:
            raise ApiError("LOGIN_IN_USE", "此登录请求已由另一微信账号扫码，请在电脑刷新。", 409)
        return record

    @app.post("/v1/web/login")
    def start_login(payload: StartLogin, request: Request, response: Response):
        require_origin(request, settings)
        limiter.check(request.client.host if request.client else "unknown")
        request_id = uuid.uuid4().hex
        secret = secrets.token_urlsafe(32)
        expires = datetime.now(timezone.utc) + timedelta(seconds=120)
        with database.pool.connection() as connection:
            connection.execute("DELETE FROM web_login_requests WHERE expires_at<now()")
            connection.execute("DELETE FROM web_sessions WHERE expires_at<now()")
            previous = request.cookies.get("wanzi_login", "")
            if previous and len(previous) <= 128:
                connection.execute("UPDATE web_login_requests SET state='cancelled',qr_image=NULL WHERE browser_hash=%s AND state IN ('waiting','scanned','confirmed')", (digest(previous),))
            connection.execute("INSERT INTO web_login_requests(id,browser_hash,expires_at,remember) VALUES (%s,%s,%s,%s)", (request_id, digest(secret), expires, payload.remember))
        response.set_cookie("wanzi_login", secret, max_age=120, secure=settings.web_secure_cookies, httponly=True, samesite="strict", path="/")
        return {"id": request_id, "state": "waiting", "expiresAt": timestamp(expires), "scanUrl": f"{settings.web_origin}/wanzi-login/{request_id}"}

    @app.get("/v1/web/login/{request_id}/qr")
    def login_qr(request_id: str, request: Request):
        with database.pool.connection() as connection:
            record = browser_request(request, request_id, connection)
            if record["expires_at"] <= datetime.now(timezone.utc) or record["state"] not in ("waiting", "scanned"):
                raise ApiError("LOGIN_EXPIRED", "小程序码已过期，请刷新。", 410)
        image = bytes(record["qr_image"]) if record["qr_image"] else qrcode(request_id)
        if not record["qr_image"]:
            with database.pool.connection() as connection:
                connection.execute("UPDATE web_login_requests SET qr_image=%s WHERE id=%s", (image, request_id))
        return Response(image, media_type="image/png")

    @app.get("/v1/web/login/{request_id}")
    def login_state(request_id: str, request: Request):
        with database.pool.connection() as connection:
            record = browser_request(request, request_id, connection)
        return {"state": "expired" if record["expires_at"] <= datetime.now(timezone.utc) else record["state"], "expiresAt": timestamp(record["expires_at"])}

    @app.get("/v1/web/login/{request_id}/scan")
    def scan_login(request_id: str, session=Depends(identity)):
        with database.pool.connection() as connection:
            record = phone_request(request_id, session, connection)
            connection.execute("UPDATE web_login_requests SET state='scanned',user_id=%s WHERE id=%s", (session["user_id"], request_id))
        return {"origin": settings.web_origin, "expiresAt": timestamp(record["expires_at"])}

    @app.post("/v1/web/login/{request_id}/decision")
    def decide_login(request_id: str, payload: LoginDecision, session=Depends(identity)):
        with database.pool.connection() as connection:
            record = phone_request(request_id, session, connection)
            if record["state"] != "scanned":
                raise ApiError("SCAN_REQUIRED", "请重新打开扫码确认页面。", 409)
            connection.execute("UPDATE web_login_requests SET state=%s,user_id=%s,qr_image=NULL WHERE id=%s", ("confirmed" if payload.confirm else "cancelled", session["user_id"], request_id))
        return {"state": "confirmed" if payload.confirm else "cancelled"}

    @app.post("/v1/web/login/{request_id}/claim")
    def claim_login(request_id: str, request: Request, response: Response):
        require_origin(request, settings)
        token = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(24)
        with database.pool.connection() as connection:
            record = browser_request(request, request_id, connection, lock=True)
            if record["expires_at"] <= datetime.now(timezone.utc) or record["state"] != "confirmed" or not record["user_id"]:
                raise ApiError("LOGIN_NOT_CONFIRMED", "请先在手机确认登录，过期后需要重新扫码。", 409)
            expires = datetime.now(timezone.utc) + timedelta(days=7 if record["remember"] else 1)
            previous = request.cookies.get("wanzi_session", "")
            if previous and len(previous) <= 128:
                previous_hash = digest(previous)
                connection.execute("UPDATE ai_turns SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'stopped' ELSE state END,version=version+1 WHERE web_session_hash=%s AND state IN ('queued','running')", (previous_hash,))
                connection.execute("DELETE FROM web_sessions WHERE token_hash=%s", (previous_hash,))
            connection.execute("INSERT INTO web_sessions(token_hash,user_id,csrf_token,expires_at) VALUES (%s,%s,%s,%s)", (digest(token), record["user_id"], csrf, expires))
            connection.execute("UPDATE web_login_requests SET state='consumed',qr_image=NULL WHERE id=%s", (request_id,))
        response.set_cookie("wanzi_session", token, max_age=604800 if record["remember"] else None, secure=settings.web_secure_cookies, httponly=True, samesite="strict", path="/")
        response.delete_cookie("wanzi_login", path="/", secure=settings.web_secure_cookies, httponly=True, samesite="strict")
        return {"userId": str(record["user_id"]), "csrfToken": csrf, "expiresAt": timestamp(expires)}

    @app.get("/v1/web/session")
    def current_session(session=Depends(identity)):
        if session.get("channel") != "web":
            raise ApiError("BROWSER_REQUIRED", "请从网页扫码登录。", 403)
        return {"userId": str(session["user_id"]), "csrfToken": session["csrf_token"], "expiresAt": timestamp(session["expires_at"])}

    @app.post("/v1/search")
    def search(payload: SearchInput, session=Depends(identity)):
        query = payload.query.strip()
        if not query:
            raise ApiError("EMPTY_QUERY", "请输入要查找的文字。")
        with database.pool.connection() as connection:
            records = connection.execute("SELECT entry_id,kind,entry_date,title,content,mood,place,weather,attachments,revision,created_at,updated_at FROM entries WHERE owner_id=%s AND NOT deleted AND (%s='all' OR kind=%s) AND position(lower(%s) in lower(title || E'\n' || content))>0 ORDER BY entry_date DESC,created_at DESC LIMIT 101", (session["user_id"], payload.type, payload.type, query)).fetchall()
        return {"entries": [{"id": record["entry_id"], "type": record["kind"], "date": record["entry_date"].isoformat(), "title": record["title"], "content": record["content"], "mood": record["mood"], "place": record["place"], "weather": record["weather"], "attachments": record["attachments"], "revision": record["revision"], "createdAt": timestamp(record["created_at"]), "updatedAt": timestamp(record["updated_at"])} for record in records[:100]], "hasMore": len(records) > 100}
