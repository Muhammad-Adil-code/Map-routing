"""Produce up to three distinct truck routes between two points.

ORS's built-in alternative routes only work for trips up to ~100 km
(server limit) and can be slow, so this module also creates alternatives
itself: it pushes the route through a via point offset to either side of
the fastest route's midpoint (and its one-third / two-thirds points if
needed). Candidates that mostly overlap an already accepted route are
dropped, so the user always sees genuinely different corridors.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout

from django.core.cache import cache

from . import geo
from .ors import ROUTE_CACHE_SECONDS, RouteGeometry, RoutingError, directions

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3
MAX_SHARED_RATIO = 0.8  # reject a candidate that shares >80% of its length
MAX_DETOUR_FACTOR = 1.6  # reject candidates much slower than the fastest route
VIA_POSITIONS = (0.5, 0.35, 0.65)
NATIVE_ALTERNATIVES_MAX_MI = 55  # straight-line; ORS refuses alternatives past ~100 km of route
NATIVE_BUDGET_S = 4.0


SPUR_MIN_MI = 1.5  # an out-and-back shorter than this is a normal interchange loop
SPUR_CELL_DEG = 0.002  # ~0.14 mi: catches U-turns across a divided highway


def trim_spurs(route: RouteGeometry) -> RouteGeometry:
    """Remove out-and-back spurs that a via point can cause.

    ORS reaches an off-road via point by driving to the nearest road and
    turning back. Wherever the route returns to a spot it passed more than
    SPUR_MIN_MI earlier, the loop in between is cut out, and its distance and
    time are taken off the route.
    """
    coords, seconds = route.coords, route.seconds
    miles = geo.cumulative_miles(coords)
    keep: list[int] = []  # indices of the coordinates kept so far
    seen: dict[tuple[int, int], int] = {}  # grid cell -> position in `keep`

    def cell(index: int) -> tuple[int, int]:
        lon, lat = coords[index]
        return round(lon / SPUR_CELL_DEG), round(lat / SPUR_CELL_DEG)

    for index in range(len(coords)):
        cx, cy = cell(index)
        match = None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                position = seen.get((cx + dx, cy + dy))
                if position is None or position >= len(keep):
                    continue
                kx, ky = cell(keep[position])
                if abs(kx - cx) > 1 or abs(ky - cy) > 1:
                    continue  # stale entry from a loop that was already cut
                if match is None or position < match:
                    match = position
        if match is not None and miles[index] - miles[keep[match]] > SPUR_MIN_MI:
            del keep[match + 1 :]  # drop the loop; this point rejoins the route here
            keep[match] = index
        else:
            keep.append(index)
        seen[(cx, cy)] = len(keep) - 1

    if len(keep) == len(coords):
        return route

    new_coords = [coords[i] for i in keep]
    new_seconds = [0.0]
    for a, b in itertools.pairwise(keep):
        new_seconds.append(new_seconds[-1] + (seconds[b] - seconds[a] if b == a + 1 else 0.0))
    removed_mi = miles[-1] - geo.cumulative_miles(new_coords)[-1]
    logger.info("Trimmed %.1f mi of out-and-back spur from a detour route.", removed_mi)
    return RouteGeometry(
        coords=new_coords,
        seconds=new_seconds,
        distance_mi=max(0.0, route.distance_mi - removed_mi),
        duration_s=new_seconds[-1],
        road_names=route.road_names,
    )


def _distinct(candidate: RouteGeometry, accepted: list[RouteGeometry]) -> bool:
    return all(geo.overlap_ratio(candidate.coords, route.coords) <= MAX_SHARED_RATIO for route in accepted)


def _detour_waypoints(base: RouteGeometry, origin: list[float], dest: list[float]) -> list[list[list[float]]]:
    """Via-point waypoint lists, best candidates first."""
    cumulative = geo.cumulative_miles(base.coords)
    total = cumulative[-1]
    offset_mi = min(80.0, max(8.0, total * 0.12))
    candidates = []
    for position in VIA_POSITIONS:
        mile = total * position
        here = geo.point_at(base.coords, cumulative, mile)
        ahead = geo.point_at(base.coords, cumulative, min(total, mile + max(1.0, total * 0.02)))
        heading = geo.bearing_deg(here, ahead)
        for side in (90, -90):
            via = geo.destination(here, heading + side, offset_mi)
            candidates.append([origin, list(via), dest])
    return candidates


def find_routes(origin: list[float], dest: list[float]) -> list[RouteGeometry]:
    """Return 1-3 distinct routes, fastest first.

    The result is cached, so the plan and heatmap requests for one trip
    always describe exactly the same routes.
    """
    key = "routes:" + hashlib.sha1(json.dumps([origin, dest]).encode()).hexdigest()
    cached = cache.get(key)
    if cached is not None:
        return cached
    routes = _find_routes(origin, dest)
    cache.set(key, routes, ROUTE_CACHE_SECONDS)
    return routes


def _find_routes(origin: list[float], dest: list[float]) -> list[RouteGeometry]:
    pool = ThreadPoolExecutor(max_workers=3)
    try:
        started = time.monotonic()
        # ORS's own alternatives are the best option on short trips, but it can be
        # slow to compute them, so they run alongside the fast detour method below
        # and are used only if they arrive within the budget.
        native = None
        if geo.haversine_mi(origin, dest) <= NATIVE_ALTERNATIVES_MAX_MI:
            native = pool.submit(directions, [origin, dest], TARGET_ROUTES)

        base = directions([origin, dest])
        if not base:
            raise RoutingError("No truck route found between these locations.", status=404)
        detoured = _with_detours(base[0], origin, dest, pool)

        if native is not None:
            try:
                remaining = max(0.0, NATIVE_BUDGET_S - (time.monotonic() - started))
                routes = native.result(timeout=remaining)
                accepted = _distinct_set(sorted(routes, key=lambda r: r.duration_s))
                if len(accepted) >= len(detoured):
                    return accepted[:TARGET_ROUTES]
            except (FutureTimeout, RoutingError) as error:
                logger.info("Native alternatives not used (%s); using detours.", str(error) or "over time budget")
        return detoured
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def _distinct_set(routes: list[RouteGeometry]) -> list[RouteGeometry]:
    accepted: list[RouteGeometry] = []
    for route in routes:
        if _distinct(route, accepted):
            accepted.append(route)
    return accepted


def _with_detours(
    fastest: RouteGeometry, origin: list[float], dest: list[float], pool: ThreadPoolExecutor
) -> list[RouteGeometry]:
    accepted = [fastest]

    def attempt(waypoints: list[list[float]]) -> RouteGeometry | None:
        try:
            found = directions(waypoints)
        except RoutingError as error:
            logger.info("Detour via %s failed: %s", waypoints[1], error)
            return None
        return trim_spurs(found[0]) if found else None

    # Two detour requests at a time keeps us well under ORS's rate limit.
    waypoint_sets = _detour_waypoints(fastest, origin, dest)
    for first in range(0, len(waypoint_sets), 2):
        for candidate in pool.map(attempt, waypoint_sets[first : first + 2]):
            if candidate is None or candidate.duration_s > fastest.duration_s * MAX_DETOUR_FACTOR:
                continue
            if _distinct(candidate, accepted):
                accepted.append(candidate)
        if len(accepted) >= TARGET_ROUTES:
            break

    return sorted(accepted[:TARGET_ROUTES], key=lambda route: route.duration_s)
