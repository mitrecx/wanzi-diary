import json
import os
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from openai import AsyncOpenAI

from server.errors import ApiError


@dataclass
class AISettings:
    enabled: bool = False
    base_url: str = ""
    api_key: str = field(default="", repr=False)
    model: str = ""
    provider_name: str = "模型中转服务"
    policy_url: str = ""
    limits_verified: bool = False
    input_overhead: int = 4096
    max_output: int = 4096
    turn_limit: int = 64000
    max_calls: int = 8
    timeout: int = 120

    @classmethod
    def from_environment(cls):
        return cls(
            enabled=os.environ.get("WANZI_AI_ENABLED") == "1",
            base_url=os.environ.get("WANZI_AI_BASE_URL", "").rstrip("/"),
            api_key=os.environ.get("WANZI_AI_API_KEY", ""),
            model=os.environ.get("WANZI_AI_MODEL", ""),
            provider_name=os.environ.get("WANZI_AI_PROVIDER_NAME") or "模型中转服务",
            policy_url=os.environ.get("WANZI_AI_POLICY_URL", ""),
            limits_verified=os.environ.get("WANZI_AI_LIMITS_VERIFIED") == "1",
            input_overhead=int(os.environ.get("WANZI_AI_INPUT_OVERHEAD", "4096")),
        )

    def validate(self):
        for value in (self.base_url, self.policy_url):
            if not value:
                continue
            parsed = urlsplit(value)
            local = parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")
            if not parsed.hostname or (parsed.scheme != "https" and not local) or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise RuntimeError("AI 地址必须是无凭据、无查询参数的 HTTPS 地址；本机联调允许回环 HTTP。")
        if self.input_overhead < 1024 or not 1 <= self.max_calls <= 8 or not 1 <= self.max_output <= 4096 or not 8192 <= self.turn_limit <= 64000:
            raise RuntimeError("AI 运行预算配置不正确。")

    @property
    def configured(self):
        return bool(self.enabled and self.base_url and self.api_key and self.model)

    @property
    def available(self):
        return self.configured and self.limits_verified

def normalize_usage(usage):
    if hasattr(usage, "model_dump"):
        usage = usage.model_dump()
    if not isinstance(usage, dict):
        raise ValueError("模型没有返回可靠用量")
    inputs = usage.get("input_tokens")
    outputs = usage.get("output_tokens")
    if type(inputs) is not int or type(outputs) is not int or min(inputs, outputs) < 0:
        raise ValueError("模型用量字段不完整")
    details = usage.get("input_tokens_details") or {}
    cached = details.get("cached_tokens", 0)
    written = details.get("cache_write_tokens", 0)
    cached = 0 if cached is None else cached
    written = 0 if written is None else written
    if any(type(value) is not int or value < 0 for value in (cached, written)) or cached + written > inputs:
        raise ValueError("模型缓存用量不一致")
    total = inputs + outputs
    if "total_tokens" in usage and (type(usage["total_tokens"]) is not int or usage["total_tokens"] != total):
        raise ValueError("模型总用量不一致")
    reasoning = (usage.get("output_tokens_details") or {}).get("reasoning_tokens", 0)
    reasoning = 0 if reasoning is None else reasoning
    if type(reasoning) is not int or not 0 <= reasoning <= outputs:
        raise ValueError("模型输出明细不一致")
    return {"input": inputs, "uncached": inputs - cached - written, "cacheRead": cached, "cacheWrite": written, "output": outputs, "total": total}


def input_bound(instructions, messages, tools, overhead):
    payload = json.dumps({"instructions": instructions, "input": messages, "tools": tools}, ensure_ascii=False, separators=(",", ":"))
    return len(payload.encode("utf-8")) + overhead


class ResponsesProvider:
    def __init__(self, settings, client=None):
        self.settings = settings
        self.client = client or AsyncOpenAI(api_key=settings.api_key, base_url=settings.base_url, max_retries=0, timeout=settings.timeout)

    async def events(self, instructions, messages, tools, maximum_output, final, call_id=""):
        stream = await self.client.responses.create(
            model=self.settings.model, instructions=instructions, input=messages, tools=tools,
            tool_choice="none" if final else "auto", parallel_tool_calls=False,
            max_output_tokens=maximum_output, store=False, stream=True,
            extra_headers={"X-Client-Request-Id": str(call_id)} if call_id else {},
        )
        try:
            async for event in stream:
                if event.type == "response.created":
                    yield {"type": "created", "id": event.response.id}
                elif event.type == "response.output_text.delta":
                    yield {"type": "text", "text": event.delta}
                elif event.type in ("response.completed", "response.incomplete", "response.failed"):
                    response = event.response
                    yield {"type": "result", "id": response.id, "usage": response.usage, "output": [item.model_dump(exclude_none=True) for item in response.output], "status": response.status}
                elif event.type == "error":
                    raise ApiError("AI_PROVIDER_ERROR", "模型服务暂时异常，已产生的用量将继续核对。", 502)
        finally:
            await stream.close()

    async def close(self):
        await self.client.close()
