import hashlib
import json
import re
from datetime import date, datetime, timezone
from typing import Annotated, Literal

from fastapi import Depends, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator

from server.errors import ApiError
from server.goal_reader import GOAL_ID, REVIEW_ID


MUTATION_ID = re.compile(r"^[a-zA-Z0-9_-]{8,120}$")


def iso(timestamp):
    return timestamp.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_timestamp(value):
    timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if timestamp.tzinfo is None:
        raise ValueError("时间必须带时区")
    return timestamp.astimezone(timezone.utc)


def valid_date(value):
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("日期格式不正确")
    return value


class GoalInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: StrictStr = Field(max_length=200)
    deadline: StrictStr
    status: Literal["active", "completed", "abandoned"]
    endedAt: StrictStr | None = None
    createdAt: StrictStr

    @field_validator("deadline")
    @classmethod
    def validate_deadline(cls, value):
        return valid_date(value)

    @field_validator("createdAt")
    @classmethod
    def validate_created(cls, value):
        parse_timestamp(value)
        return value

    @field_validator("endedAt")
    @classmethod
    def validate_ended(cls, value):
        if value is not None:
            parse_timestamp(value)
        return value

    @model_validator(mode="after")
    def validate_goal(self):
        self.title = self.title.strip()
        if not 1 <= len(self.title) <= 40:
            raise ValueError("目标标题需要 1 至 40 字")
        if self.status == "active" and self.endedAt is not None:
            raise ValueError("进行中的目标不能有结束时间")
        if self.status != "active" and self.endedAt is None:
            raise ValueError("已结束的目标需要结束时间")
        return self


class ReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    goalId: StrictStr
    date: StrictStr
    content: StrictStr
    createdAt: StrictStr

    @field_validator("goalId")
    @classmethod
    def validate_goal_id(cls, value):
        if not GOAL_ID.fullmatch(value):
            raise ValueError("目标标识不正确")
        return value

    @field_validator("date")
    @classmethod
    def validate_date(cls, value):
        return valid_date(value)

    @field_validator("createdAt")
    @classmethod
    def validate_created(cls, value):
        parse_timestamp(value)
        return value

    @model_validator(mode="after")
    def validate_review(self):
        self.content = self.content.replace("\r\n", "\n").replace("\r", "\n")
        if not self.content.strip():
            raise ValueError("写一点复盘内容再保存。")
        if len(self.content) > 1000:
            raise ValueError("复盘记录最多一千字")
        return self


class GoalMutationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mutationId: StrictStr = Field(pattern=r"^[a-zA-Z0-9_-]{8,120}$")
    entityKind: Literal["goal", "review"]
    entityId: StrictStr
    baseRevision: StrictInt = Field(ge=0, le=9007199254740000)
    deleted: StrictBool
    goal: GoalInput | None = None
    review: ReviewInput | None = None

    @model_validator(mode="after")
    def validate_mutation(self):
        pattern = GOAL_ID if self.entityKind == "goal" else REVIEW_ID
        if not pattern.fullmatch(self.entityId):
            raise ValueError("目标或复盘标识不正确")
        body = self.goal if self.entityKind == "goal" else self.review
        other = self.review if self.entityKind == "goal" else self.goal
        if other is not None:
            raise ValueError("记录类型与内容不一致")
        if self.deleted != (body is None):
            raise ValueError("删除标记与正文不一致")
        return self


def serialize_goal(row):
    if row is None:
        return None
    goal = None if row["deleted"] else {
        "id": row["goal_id"], "title": row["title"], "deadline": row["deadline"].isoformat(),
        "status": row["status"], "endedAt": iso(row["ended_at"]) if row["ended_at"] else None,
        "revision": row["revision"], "createdAt": iso(row["created_at"]), "updatedAt": iso(row["updated_at"]),
    }
    return {"kind": "goal", "id": row["goal_id"], "revision": row["revision"], "sequence": row["change_seq"], "deleted": row["deleted"], "goal": goal}


def serialize_review(row):
    if row is None:
        return None
    review = None if row["deleted"] else {
        "id": row["review_id"], "goalId": row["goal_id"], "date": row["review_date"].isoformat(), "content": row["content"],
        "revision": row["revision"], "createdAt": iso(row["created_at"]), "updatedAt": iso(row["updated_at"]),
    }
    return {"kind": "review", "id": row["review_id"], "revision": row["revision"], "sequence": row["change_seq"], "deleted": row["deleted"], "review": review}


