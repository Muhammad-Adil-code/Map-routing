"""OpenRouteService client: truck (driving-hgv) directions and geocoding.

The rest of the app never sees ORS's response format: directions come back
as RouteGeometry objects with a timestamp offset for every coordinate.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from collections import defaultdict
from dataclasses import dataclass

import httpx
from django.conf import settings
from django.core.cache import cache

from .geo import METERS_PER_MILE, haversine_mi

logger = logging.getLogger(__name__)

# Paths on api.heigit.org (openrouteservice directions, Pelias geocoding).
DIRECTIONS_PATH = "/openrouteservice/v2/directions"
GEOCODE_PATH = "/pelias/v1/autocomplete"
PROFILE = "driving-hgv"
HIGHWAY_REF = re.compile(r"^(I|US|[A-Z]{2}|SR|CR|Hwy|Highway)[ -]?\d+[A-Z]?( (Bus|Business|Expr|Alt|Byp))?$")
SNAP_RADIUS_M = 10_000
ROUTE_CACHE_SECONDS = 60 * 60
GEOCODE_CACHE_SECONDS = 24 * 60 * 60


class RoutingError(Exception):
    """A routing or geocoding request failed in a way the user should see."""

    def __init__(self, message: str, *, code: int | None = None, status: int = 502):
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class RouteGeometry:
    coords: list[list[float]]  # [lon, lat]
    seconds: list[float]  # travel time from departure to each coordinate
    distance_mi: float
    duration_s: float
    road_names: list[str]  # main roads, longest first

    @property
    def summary(self) -> str:
        # Highway numbers (I 80, US 36, TX 183) say more to a driver than street names.
        numbered = [name for name in self.road_names if HIGHWAY_REF.match(name)]
        names = (numbered or self.road_names)[:3]
        return "via " + ", ".join(names) if names else "Direct route"


def _client() -> httpx.Client:
    if not settings.ORS_API_KEY:
        raise RoutingError("ORS_API_KEY is not configured on the server.", status=500)
    return httpx.Client(
        base_url=settings.ORS_BASE_URL,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
        headers={"Authorization": settings.ORS_API_KEY, "Accept": "application/json, application/geo+json"},
    )


def _send(method, url: str, **kwargs) -> httpx.Response:
    """Call ORS, turning network failures into a clean RoutingError."""
    try:
        return method(url, **kwargs)
    except httpx.TimeoutException as exc:
        raise RoutingError("The routing service took too long to answer. Try again.", status=504) from exc
    except httpx.TransportError as exc:
        raise RoutingError("Could not reach the routing service.", status=502) from exc


def _raise_for_ors_error(response: httpx.Response) -> None:
    if response.is_success:
        return
    code = None
    message = f"Routing service error ({response.status_code})."
    try:
        error = response.json().get("error", {})
        if isinstance(error, dict):
            code = error.get("code")
            message = error.get("message", message)
        elif isinstance(error, str):
            message = error
    except ValueError:
        pass
    if response.status_code == 429:
        message = "Routing service rate limit reached. Try again in a minute."
    status = 400 if response.status_code in (400, 404) else 502
    raise RoutingError(message, code=code, status=status)


def directions(waypoints: list[list[float]], alternatives: int = 0) -> list[RouteGeometry]:
    """Truck routes through `waypoints` ([lon, lat] each).

    With alternatives > 1, asks ORS for that many alternative routes (ORS
    only supports this for short trips; callers handle the error).
    """
    body: dict = {
        "coordinates": waypoints,
        "instructions": True,
        "geometry_simplify": False,
        # Snap points (including off-road detour via points) to a road within 10 km.
        # Not `continue_straight` and not unlimited radiuses: either forces ORS off
        # its fast preprocessed graph, and a cross-country route then takes ~60 s.
        "radiuses": [SNAP_RADIUS_M] * len(waypoints),
    }
    if alternatives > 1:
        body["alternative_routes"] = {"target_count": alternatives, "weight_factor": 1.6, "share_factor": 0.6}

    cache_key = "ors:dir:" + hashlib.sha1(json.dumps(body, sort_keys=True).encode()).hexdigest()
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    with _client() as client:
        response = _send(client.post, f"{DIRECTIONS_PATH}/{PROFILE}/geojson", json=body)
    _raise_for_ors_error(response)
    routes = [_parse_feature(feature) for feature in response.json().get("features", [])]
    cache.set(cache_key, routes, ROUTE_CACHE_SECONDS)
    return routes


def _parse_feature(feature: dict) -> RouteGeometry:
    coords = feature["geometry"]["coordinates"]
    props = feature["properties"]
    summary = props.get("summary", {})

    # Spread each step's duration over its coordinates in proportion to
    # distance, giving a travel-time offset at every coordinate. This keeps
    # the speed differences between roads (highway vs. city streets).
    seconds = [0.0] * len(coords)
    road_miles: dict[str, float] = defaultdict(float)
    for segment in props.get("segments", []):
        for step in segment.get("steps", []):
            start, end = step["way_points"]
            duration = float(step.get("duration", 0.0))
            name = (step.get("name") or "").strip()
            # A step name can list several roads ("I 85, US 29"): credit each one.
            for part in {p.strip() for p in (name or "").split(",")}:
                if part and part != "-":
                    road_miles[part] += float(step.get("distance", 0.0)) / METERS_PER_MILE
            lengths = [haversine_mi(coords[i], coords[i + 1]) for i in range(start, end)]
            total = sum(lengths)
            elapsed = seconds[start]
            for offset, length in enumerate(lengths, start=1):
                share = length / total if total else 1 / len(lengths)
                elapsed += duration * share
                seconds[start + offset] = elapsed

    # Coordinates not covered by any step (should not happen) inherit the last time.
    for index in range(1, len(seconds)):
        seconds[index] = max(seconds[index], seconds[index - 1])

    duration_s = float(summary.get("duration", seconds[-1]))
    if seconds[-1] > 0 and duration_s > 0:
        scale = duration_s / seconds[-1]
        seconds = [value * scale for value in seconds]

    return RouteGeometry(
        coords=coords,
        seconds=seconds,
        distance_mi=float(summary.get("distance", 0.0)) / METERS_PER_MILE,
        duration_s=duration_s,
        road_names=[name for name, _ in sorted(road_miles.items(), key=lambda item: -item[1])],
    )


def geocode(query: str, size: int = 6) -> list[dict]:
    """Address search, limited to North America (trucking use case)."""
    query = query.strip()
    if len(query) < 3:
        return []
    cache_key = "ors:geo:" + hashlib.sha1(f"{query.lower()}|{size}".encode()).hexdigest()
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    with _client() as client:
        response = _send(
            client.get,
            GEOCODE_PATH,
            params={"text": query, "size": size, "boundary.country": "US,CA,MX"},
        )
    _raise_for_ors_error(response)
    results = []
    for feature in response.json().get("features", []):
        lon, lat = feature["geometry"]["coordinates"]
        props = feature.get("properties", {})
        results.append(
            {
                "label": props.get("label") or props.get("name"),
                "name": props.get("name"),
                "region": props.get("region_a") or props.get("region"),
                "lon": lon,
                "lat": lat,
            }
        )
    cache.set(cache_key, results, GEOCODE_CACHE_SECONDS)
    return results
