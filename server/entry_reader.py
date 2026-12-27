import base64
import binascii
import json
import re
from datetime import date, timezone


ENTRY_ID = re.compile(r"^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$")


class EntryReadError(ValueError):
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
        raise EntryReadError("日期必须使用有效的 YYYY-MM-DD 格式。") from None


def decode_cursor(value):
    try:
        if not isinstance(value, str) or len(value) > 256:
            raise ValueError
        payload = json.loads(base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True))
        if not isinstance(payload, list) or len(payload) != 2 or not isinstance(payload[0], str) or not isinstance(payload[1], str) or not ENTRY_ID.fullmatch(payload[1]):
            raise ValueError
        return parse_date(payload[0]), payload[1]
    except (ValueError, TypeError, binascii.Error, UnicodeDecodeError):
        raise EntryReadError("分页位置无效，请从第一页重新查询。") from None


def entry_payload(row):
    def timestamp(value):
        return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {"id": row["entry_id"], "type": row["kind"], "date": row["entry_date"].isoformat(), "title": row["title"], "content": row["content"], "place": row["place"], "weather": row["weather"], "attachments": row["attachments"], "revision": row["revision"], "createdAt": timestamp(row["created_at"]), "updatedAt": timestamp(row["updated_at"])}


class EntryReader:
    def __init__(self, database):
        self.database = database

    def filters(self, owner, start_date, end_date, entry_type):
        start = parse_date(start_date)
        end = parse_date(end_date)
        if start and end and start > end:
            raise EntryReadError("开始日期不能晚于结束日期。")
        if entry_type not in ("all", "diary", "moment"):
            raise EntryReadError("记录类型不正确。")
        clauses = ["owner_id=%s", "NOT deleted"]
        values = [owner]
        if start:
            clauses.append("entry_date>=%s")
            values.append(start)
        if end:
            clauses.append("entry_date<=%s")
            values.append(end)
        if entry_type != "all":
            clauses.append("kind=%s")
            values.append(entry_type)
        return clauses, values

    def listing(self, owner, start_date, end_date, entry_type, limit, cursor, query=None):
        if type(limit) is not int or not 1 <= limit <= 50:
            raise EntryReadError("每页数量必须在 1 至 50 之间。")
        clauses, values = self.filters(owner, start_date, end_date, entry_type)
        if query is not None:
            if not isinstance(query, str) or not query.strip() or len(query) > 100:
                raise EntryReadError("请输入 1 至 100 字的查询文字。")
            clauses.append("position(lower(%s) in lower(title || E'\\n' || content))>0")
            values.append(query.strip())
        if cursor:
            previous_date, previous_id = decode_cursor(cursor)
            clauses.append("(entry_date<%s OR (entry_date=%s AND entry_id>%s))")
            values.extend((previous_date, previous_date, previous_id))
        with self.database.pool.connection() as connection:
            records = connection.execute("SELECT entry_id,kind,entry_date,title,content,place,weather,attachments,revision,created_at,updated_at FROM entries WHERE " + " AND ".join(clauses) + " ORDER BY entry_date DESC,entry_id ASC LIMIT %s", (*values, limit + 1)).fetchall()
        page = records[:limit]
        has_more = len(records) > limit
        next_cursor = base64.urlsafe_b64encode(json.dumps([page[-1]["entry_date"].isoformat(), page[-1]["entry_id"]]).encode()).decode().rstrip("=") if has_more else None
        entries = []
        for row in page:
            entry = entry_payload(row)
            content = entry.pop("content")
            entries.append({**entry, "photoCount": len(entry["attachments"]), "excerpt": content[:240], "truncated": len(content) > 240})
        return {"entries": entries, "hasMore": has_more, "nextCursor": next_cursor}

    def get(self, owner, entry_id):
        if not isinstance(entry_id, str) or not ENTRY_ID.fullmatch(entry_id):
            raise EntryReadError("记录标识不正确。")
        with self.database.pool.connection() as connection:
            record = connection.execute("SELECT entry_id,kind,entry_date,title,content,place,weather,attachments,revision,created_at,updated_at FROM entries WHERE owner_id=%s AND entry_id=%s AND NOT deleted", (owner, entry_id)).fetchone()
        if not record:
            raise EntryReadError("记录不存在或已删除。")
        return {"entry": entry_payload(record)}

    def count(self, owner, start_date, end_date, entry_type):
        clauses, values = self.filters(owner, start_date, end_date, entry_type)
        with self.database.pool.connection() as connection:
            row = connection.execute("SELECT count(*) AS total,count(*) FILTER (WHERE content='' AND title='' AND jsonb_array_length(attachments)>0) AS image_only FROM entries WHERE " + " AND ".join(clauses), values).fetchone()
        return {"total": row["total"], "imageOnly": row["image_only"]}
