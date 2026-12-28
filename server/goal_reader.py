import base64
import binascii
import json
import re
from datetime import date, timezone


GOAL_ID = re.compile(r"^goal-[a-zA-Z0-9_-]{1,90}$")
REVIEW_ID = re.compile(r"^review-[a-zA-Z0-9_-]{1,90}$")


class GoalReadError(ValueError):
    pass


def parse_date(value):
    if value is None:
        return None
    try:
        parsed = date.fromisoformat(value)
        if parsed.isoformat() != value:
            raise ValueError
        return parsed
    except (TypeError, ValueError):
        raise GoalReadError("日期必须使用有效的 YYYY-MM-DD 格式。") from None


def decode_cursor(value):
    try:
        if not isinstance(value, str) or len(value) > 256:
            raise ValueError
        payload = json.loads(base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True))
        if not isinstance(payload, list) or len(payload) != 2 or not isinstance(payload[0], str) or not isinstance(payload[1], str) or not GOAL_ID.fullmatch(payload[1]):
            raise ValueError
        return parse_date(payload[0]), payload[1]
    except (ValueError, TypeError, binascii.Error, UnicodeDecodeError):
        raise GoalReadError("分页位置无效，请从第一页重新查询。") from None


def timestamp(value):
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z") if value else None


def goal_payload(row, review_count=None):
    payload = {
        "id": row["goal_id"], "title": row["title"], "deadline": row["deadline"].isoformat(),
        "status": row["status"], "endedAt": timestamp(row["ended_at"]), "revision": row["revision"],
        "createdAt": timestamp(row["created_at"]), "updatedAt": timestamp(row["updated_at"]),
    }
    if review_count is not None:
        payload["reviewCount"] = review_count
    return payload


def review_payload(row):
    return {
        "id": row["review_id"], "goalId": row["goal_id"], "date": row["review_date"].isoformat(),
        "content": row["content"], "revision": row["revision"],
        "createdAt": timestamp(row["created_at"]), "updatedAt": timestamp(row["updated_at"]),
    }


class GoalReader:
    def __init__(self, database):
        self.database = database

    def listing(self, owner, status="all", limit=20, cursor=None):
        if status not in ("all", "active", "ended"):
            raise GoalReadError("目标状态筛选不正确。")
        if type(limit) is not int or not 1 <= limit <= 50:
            raise GoalReadError("每页数量必须在 1 至 50 之间。")
        clauses = ["g.owner_id=%s", "NOT g.deleted"]
        values = [owner]
        if status == "active":
            clauses.append("g.status='active'")
        elif status == "ended":
            clauses.append("g.status<>'active'")
        if cursor:
            previous_deadline, previous_id = decode_cursor(cursor)
            clauses.append("(g.deadline>%s OR (g.deadline=%s AND g.goal_id>%s))")
            values.extend((previous_deadline, previous_deadline, previous_id))
        with self.database.pool.connection() as connection:
            records = connection.execute(
                "SELECT g.goal_id,g.title,g.deadline,g.status,g.ended_at,g.revision,g.created_at,g.updated_at,"
                "(SELECT count(*) FROM goal_reviews r WHERE r.owner_id=g.owner_id AND r.goal_id=g.goal_id AND NOT r.deleted) AS review_count "
                "FROM goals g WHERE " + " AND ".join(clauses) + " ORDER BY g.deadline ASC,g.goal_id ASC LIMIT %s",
                (*values, limit + 1),
            ).fetchall()
        page = records[:limit]
        has_more = len(records) > limit
        next_cursor = base64.urlsafe_b64encode(json.dumps([page[-1]["deadline"].isoformat(), page[-1]["goal_id"]]).encode()).decode().rstrip("=") if has_more else None
        return {"goals": [goal_payload(row, row["review_count"]) for row in page], "hasMore": has_more, "nextCursor": next_cursor}

    def get(self, owner, goal_id):
        if not isinstance(goal_id, str) or not GOAL_ID.fullmatch(goal_id):
            raise GoalReadError("目标标识不正确。")
        with self.database.pool.connection() as connection:
            record = connection.execute("SELECT goal_id,title,deadline,status,ended_at,revision,created_at,updated_at FROM goals WHERE owner_id=%s AND goal_id=%s AND NOT deleted", (owner, goal_id)).fetchone()
            if not record:
                raise GoalReadError("目标不存在或已删除。")
            rows = connection.execute("SELECT review_id,goal_id,review_date,content,revision,created_at,updated_at FROM goal_reviews WHERE owner_id=%s AND goal_id=%s AND NOT deleted ORDER BY review_date DESC,created_at DESC,review_id ASC", (owner, goal_id)).fetchall()
            checksum = connection.execute("SELECT coalesce(sum(revision),0) AS total FROM goal_reviews WHERE owner_id=%s AND goal_id=%s AND NOT deleted", (owner, goal_id)).fetchone()["total"]
        goal = goal_payload(record)
        goal["checksum"] = "goal:" + str(record["revision"]) + ":" + str(int(checksum))
        return {"goal": goal, "reviews": [review_payload(row) for row in rows]}
