"""Turn a trip request into ranked routes and a corridor weather heatmap.

Both entry points are stateless: they take the full request and rely on
the shared cache for routes and forecasts, so any app instance can serve
any request and a heatmap call right after a plan call costs no extra
routing requests.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from . import geo, weather
from .alternatives import find_routes
from .analysis import assess_checkpoints, place_checkpoints, summarize
from .ors import RouteGeometry
from .recommend import Candidate, rank
from .risk import RiskLevel, Weather, continuous_score

HEATMAP_HOURS = 48
HEATMAP_MAX_POINTS = 220  # each point is one Open-Meteo call; the field is blurred client-side
ROUTE_IDS = ("A", "B", "C")


@dataclass(frozen=True)
class TripRequest:
    origin: tuple[float, float]  # lon, lat
    destination: tuple[float, float]
    departure: datetime  # timezone-aware
    load_lb: float
    interval_mi: int


def _weather_window(trip: TripRequest, routes: list[RouteGeometry]) -> tuple[int, int]:
    """One forecast window for checkpoints and heatmap, so cache entries are shared."""
    start = weather.hour_floor(trip.departure)
    longest = max(route.duration_s for route in routes)
    hours = max(HEATMAP_HOURS, math.ceil(longest / weather.HOUR) + 1)
    return start, start + hours * weather.HOUR


def _simplify(coords: list[list[float]], seconds: list[float], tolerance: float = 0.0004):
    """Douglas-Peucker on [lon, lat]; keeps the matching travel times.

    Shrinks payloads ~10x for long highway routes with no visible change.
    """
    if len(coords) < 3:
        return coords, seconds
    keep = [False] * len(coords)
    keep[0] = keep[-1] = True
    stack = [(0, len(coords) - 1)]
    while stack:
        first, last = stack.pop()
        ax, ay = coords[first]
        bx, by = coords[last]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-12
        worst, worst_index = 0.0, -1
        for index in range(first + 1, last):
            px, py = coords[index]
            distance = abs(dy * (px - ax) - dx * (py - ay)) / norm
            if distance > worst:
                worst, worst_index = distance, index
        if worst > tolerance:
            keep[worst_index] = True
            stack.extend(((first, worst_index), (worst_index, last)))
    return (
        [[round(c[0], 5), round(c[1], 5)] for c, k in zip(coords, keep, strict=False) if k],
        [round(s) for s, k in zip(seconds, keep, strict=False) if k],
    )


def _weather_dict(value: Weather) -> dict:
    return {
        "wind_mph": round(value.wind_mph, 1),
        "gust_mph": round(value.gust_mph or 0.0, 1),
        "wind_dir_deg": round(value.wind_dir_deg) if value.wind_dir_deg is not None else None,
        "rain_in_hr": round(value.rain_in_hr, 3),
        "snow_in_hr": round(value.snow_in_hr, 3),
        "temperature_f": round(value.temperature_f, 1) if value.temperature_f is not None else None,
        "weather_code": value.weather_code,
        "cloud_pct": round(value.cloud_pct) if value.cloud_pct is not None else None,
    }


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


def plan(trip: TripRequest) -> dict:
    routes = find_routes(list(trip.origin), list(trip.destination))
    start, end = _weather_window(trip, routes)
    departure_epoch = trip.departure.timestamp()

    per_route = [place_checkpoints(route, trip.interval_mi) for route in routes]
    # One batched forecast request for every checkpoint of every route.
    flat_points = [(c.lon, c.lat) for checkpoints in per_route for c in checkpoints]
    flat_series = weather.forecasts(flat_points, start, end)

    analysed = []
    offset = 0
    for route_id, route, checkpoints in zip(ROUTE_IDS, routes, per_route, strict=False):
        series = flat_series[offset : offset + len(checkpoints)]
        offset += len(checkpoints)
        assess_checkpoints(checkpoints, lambda i, when, s=series: s[i].at(when), departure_epoch, trip.load_lb)
        analysed.append((route_id, route, checkpoints, summarize(checkpoints)))

    ordered, reason = rank([Candidate(rid, risk, route.duration_s) for rid, route, _, risk in analysed])
    position = {candidate.id: index for index, candidate in enumerate(ordered)}

    payload_routes = []
    for route_id, route, checkpoints, risk in analysed:
        coords, seconds = _simplify(route.coords, route.seconds)
        payload_routes.append(
            {
                "id": route_id,
                "rank": position[route_id] + 1,
                "recommended": position[route_id] == 0,
                "summary": route.summary,
                "roads": route.road_names[:6],
                "distance_mi": round(route.distance_mi, 1),
                "duration_s": round(route.duration_s),
                "arrival": _iso(trip.departure + timedelta(seconds=route.duration_s)),
                "risk": {
                    "worst": risk.worst.key,
                    "average": risk.average,
                    "miles": {level.key: risk.miles(level) for level in RiskLevel},
                },
                "geometry": {"type": "LineString", "coordinates": coords},
                "timeline_s": seconds,
                "checkpoints": [
                    {
                        "mile": c.mile,
                        "lon": c.lon,
                        "lat": c.lat,
                        "eta": _iso(trip.departure + timedelta(seconds=c.offset_s)),
                        "offset_s": round(c.offset_s),
                        "weather": _weather_dict(c.weather),
                        "risk": c.risk.to_dict(),
                    }
                    for c in checkpoints
                ],
            }
        )

    return {
        "departure": _iso(trip.departure),
        "load_lb": trip.load_lb,
        "interval_mi": trip.interval_mi,
        "recommended_id": ordered[0].id,
        "recommendation": reason,
        "routes": sorted(payload_routes, key=lambda route: route["rank"]),
    }


def _corridor_points(routes: list[RouteGeometry]) -> list[tuple[float, float]]:
    """A grid of points covering every route plus a band either side.

    Points are sampled along each route and offset perpendicular to it, then
    snapped to a grid so overlapping routes don't produce duplicates. The
    spacing grows with trip length to keep the point count bounded.
    """
    longest = max(geo.cumulative_miles(route.coords)[-1] for route in routes)
    spacing = max(6.0, longest / 45)
    while True:
        cell = spacing / 69.0  # degrees of latitude per mile, used for both axes
        points: dict[tuple[int, int], tuple[float, float]] = {}
        for route in routes:
            samples = geo.resample(route.coords, spacing)
            for index, here in enumerate(samples):
                ahead = samples[min(index + 1, len(samples) - 1)]
                behind = samples[max(index - 1, 0)]
                heading = geo.bearing_deg(behind, ahead) if ahead != behind else 0.0
                for lateral in (-2, -1, 0, 1, 2):
                    point = here if lateral == 0 else geo.destination(here, heading + 90, lateral * spacing)
                    snapped = (round(point[0] / cell), round(point[1] / cell))
                    points.setdefault(snapped, (round(snapped[0] * cell, 3), round(snapped[1] * cell, 3)))
        if len(points) <= HEATMAP_MAX_POINTS:
            return list(points.values())
        spacing *= 1.25


def heatmap(trip: TripRequest) -> dict:
    """Hourly risk and raw weather at corridor points for 0-48 h after departure.

    Values are sent per point as arrays indexed by hour, so the client can
    move the forecast slider without any further requests.
    """
    routes = find_routes(list(trip.origin), list(trip.destination))
    start, end = _weather_window(trip, routes)
    points = _corridor_points(routes)
    series = weather.forecasts(points, start, end)

    hours = range(HEATMAP_HOURS + 1)
    cells = []
    for (lon, lat), forecast in zip(points, series, strict=False):
        samples = [forecast.at(start + hour * weather.HOUR) for hour in hours]
        cells.append(
            {
                "lon": lon,
                "lat": lat,
                "risk": [continuous_score(sample, trip.load_lb) for sample in samples],
                "wind": [round(sample.wind_mph) for sample in samples],
                "wind_dir": [round(sample.wind_dir_deg or 0) for sample in samples],
                "rain": [round(sample.rain_in_hr, 3) for sample in samples],
                "snow": [round(sample.snow_in_hr, 3) for sample in samples],
                "temp": [round(sample.temperature_f or 0) for sample in samples],
                "cloud": [round(sample.cloud_pct or 0) for sample in samples],
            }
        )

    return {
        "start": _iso(datetime.fromtimestamp(start, tz=UTC)),
        "hours": HEATMAP_HOURS,
        "cells": cells,
    }
