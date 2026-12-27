import hashlib
import json
import os
import secrets
import time
import uuid
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from server.ai_store import BEIJING
from server.api import Settings
from server.database import Database


def main():
    environment = Path(os.environ.get("WANZI_ENVIRONMENT_FILE", "/etc/wanzi-diary/server.env"))
    for line in environment.read_text().splitlines():
        if line and not line.startswith("#") and "=" in line:
            name, value = line.split("=", 1)
            os.environ[name] = value
    settings = Settings.from_environment()
    origin = settings.web_origin
    if urlsplit(origin).scheme != "https" or not settings.ai.available:
        raise RuntimeError("部署后的 HTTPS 站点或 AI 配置未就绪。")
    owner = uuid.uuid4()
    marker = "deployment-ai-check-" + uuid.uuid4().hex
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    date = datetime.now(BEIJING).date().isoformat()
    moment = "moment-" + marker
    database = Database(settings.database_url)
    database.open()
    report = {"version": "0.8.1", "model": settings.ai.model, "data": "synthetic diary and Moment in an isolated temporary user", "checks": [], "cleaned": False}
    turn_id = None
    try:
        with database.pool.connection() as connection:
            connection.execute("INSERT INTO users(id,app_id,open_id,change_seq) VALUES (%s,%s,%s,2)", (owner, settings.app_id, marker))
            connection.execute("INSERT INTO web_sessions(token_hash,user_id,csrf_token,expires_at) VALUES (%s,%s,%s,now()+interval '15 minutes')", (hashlib.sha256(token.encode()).hexdigest(), owner, csrf))
            for identifier, kind, content, sequence in [
                ("diary:" + date, "diary", "上线验收虚构资料：今天在杭州出差，住在云栖酒店。", 1),
                (moment, "moment", "上线验收虚构资料：下午在湖边喝了一杯桂花拿铁。", 2),
            ]:
                connection.execute("INSERT INTO entries(owner_id,entry_id,kind,entry_date,title,content,mood,revision,change_seq,created_at,updated_by) VALUES (%s,%s,%s,%s,'',%s,'',1,%s,now(),'web')", (owner, identifier, kind, date, content, sequence))
        with httpx.Client(base_url=origin, timeout=15, follow_redirects=False, cookies={"wanzi_session": token}, headers={"Origin": origin, "X-Wanzi-User": str(owner), "X-Wanzi-CSRF": csrf}) as client:
            def request(method, path, **options):
                response = client.request(method, "/wanzi-api/v1/web/ai" + path, **options)
                if response.status_code >= 400:
                    raise RuntimeError("AI public endpoint returned HTTP " + str(response.status_code))
                return response.json() if response.status_code != 204 else None

            with httpx.Client(base_url=origin, timeout=10) as anonymous:
                assert anonymous.get("/wanzi-api/v1/web/ai/config").status_code == 401
            report["checks"].append("unauthenticated AI request rejected")
            config = request("GET", "/config")
            assert config["available"] and not config["blocked"]
            assert "consented" not in config and "consentVersion" not in config
            quota = request("GET", "/quota")
            assert quota["limit"] == quota["available"] == 1_000_000 and quota["used"] == 0
            report["checks"].append("AI available by default with independent monthly quota; no consent request")
            conversation = request("POST", "/conversations", json={})["id"]
            payload = {"requestId": str(uuid.uuid4()), "question": "我今天住在哪家酒店，喝了什么饮品？请查询今天的日记和 Moments，读取原文后给出各自来源。"}
            turn_id = request("POST", "/conversations/" + conversation + "/turns", json=payload)["id"]
            for attempt in range(150):
                result = request("GET", "/turns/" + turn_id)
                if result["state"] not in ("queued", "running"):
                    break
                time.sleep(1)
            else:
                request("POST", "/turns/" + turn_id + "/cancel", json={})
                raise RuntimeError("AI deployment check timed out; task cancellation requested")
            report.update({"state": result["state"], "errorCode": result["errorCode"], "usedTokens": result["used"], "coverage": result["coverage"]})
            if result["state"] != "completed":
                raise RuntimeError("AI task did not complete: " + result["errorCode"])
            assert "云栖酒店" in result["answer"] and "桂花拿铁" in result["answer"]
            assert {"diary", "moment"}.issubset({source["type"] for source in result["sources"]})
            assert all(source["status"] == "current" for source in result["sources"])
            report["checks"].append("real model reads diary and Moment and returns accurate cited answer")
            with client.stream("GET", "/wanzi-api/v1/web/ai/turns/" + turn_id + "/events") as stream:
                assert stream.status_code == 200
                assert stream.headers["content-type"].startswith("text/event-stream")
                assert any("event: snapshot" in line for line in stream.iter_lines())
            report["checks"].append("authenticated public event stream available through Nginx")
            quota = request("GET", "/quota")
            assert quota["used"] == result["used"] > 0
            assert quota["reserved"] == quota["pending"] == 0
            with database.pool.connection() as connection:
                ledger = connection.execute("SELECT count(*) AS calls,sum((usage->>'total')::bigint) AS total FROM ai_calls WHERE owner_id=%s AND state='settled'", (owner,)).fetchone()
            assert ledger["total"] == result["used"]
            report["modelCalls"] = ledger["calls"]
            report["checks"].append("provider token usage equals user quota and per-call ledger; no remaining reservations")
            request("DELETE", "/conversations/" + conversation)
            assert request("GET", "/quota")["used"] == result["used"]
            report["checks"].append("chat deletion preserves usage")
    finally:
        with database.pool.connection() as connection:
            for table in ("ai_calls", "ai_turns", "ai_conversations", "ai_months", "ai_consents"):
                connection.execute("DELETE FROM " + table + " WHERE owner_id=%s", (owner,))
            connection.execute("DELETE FROM users WHERE id=%s AND open_id=%s", (owner, marker))
            remaining = connection.execute("SELECT count(*) AS total FROM users WHERE id=%s", (owner,)).fetchone()["total"]
            report["cleaned"] = remaining == 0
        database.close()
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
