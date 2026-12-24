import math
import threading
import time
from collections import OrderedDict
from typing import Annotated

import httpx
from fastapi import Depends, Query, Request

from server.errors import ApiError


WMO_TEXT = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "小毛毛雨", 53: "毛毛雨", 55: "大毛毛雨",
    56: "冻毛毛雨", 57: "强冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
    80: "阵雨", 81: "强阵雨", 82: "暴雨",
    85: "阵雪", 86: "强阵雪",
    95: "雷阵雨", 96: "雷暴冰雹", 99: "强雷暴冰雹",
}
REVERSE_GEOCODE_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client"
WEATHER_URL = "https://api.open-meteo.com/v1/forecast"


def weather_text(code):
    return WMO_TEXT.get(code, "天气未知")


def format_place(data):
    parts = []
    for key in ("principalSubdivision", "city", "locality"):
        value = str(data.get(key) or "").strip()
        if value and value not in parts:
            parts.append(value)
    return " ".join(parts)[:80]


def format_weather(text, temperature):
    try:
        degrees = round(float(temperature))
    except (TypeError, ValueError):
        raise ApiError("WEATHER_UNAVAILABLE", "暂时无法获取天气，写日记不受影响。", 503) from None
    if not math.isfinite(degrees) or degrees < -100 or degrees > 100:
        raise ApiError("WEATHER_UNAVAILABLE", "暂时无法获取天气，写日记不受影响。", 503)
    return f"{text} {degrees}°C"[:60]


def fetch_weather(lat, lon):
    place = ""
    try:
        response = httpx.get(REVERSE_GEOCODE_URL, params={"latitude": lat, "longitude": lon, "localityLanguage": "zh-Hans"}, timeout=5)
        response.raise_for_status()
        place = format_place(response.json())
    except (httpx.HTTPError, ValueError, TypeError):
        place = ""
    try:
        response = httpx.get(WEATHER_URL, params={"latitude": lat, "longitude": lon, "current": "temperature_2m,weather_code", "timezone": "auto"}, timeout=5)
        response.raise_for_status()
        current = response.json().get("current") or {}
        text = weather_text(int(current.get("weather_code")))
        weather = format_weather(text, current.get("temperature_2m"))
    except (httpx.HTTPError, ValueError, TypeError):
        raise ApiError("WEATHER_UNAVAILABLE", "暂时无法获取天气，写日记不受影响。", 503) from None
    return {"place": place, "weather": weather}


class WeatherCache:
    def __init__(self, provider, ttl=900, max_items=512):
        self.provider = provider
        self.ttl = ttl
        self.max_items = max_items
        self.lock = threading.Lock()
        self.items = OrderedDict()

    def get(self, lat, lon):
        key = (round(lat, 2), round(lon, 2))
        now = time.monotonic()
        with self.lock:
            cached = self.items.get(key)
            if cached and cached[0] > now:
                self.items.move_to_end(key)
                return dict(cached[1])
            self.items.pop(key, None)
        result = self.provider(key[0], key[1])
        if not isinstance(result, dict) or not isinstance(result.get("place"), str) or not isinstance(result.get("weather"), str):
            raise ApiError("WEATHER_UNAVAILABLE", "暂时无法获取天气，写日记不受影响。", 503)
        value = {"place": result["place"][:80], "weather": result["weather"][:60]}
        with self.lock:
            self.items[key] = (now + self.ttl, value)
            self.items.move_to_end(key)
            while len(self.items) > self.max_items:
                self.items.popitem(last=False)
        return dict(value)


def install_weather_routes(app, identity, limiter, provider=None):
    cache = WeatherCache(provider or fetch_weather)

    @app.get("/v1/weather")
    def weather(request: Request, lat: Annotated[float, Query(ge=-90, le=90)], lon: Annotated[float, Query(ge=-180, le=180)], session=Depends(identity)):
        if not math.isfinite(lat) or not math.isfinite(lon):
            raise ApiError("INVALID_LOCATION", "位置参数不正确。", 422)
        limiter.check(request.client.host if request.client else "unknown")
        return cache.get(lat, lon)