def install_goal_routes(app, database, identity):
    @app.get("/v1/goals/sync/pull")
    def pull(after: Annotated[int, Query(ge=0, le=9007199254740000)] = 0, limit: Annotated[int, Query(ge=1, le=50)] = 50, session=Depends(identity)):
        owner = session["user_id"]
        with database.pool.connection() as connection:
            user = connection.execute("SELECT change_seq FROM users WHERE id=%s FOR SHARE", (owner,)).fetchone()
            if after > user["change_seq"]:
                raise ApiError("SERVER_ROLLBACK", "服务器同步版本发生回退，请联系维护者核对。", 409)
            records = connection.execute(
                "SELECT kind,id,change_seq FROM ("
                "SELECT 'goal' AS kind, goal_id AS id, change_seq FROM goals WHERE owner_id=%s AND change_seq>%s AND change_seq<=%s "
                "UNION ALL "
                "SELECT 'review' AS kind, review_id AS id, change_seq FROM goal_reviews WHERE owner_id=%s AND change_seq>%s AND change_seq<=%s"
                ") changes ORDER BY change_seq ASC LIMIT %s",
                (owner, after, user["change_seq"], owner, after, user["change_seq"], limit + 1),
            ).fetchall()
            page = records[:limit]
            has_more = len(records) > limit
            cursor = page[-1]["change_seq"] if has_more else user["change_seq"]
            goal_ids = [record["id"] for record in page if record["kind"] == "goal"]
            review_ids = [record["id"] for record in page if record["kind"] == "review"]
            goals = connection.execute("SELECT * FROM goals WHERE owner_id=%s AND goal_id=ANY(%s)", (owner, goal_ids)).fetchall() if goal_ids else []
            reviews = connection.execute("SELECT * FROM goal_reviews WHERE owner_id=%s AND review_id=ANY(%s)", (owner, review_ids)).fetchall() if review_ids else []
        by_goal = {row["goal_id"]: serialize_goal(row) for row in goals}
        by_review = {row["review_id"]: serialize_review(row) for row in reviews}
        changes = [by_goal[record["id"]] if record["kind"] == "goal" else by_review[record["id"]] for record in page]
        return {"changes": changes, "cursor": cursor, "hasMore": has_more}

    @app.post("/v1/goals/sync/push")
    def push(payload: GoalMutationInput, session=Depends(identity)):
        owner = session["user_id"]
        can_overwrite = session.get("channel") != "web"
        updated_by = "web" if not can_overwrite else "miniprogram"
        digest = hashlib.sha256(json.dumps(payload.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        with database.pool.connection() as connection:
            user = connection.execute("SELECT change_seq FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()
            previous = connection.execute("SELECT * FROM goal_mutations WHERE owner_id=%s AND mutation_id=%s", (owner, payload.mutationId)).fetchone()
            if payload.entityKind == "goal":
                existing = connection.execute("SELECT * FROM goals WHERE owner_id=%s AND goal_id=%s", (owner, payload.entityId)).fetchone()
                current = serialize_goal(existing)
            else:
                existing = connection.execute("SELECT * FROM goal_reviews WHERE owner_id=%s AND review_id=%s", (owner, payload.entityId)).fetchone()
                current = serialize_review(existing)
            current_revision = existing["revision"] if existing else 0
            if previous:
                if previous["request_digest"] != digest:
                    raise ApiError("MUTATION_REUSED", "操作编号重复且内容不同，请重新同步。", 409)
                if existing and previous["result_revision"] == existing["revision"]:
                    return {"current": current}
                if not existing or not can_overwrite or existing["updated_by"] != "web":
                    raise ApiError("CONFLICT", "记录已有新版本，请刷新后重试。", 409, current=current)
            if payload.baseRevision > current_revision:
                raise ApiError("SERVER_ROLLBACK", "服务器同步版本发生回退，请联系维护者核对。", 409, current=current)
            if payload.baseRevision != current_revision:
                if not can_overwrite or not existing or existing["updated_by"] != "web":
                    raise ApiError("CONFLICT", "记录已有新版本，请刷新后重试。", 409, current=current)
            sequence = user["change_seq"] + 1
            revision = current_revision + 1
            if payload.entityKind == "goal":
                if payload.deleted and not existing:
                    raise ApiError("NOT_FOUND", "这个目标不存在。", 404)
                if payload.deleted:
                    row = connection.execute(
                        "UPDATE goals SET title='', status='active', ended_at=NULL, deleted=true, revision=%s, change_seq=%s, updated_at=now(), updated_by=%s WHERE owner_id=%s AND goal_id=%s RETURNING *",
                        (revision, sequence, updated_by, owner, payload.entityId),
                    ).fetchone()
                    reviews = connection.execute("SELECT review_id FROM goal_reviews WHERE owner_id=%s AND goal_id=%s AND NOT deleted ORDER BY review_id FOR UPDATE", (owner, payload.entityId)).fetchall()
                    final_sequence = sequence
                    for item in reviews:
                        final_sequence += 1
                        connection.execute("UPDATE goal_reviews SET content='', deleted=true, revision=revision+1, change_seq=%s, updated_at=now(), updated_by=%s WHERE owner_id=%s AND review_id=%s", (final_sequence, updated_by, owner, item["review_id"]))
                    sequence = final_sequence
                else:
                    goal = payload.goal
                    created = existing["created_at"] if existing else parse_timestamp(goal.createdAt)
                    ended_at = parse_timestamp(goal.endedAt) if goal.endedAt else None
                    row = connection.execute(
                        "INSERT INTO goals(owner_id,goal_id,title,deadline,status,ended_at,revision,change_seq,deleted,created_at,updated_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,false,%s,%s) "
                        "ON CONFLICT (owner_id,goal_id) DO UPDATE SET title=excluded.title, deadline=excluded.deadline, status=excluded.status, ended_at=excluded.ended_at, revision=excluded.revision, change_seq=excluded.change_seq, deleted=false, updated_at=now(), updated_by=excluded.updated_by RETURNING *",
                        (owner, payload.entityId, goal.title, date.fromisoformat(goal.deadline), goal.status, ended_at, revision, sequence, created, updated_by),
                    ).fetchone()
                current = serialize_goal(row)
            else:
                if payload.deleted:
                    if not existing:
                        raise ApiError("NOT_FOUND", "这条复盘记录不存在。", 404)
                    row = connection.execute(
                        "UPDATE goal_reviews SET content='', deleted=true, revision=%s, change_seq=%s, updated_at=now(), updated_by=%s WHERE owner_id=%s AND review_id=%s RETURNING *",
                        (revision, sequence, updated_by, owner, payload.entityId),
                    ).fetchone()
                else:
                    review = payload.review
                    parent = connection.execute("SELECT goal_id,deleted FROM goals WHERE owner_id=%s AND goal_id=%s", (owner, review.goalId)).fetchone()
                    if not parent or parent["deleted"]:
                        raise ApiError("GOAL_DELETED", "所属目标已删除，复盘记录不再保存。", 409)
                    if existing and (existing["goal_id"] != review.goalId or existing["review_date"].isoformat() != review.date):
                        raise ApiError("INVALID_REVIEW", "复盘记录的所属目标和日期不能修改。", 422)
                    created = existing["created_at"] if existing else parse_timestamp(review.createdAt)
                    row = connection.execute(
                        "INSERT INTO goal_reviews(owner_id,review_id,goal_id,review_date,content,revision,change_seq,deleted,created_at,updated_by) VALUES (%s,%s,%s,%s,%s,%s,%s,false,%s,%s) "
                        "ON CONFLICT (owner_id,review_id) DO UPDATE SET content=excluded.content, revision=excluded.revision, change_seq=excluded.change_seq, deleted=false, updated_at=now(), updated_by=excluded.updated_by RETURNING *",
                        (owner, payload.entityId, review.goalId, date.fromisoformat(review.date), review.content, revision, sequence, created, updated_by),
                    ).fetchone()
                current = serialize_review(row)
            connection.execute("UPDATE users SET change_seq=%s WHERE id=%s", (sequence, owner))
            connection.execute(
                "INSERT INTO goal_mutations(owner_id,mutation_id,entity_kind,entity_id,request_digest,result_revision) VALUES (%s,%s,%s,%s,%s,%s) "
                "ON CONFLICT (owner_id,mutation_id) DO UPDATE SET request_digest=excluded.request_digest,result_revision=excluded.result_revision",
                (owner, payload.mutationId, payload.entityKind, payload.entityId, digest, revision),
            )
            return {"current": current}
