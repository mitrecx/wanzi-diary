import asyncio
import json
import uuid
from typing import Literal

from fastapi import Depends, Query, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictStr, model_validator

from server.ai_store import public_turn
from server.entry_reader import EntryReadError, parse_date
from server.goal_reader import GOAL_ID, GoalReadError
from server.errors import ApiError
from server.web import web_identity


class TurnInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    requestId: uuid.UUID
    question: StrictStr = Field(min_length=1, max_length=4000)
    type: Literal["all", "diary", "moment"] = "all"
    startDate: StrictStr | None = None
    endDate: StrictStr | None = None

    @model_validator(mode="after")
    def validate_range(self):
        self.question = self.question.strip()
        if not self.question:
            raise ValueError("请输入问题")
        start = parse_date(self.startDate)
        end = parse_date(self.endDate)
        if start and end and start > end:
            raise ValueError("起始日期不能晚于结束日期")
        return self


def install_ai_routes(app, settings, agent, identity):
    store = agent.store
    config = agent.settings
    prefix = "/v1/web/ai"

    def browser(session=Depends(identity)):
        if session.get("channel") != "web":
            raise ApiError("BROWSER_REQUIRED", "请从 Web 登录后使用 AI 助手。", 403)
        return session["user_id"]

    def available():
        if not config.available:
            raise ApiError("AI_UNAVAILABLE", "AI 助手尚未开通，模型服务和计量兼容性配置完成后即可使用。", 503)

    @app.get(prefix + "/config")
    def configuration(owner=Depends(browser)):
        access = store.access(owner)
        return {"available": config.available, "blocked": bool(access and access["blocked"]), "textOnly": True}

    @app.get(prefix + "/quota")
    def quota(owner=Depends(browser)):
        return store.quota(owner)

    @app.get(prefix + "/conversations")
    def conversations(offset: int = Query(0, ge=0, le=10000), owner=Depends(browser)):
        return store.conversations(owner, offset)

    @app.post(prefix + "/conversations", status_code=201)
    def create(owner=Depends(browser)):
        return store.create_conversation(owner)

    @app.delete(prefix + "/conversations", status_code=204)
    def clear(owner=Depends(browser)):
        store.delete_conversation(owner)
        return Response(status_code=204)

    @app.get(prefix + "/conversations/{identifier}")
    def history(identifier: uuid.UUID, offset: int = Query(0, ge=0, le=10000), owner=Depends(browser)):
        return store.history(owner, identifier, offset)

    @app.delete(prefix + "/conversations/{identifier}", status_code=204)
    def remove(identifier: uuid.UUID, owner=Depends(browser)):
        store.delete_conversation(owner, identifier)
        return Response(status_code=204)

    @app.post(prefix + "/conversations/{identifier}/turns", status_code=202)
    def submit(identifier: uuid.UUID, payload: TurnInput, owner=Depends(browser), session=Depends(identity)):
        available()
        filters = {"type": payload.type, "startDate": payload.startDate, "endDate": payload.endDate}
        return store.submit(owner, identifier, payload.requestId, payload.question, filters, session["token_hash"])

    @app.get(prefix + "/turns/{identifier}")
    def turn(identifier: uuid.UUID, owner=Depends(browser)):
        row = store.turn(owner, identifier)
        return {**public_turn(row), "sources": store.sources(owner, row["sources"])}

    @app.post(prefix + "/turns/{identifier}/cancel", status_code=204)
    def cancel(identifier: uuid.UUID, owner=Depends(browser)):
        store.cancel(owner, identifier)
        return Response(status_code=204)

    @app.get(prefix + "/sources/{identifier}")
    def source(identifier: str, owner=Depends(browser)):
        if GOAL_ID.fullmatch(identifier):
            try:
                return agent.goal_reader.get(owner, identifier)
            except GoalReadError:
                raise ApiError("NOT_FOUND", "目标不存在或已删除。", 404) from None
        try:
            return agent.reader.get(owner, identifier)
        except EntryReadError:
            raise ApiError("NOT_FOUND", "原记录不存在或已删除。", 404) from None

    @app.get(prefix + "/turns/{identifier}/events")
    def events(identifier: uuid.UUID, request: Request, owner=Depends(browser)):
        store.turn(owner, identifier)

        async def generate():
            version = -1
            for iteration in range(600):
                if await request.is_disconnected():
                    return
                try:
                    session = await asyncio.to_thread(web_identity, request, settings, store.database)
                    if session["user_id"] != owner:
                        return
                    row = await asyncio.to_thread(store.turn, owner, identifier)
                except ApiError:
                    yield "event: unavailable\ndata: {}\n\n"
                    return
                if row["version"] != version:
                    version = row["version"]
                    payload = public_turn(row)
                    payload["sources"] = await asyncio.to_thread(store.sources, owner, row["sources"])
                    yield f"id: {version}\nevent: snapshot\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
                if row["state"] not in ("queued", "running"):
                    return
                if iteration % 30 == 0:
                    yield ": keepalive\n\n"
                await asyncio.sleep(0.3)

        return StreamingResponse(generate(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
