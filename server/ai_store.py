import hashlib
import json
import uuid
from datetime import datetime, timedelta, timezone

from psycopg.types.json import Jsonb

from server.errors import ApiError


BEIJING = timezone(timedelta(hours=8))
MONTHLY_LIMIT = 1_000_000
ACTIVE = ("queued", "running")


def month_window(now=None):
    local = (now or datetime.now(timezone.utc)).astimezone(BEIJING)
    following = local.replace(year=local.year + (local.month == 12), month=local.month % 12 + 1, day=1, hour=0, minute=0, second=0, microsecond=0)
    return local.strftime("%Y-%m"), following.isoformat()


def public_turn(row):
    return {key: str(row[key]) for key in ("id", "conversation_id")} | {
        "question": row["question"], "answer": row["answer"], "state": row["state"], "stage": row["stage"],
        "sources": row["sources"], "filters": row["filters"], "used": row["used"], "version": row["version"],
        "errorCode": row["error_code"], "coverage": row["coverage"], "createdAt": row["created_at"].isoformat(),
    }


class AIStore:
    def __init__(self, database):
        self.database = database

    def lock(self, connection, owner):
        connection.execute("SELECT id FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()

    def access(self, owner):
        with self.database.pool.connection() as connection:
            return connection.execute("SELECT blocked FROM ai_consents WHERE owner_id=%s", (owner,)).fetchone()

    def quota(self, owner, now=None):
        month, resets = month_window(now)
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT used,reserved FROM ai_months WHERE owner_id=%s AND month=%s", (owner, month)).fetchone() or {"used": 0, "reserved": 0}
            pending = connection.execute("SELECT coalesce(sum(c.reserved),0) AS total FROM ai_calls c JOIN ai_turns t ON t.owner_id=c.owner_id AND t.id=c.turn_id WHERE c.owner_id=%s AND t.month=%s AND c.state='pending'", (owner, month)).fetchone()["total"]
            active = connection.execute("SELECT id,conversation_id FROM ai_turns WHERE owner_id=%s AND state IN ('queued','running')", (owner,)).fetchone()
        return {"month": month, "limit": MONTHLY_LIMIT, **row, "pending": int(pending), "available": max(0, MONTHLY_LIMIT - row["used"] - row["reserved"]), "resetsAt": resets, "activeTurn": {"id": str(active["id"]), "conversationId": str(active["conversation_id"])} if active else None}

    def conversation(self, owner, identifier, connection):
        row = connection.execute("SELECT * FROM ai_conversations WHERE owner_id=%s AND id=%s AND deleted_at IS NULL", (owner, identifier)).fetchone()
        if not row:
            raise ApiError("NOT_FOUND", "没有找到这个对话。", 404)
        return row

    def conversations(self, owner, offset=0):
        with self.database.pool.connection() as connection:
            rows = connection.execute("SELECT id,title,updated_at FROM ai_conversations WHERE owner_id=%s AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 51 OFFSET %s", (owner, offset)).fetchall()
        return {"conversations": [{"id": str(row["id"]), "title": row["title"], "updatedAt": row["updated_at"].isoformat()} for row in rows[:50]], "hasMore": len(rows) > 50}

    def create_conversation(self, owner):
        identifier = uuid.uuid4()
        with self.database.pool.connection() as connection:
            connection.execute("INSERT INTO ai_conversations(owner_id,id) VALUES (%s,%s)", (owner, identifier))
        return {"id": str(identifier), "title": "新对话"}

    def delete_conversation(self, owner, identifier=None):
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            if identifier:
                self.conversation(owner, identifier, connection)
            clause = "owner_id=%s" + (" AND id=%s" if identifier else "")
            values = (owner, identifier) if identifier else (owner,)
            connection.execute("UPDATE ai_conversations SET deleted_at=now(),title='' WHERE " + clause, values)
            connection.execute("UPDATE ai_turns SET question='',answer='',sources='[]',cancel_requested=true,state=CASE WHEN state='queued' THEN 'stopped' ELSE state END,version=version+1 WHERE owner_id=%s AND conversation_id IN (SELECT id FROM ai_conversations WHERE " + clause + ")", (owner, *values))

    def sources(self, owner, sources):
        if not sources:
            return []
        entry_sources = [source for source in sources if source.get("kind", "entry") == "entry"]
        goal_sources = [source for source in sources if source.get("kind") == "goal"]
        with self.database.pool.connection() as connection:
            entries = connection.execute("SELECT entry_id,revision,deleted FROM entries WHERE owner_id=%s AND entry_id=ANY(%s)", (owner, [source["id"] for source in entry_sources])).fetchall() if entry_sources else []
            goals = connection.execute("SELECT g.goal_id,g.revision,g.deleted,(SELECT coalesce(sum(revision),0) FROM goal_reviews r WHERE r.owner_id=g.owner_id AND r.goal_id=g.goal_id AND NOT r.deleted) AS checksum FROM goals g WHERE g.owner_id=%s AND g.goal_id=ANY(%s)", (owner, [source["id"] for source in goal_sources])).fetchall() if goal_sources else []
        current = {row["entry_id"]: row for row in entries}
        goal_rows = {row["goal_id"]: row for row in goals}
        result = []
        for source in sources:
            if source.get("kind") == "goal":
                row = goal_rows.get(source["id"])
                if not row or row["deleted"]:
                    status = "deleted"
                else:
                    signature = "goal:" + str(row["revision"]) + ":" + str(int(row["checksum"]))
                    status = "current" if signature == source.get("checksum") else "updated"
            else:
                row = current.get(source["id"])
                status = "deleted" if not row or row["deleted"] else "current" if row["revision"] == source["revision"] else "updated"
            result.append({**source, "status": status})
        return result

    def history(self, owner, conversation, offset=0):
        with self.database.pool.connection() as connection:
            self.conversation(owner, conversation, connection)
            rows = connection.execute("SELECT * FROM ai_turns WHERE owner_id=%s AND conversation_id=%s ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET %s", (owner, conversation, offset)).fetchall()
        turns = []
        for row in reversed(rows[:50]):
            item = public_turn(row)
            item["sources"] = self.sources(owner, row["sources"])
            turns.append(item)
        return {"turns": turns, "hasMore": len(rows) > 50}

    def turn(self, owner, identifier):
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT t.* FROM ai_turns t JOIN ai_conversations c ON c.owner_id=t.owner_id AND c.id=t.conversation_id WHERE t.owner_id=%s AND t.id=%s AND c.deleted_at IS NULL", (owner, identifier)).fetchone()
        if not row:
            raise ApiError("NOT_FOUND", "没有找到这个请求。", 404)
        return row

    def submit(self, owner, conversation, request_id, question, filters, session_hash):
        digest = hashlib.sha256(json.dumps([str(conversation), question, filters], sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        month, unused_reset = month_window()
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            self.conversation(owner, conversation, connection)
            existing = connection.execute("SELECT * FROM ai_turns WHERE owner_id=%s AND request_id=%s", (owner, request_id)).fetchone()
            if existing:
                if existing["request_hash"] != digest:
                    raise ApiError("REQUEST_CONFLICT", "相同请求标识不能用于不同的问题。", 409)
                return public_turn(existing)
            connection.execute("INSERT INTO ai_consents(owner_id,version) VALUES (%s,'default-enabled') ON CONFLICT DO NOTHING", (owner,))
            access = connection.execute("SELECT blocked FROM ai_consents WHERE owner_id=%s", (owner,)).fetchone()
            if access["blocked"]:
                raise ApiError("AI_ACCOUNT_BLOCKED", "用量计量需要维护者核对，暂时不能生成。", 503)
            active = connection.execute("SELECT id FROM ai_turns WHERE owner_id=%s AND state IN ('queued','running')", (owner,)).fetchone()
            if active:
                raise ApiError("AI_BUSY", "当前账号已有回答正在生成，请先查看或停止它。", 409)
            connection.execute("INSERT INTO ai_months(owner_id,month) VALUES (%s,%s) ON CONFLICT DO NOTHING", (owner, month))
            quota = connection.execute("SELECT * FROM ai_months WHERE owner_id=%s AND month=%s FOR UPDATE", (owner, month)).fetchone()
            if quota["used"] + quota["reserved"] >= MONTHLY_LIMIT:
                raise ApiError("AI_QUOTA_EXHAUSTED", "本月 AI 额度已用尽或正在占用，请等待结算或下月重置。", 429)
            row = connection.execute("INSERT INTO ai_turns(owner_id,id,conversation_id,request_id,request_hash,web_session_hash,month,question,filters) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *", (owner, uuid.uuid4(), conversation, request_id, digest, session_hash, month, question, Jsonb(filters))).fetchone()
            connection.execute("UPDATE ai_conversations SET title=CASE WHEN title='新对话' THEN %s ELSE title END,updated_at=now() WHERE owner_id=%s AND id=%s", (question[:40], owner, conversation))
        return public_turn(row)

    def claim(self):
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT * FROM ai_turns WHERE state='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1").fetchone()
            if row:
                connection.execute("UPDATE ai_turns SET state='running',stage='查找相关记录',lease_until=now()+interval '180 seconds',version=version+1 WHERE owner_id=%s AND id=%s", (row["owner_id"], row["id"]))
        return row

    def cancelled(self, turn):
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT t.cancel_requested,c.deleted_at,a.blocked,EXISTS (SELECT 1 FROM web_sessions s WHERE s.token_hash=t.web_session_hash AND s.user_id=t.owner_id AND s.expires_at>now()) AS session_valid FROM ai_turns t JOIN ai_conversations c ON c.owner_id=t.owner_id AND c.id=t.conversation_id LEFT JOIN ai_consents a ON a.owner_id=t.owner_id WHERE t.owner_id=%s AND t.id=%s", (turn["owner_id"], turn["id"])).fetchone()
        return not row or row["cancel_requested"] or row["deleted_at"] or row["blocked"] or not row["session_valid"]

    def cancel(self, owner, identifier):
        self.turn(owner, identifier)
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            connection.execute("UPDATE ai_turns SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'stopped' ELSE state END,stage=CASE WHEN state='queued' THEN '已停止' ELSE stage END,version=version+1 WHERE owner_id=%s AND id=%s", (owner, identifier))

    def progress(self, turn, answer, sources, stage, coverage=None):
        with self.database.pool.connection() as connection:
            connection.execute("UPDATE ai_turns t SET answer=%s,sources=%s,coverage=%s,stage=%s,updated_at=now(),version=version+1 WHERE owner_id=%s AND id=%s AND state='running' AND NOT cancel_requested AND EXISTS (SELECT 1 FROM ai_conversations c WHERE c.owner_id=t.owner_id AND c.id=t.conversation_id AND c.deleted_at IS NULL)", (answer, Jsonb(sources), Jsonb(coverage or {}), stage, turn["owner_id"], turn["id"]))

    def capacity(self, turn, limit):
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT t.used,m.used AS monthly_used,m.reserved FROM ai_turns t JOIN ai_months m ON m.owner_id=t.owner_id AND m.month=t.month WHERE t.owner_id=%s AND t.id=%s", (turn["owner_id"], turn["id"])).fetchone()
        return min(limit - row["used"], MONTHLY_LIMIT - row["monthly_used"] - row["reserved"])

    def finish(self, turn, state, stage, code=""):
        with self.database.pool.connection() as connection:
            connection.execute("UPDATE ai_turns SET state=%s,stage=%s,error_code=%s,updated_at=now(),version=version+1 WHERE owner_id=%s AND id=%s AND state IN ('running','queued')", (state, stage, code, turn["owner_id"], turn["id"]))

    def reserve(self, turn, amount, turn_limit):
        owner = turn["owner_id"]
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            current = connection.execute("SELECT * FROM ai_turns WHERE owner_id=%s AND id=%s", (owner, turn["id"])).fetchone()
            access = connection.execute("SELECT blocked FROM ai_consents WHERE owner_id=%s", (owner,)).fetchone()
            session = connection.execute("SELECT 1 FROM web_sessions WHERE token_hash=%s AND user_id=%s AND expires_at>now()", (current["web_session_hash"], owner)).fetchone()
            if not session or current["state"] != "running" or current["cancel_requested"] or not access or access["blocked"]:
                raise ApiError("AI_STOPPED", "请求已停止或当前账号暂不可用。")
            quota = connection.execute("SELECT * FROM ai_months WHERE owner_id=%s AND month=%s FOR UPDATE", (owner, turn["month"])).fetchone()
            if current["used"] + amount > turn_limit:
                raise ApiError("AI_TURN_LIMIT", "本轮资料量达到安全预算，请缩小日期范围后继续。", 429)
            if quota["used"] + quota["reserved"] + amount > MONTHLY_LIMIT:
                raise ApiError("AI_QUOTA_INSUFFICIENT", "剩余额度不足以安全完成本次调用，请缩小范围或等待下月。", 429)
            identifier = uuid.uuid4()
            connection.execute("UPDATE ai_months SET reserved=reserved+%s WHERE owner_id=%s AND month=%s", (amount, owner, turn["month"]))
            connection.execute("INSERT INTO ai_calls(owner_id,id,turn_id,reserved) VALUES (%s,%s,%s,%s)", (owner, identifier, turn["id"], amount))
        return identifier

    def sending(self, owner, identifier):
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            call = connection.execute("SELECT c.*,t.month,t.cancel_requested,t.state AS turn_state,a.blocked,EXISTS (SELECT 1 FROM web_sessions s WHERE s.token_hash=t.web_session_hash AND s.user_id=t.owner_id AND s.expires_at>now()) AS session_valid FROM ai_calls c JOIN ai_turns t ON t.owner_id=c.owner_id AND t.id=c.turn_id JOIN ai_consents a ON a.owner_id=c.owner_id WHERE c.owner_id=%s AND c.id=%s", (owner, identifier)).fetchone()
            allowed = call and call["session_valid"] and call["state"] == "reserved" and call["turn_state"] == "running" and not call["cancel_requested"] and not call["blocked"]
            if allowed:
                connection.execute("UPDATE ai_calls SET state='sending' WHERE owner_id=%s AND id=%s", (owner, identifier))
            elif call and call["state"] == "reserved":
                connection.execute("UPDATE ai_months SET reserved=reserved-%s WHERE owner_id=%s AND month=%s", (call["reserved"], owner, call["month"]))
                connection.execute("UPDATE ai_calls SET state='settled',usage=%s WHERE owner_id=%s AND id=%s", (Jsonb({"total": 0}), owner, identifier))
        return bool(allowed)

    def settle(self, owner, identifier, usage, response_id=""):
        total = usage["total"]
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            call = connection.execute("SELECT c.*,t.month FROM ai_calls c JOIN ai_turns t ON t.owner_id=c.owner_id AND t.id=c.turn_id WHERE c.owner_id=%s AND c.id=%s FOR UPDATE OF c", (owner, identifier)).fetchone()
            if not call or call["state"] == "settled":
                return
            connection.execute("UPDATE ai_calls SET state='settled',usage=%s,response_id=%s WHERE owner_id=%s AND id=%s", (Jsonb(usage), response_id, owner, identifier))
            connection.execute("UPDATE ai_months SET used=used+%s,reserved=reserved-%s WHERE owner_id=%s AND month=%s", (total, call["reserved"], owner, call["month"]))
            connection.execute("UPDATE ai_turns SET used=used+%s,version=version+1 WHERE owner_id=%s AND id=%s", (total, owner, call["turn_id"]))
            if total > call["reserved"]:
                connection.execute("UPDATE ai_consents SET blocked=true WHERE owner_id=%s", (owner,))
            remaining = connection.execute("SELECT 1 FROM ai_calls WHERE owner_id=%s AND turn_id=%s AND state<>'settled' LIMIT 1", (owner, call["turn_id"])).fetchone()
            if not remaining:
                connection.execute("UPDATE ai_turns SET state='error',stage='用量核对完成，回答可能不完整；请重新提问。',version=version+1 WHERE owner_id=%s AND id=%s AND state='pending'", (owner, call["turn_id"]))

    def identify(self, owner, identifier, response_id):
        with self.database.pool.connection() as connection:
            connection.execute("UPDATE ai_calls SET response_id=%s WHERE owner_id=%s AND id=%s", (response_id[:200], owner, identifier))

    def uncertain(self, owner, identifier, response_id=""):
        with self.database.pool.connection() as connection:
            connection.execute("UPDATE ai_calls SET state='pending',response_id=%s WHERE owner_id=%s AND id=%s AND state<>'settled'", (response_id, owner, identifier))

    def interrupt(self, turn):
        owner = turn["owner_id"]
        pending = False
        with self.database.pool.connection() as connection:
            self.lock(connection, owner)
            calls = connection.execute("SELECT * FROM ai_calls WHERE owner_id=%s AND turn_id=%s AND state<>'settled' FOR UPDATE", (owner, turn["id"])).fetchall()
            for call in calls:
                if call["state"] == "reserved":
                    connection.execute("UPDATE ai_months SET reserved=reserved-%s WHERE owner_id=%s AND month=%s", (call["reserved"], owner, turn["month"]))
                    connection.execute("UPDATE ai_calls SET state='settled',usage=%s WHERE owner_id=%s AND id=%s", (Jsonb({"total": 0}), owner, call["id"]))
                else:
                    connection.execute("UPDATE ai_calls SET state='pending' WHERE owner_id=%s AND id=%s", (owner, call["id"]))
                    pending = True
        return pending

    def recover(self):
        with self.database.pool.connection() as connection:
            owners = connection.execute("SELECT DISTINCT owner_id FROM ai_turns WHERE state='running' AND lease_until<now()").fetchall()
        for row in owners:
            owner = row["owner_id"]
            with self.database.pool.connection() as connection:
                self.lock(connection, owner)
                turns = connection.execute("SELECT * FROM ai_turns WHERE owner_id=%s AND state='running' AND lease_until<now() FOR UPDATE", (owner,)).fetchall()
                for turn in turns:
                    calls = connection.execute("SELECT * FROM ai_calls WHERE owner_id=%s AND turn_id=%s AND state<>'settled' FOR UPDATE", (owner, turn["id"])).fetchall()
                    for call in calls:
                        if call["state"] == "reserved":
                            connection.execute("UPDATE ai_months SET reserved=reserved-%s WHERE owner_id=%s AND month=%s", (call["reserved"], owner, turn["month"]))
                            connection.execute("UPDATE ai_calls SET state='settled',usage=%s WHERE owner_id=%s AND id=%s", (Jsonb({"total": 0}), owner, call["id"]))
                        else:
                            connection.execute("UPDATE ai_calls SET state='pending' WHERE owner_id=%s AND id=%s", (owner, call["id"]))
                    pending = any(call["state"] != "reserved" for call in calls)
                    connection.execute("UPDATE ai_turns SET state=%s,stage=%s,version=version+1 WHERE owner_id=%s AND id=%s", ("pending" if pending else "error", "服务重启，待核对用量" if pending else "服务重启，请重新发送", owner, turn["id"]))
