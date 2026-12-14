"""Hourly forecasts from Open-Meteo (no API key needed).

Many points are fetched per request (Open-Meteo accepts comma-separated
coordinate lists) and each point's series is cached on its own. Points are
rounded to 0.01 degrees (~1 km), well below the model's grid spacing.
"""

from __future__ import annotations

import logging
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx
from django.conf import settings
from django.core.cache import cache

from .ors import RoutingError
from .risk import Weather

logger = logging.getLogger(__name__)

HOURLY_FIELDS = (
    "wind_speed_10m",
    "wind_gusts_10m",
    "wind_direction_10m",
    "rain",
    "showers",
    "snowfall",
    "temperature_2m",
    "weather_code",
    "cloud_cover",
)
BATCH_SIZE = 100
# Points are snapped to a 0.05° (~3.5 mi) grid before fetching. That is about the
# resolution of the forecast models behind Open-Meteo in North America, so it
# loses no real detail, and it lets nearby checkpoints, overlapping routes and the
# heatmap share one fetch. Open-Meteo counts every location as one API call.
SNAP_DEG = 0.05
CACHE_SECONDS = 30 * 60
HOUR = 3600


@dataclass
class HourlySeries:
    start: int  # unix time of the first hour
    wind: list[float]
    gust: list[float]
    direction: list[float]  # degrees the wind blows FROM (meteorological)
    rain: list[float]  # rain + showers, in/hr
    snow: list[float]  # snowfall, in/hr
    temperature: list[float]
    code: list[int]
    cloud: list[float]  # total cloud cover, %

    def at(self, when: float) -> Weather:
        """Conditions at a moment, linearly interpolated between hours."""
        position = (when - self.start) / HOUR
        position = min(max(position, 0.0), len(self.wind) - 1)
        low = math.floor(position)
        high = min(low + 1, len(self.wind) - 1)
        t = position - low

        def pick(values: list[float]) -> float:
            return values[low] + (values[high] - values[low]) * t

        return Weather(
            wind_mph=pick(self.wind),
            rain_in_hr=pick(self.rain),
            snow_in_hr=pick(self.snow),
            gust_mph=pick(self.gust),
            wind_dir_deg=self.direction[round(position)],
            temperature_f=pick(self.temperature),
            weather_code=self.code[round(position)],
            cloud_pct=pick(self.cloud),
        )


def hour_floor(moment: datetime) -> int:
    return int(moment.timestamp()) // HOUR * HOUR


def _snap(lon: float, lat: float) -> tuple[float, float]:
    return (round(round(lon / SNAP_DEG) * SNAP_DEG, 2), round(round(lat / SNAP_DEG) * SNAP_DEG, 2))


def _key(point: tuple[float, float], start: int, end: int) -> str:
    return f"wx:{point[1]:.2f}:{point[0]:.2f}:{start}:{end}"


def _clean(values: list, default: float = 0.0) -> list[float]:
    return [default if value is None else float(value) for value in values]


def _fetch_batch(points: list[tuple[float, float]], start: int, end: int) -> list[HourlySeries]:
    def stamp(epoch: int) -> str:
        return datetime.fromtimestamp(epoch, tz=UTC).strftime("%Y-%m-%dT%H:%M")

    params = {
        "latitude": ",".join(f"{lat:.2f}" for _, lat in points),
        "longitude": ",".join(f"{lon:.2f}" for lon, _ in points),
        "hourly": ",".join(HOURLY_FIELDS),
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "temperature_unit": "fahrenheit",
        "timezone": "GMT",
        "timeformat": "unixtime",
        "start_hour": stamp(start),
        "end_hour": stamp(end),
    }
    if settings.OPEN_METEO_API_KEY:  # paid plan: higher limits on customer-api.open-meteo.com
        params["apikey"] = settings.OPEN_METEO_API_KEY
    try:
        response = httpx.get(settings.OPEN_METEO_URL, params=params, timeout=settings.HTTP_TIMEOUT_SECONDS)
    except httpx.HTTPError as error:
        raise RoutingError(f"Weather service unreachable: {error}") from error
    if not response.is_success:
        reason = response.json().get("reason") if "json" in response.headers.get("content-type", "") else None
        if response.status_code == 429:
            raise RoutingError("The weather service is busy (rate limit). Try again in a minute.", status=503)
        raise RoutingError(f"Weather service error: {reason or response.status_code}")

    payload = response.json()
    locations = payload if isinstance(payload, list) else [payload]
    series = []
    for location in locations:
        hourly = location["hourly"]
        rain = _clean(hourly["rain"])
        showers = _clean(hourly["showers"])
        series.append(
            HourlySeries(
                start=int(hourly["time"][0]),
                wind=_clean(hourly["wind_speed_10m"]),
                gust=_clean(hourly["wind_gusts_10m"]),
                direction=_clean(hourly["wind_direction_10m"]),
                rain=[r + s for r, s in zip(rain, showers, strict=False)],
                snow=_clean(hourly["snowfall"]),
                temperature=_clean(hourly["temperature_2m"]),
                code=[int(value or 0) for value in hourly["weather_code"]],
                cloud=_clean(hourly["cloud_cover"]),
            )
        )
    return series


def forecasts(points: list[tuple[float, float]], start: int, end: int) -> list[HourlySeries]:
    """Hourly series covering [start, end] (unix hours) for each (lon, lat) point."""
    rounded = [_snap(lon, lat) for lon, lat in points]
    unique = list(dict.fromkeys(rounded))
    found: dict[tuple[float, float], HourlySeries] = {}
    missing = []
    for point in unique:
        cached = cache.get(_key(point, start, end))
        if cached is None:
            missing.append(point)
        else:
            found[point] = cached

    batches = [missing[i : i + BATCH_SIZE] for i in range(0, len(missing), BATCH_SIZE)]
    if batches:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = pool.map(lambda batch: _fetch_batch(batch, start, end), batches)
            for batch, batch_series in zip(batches, results, strict=False):
                for point, series in zip(batch, batch_series, strict=False):
                    found[point] = series
                    cache.set(_key(point, start, end), series, CACHE_SECONDS)

    return [found[point] for point in rounded]
