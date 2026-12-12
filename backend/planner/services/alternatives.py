"""Produce up to three distinct truck routes between two points.

ORS's built-in alternative routes only work for trips up to ~100 km
(server limit), so for longer trips this module creates alternatives
itself: it pushes the route through a via point offset to either side of
the fastest route's midpoint (and its one-third / two-thirds points if
needed). Candidates that mostly overlap an already accepted route are
dropped, so the user always sees genuinely different corridors.
"""

from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor

from . import geo
from .ors import RouteGeometry, RoutingError, directions

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3
MAX_SHARED_RATIO = 0.8  # reject a candidate that shares >80% of its length
MAX_DETOUR_FACTOR = 1.6  # reject candidates much slower than the fastest route
VIA_POSITIONS = (0.5, 0.35, 0.65)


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
    """Return 1-3 distinct routes, fastest first."""
    try:
        routes = directions([origin, dest], alternatives=TARGET_ROUTES)
    except RoutingError as error:
        # Long trips exceed ORS's alternative-route limit: fall back to one route.
        logger.info("Native alternatives unavailable (%s); computing detours.", error)
        routes = directions([origin, dest])

    if not routes:
        raise RoutingError("No truck route found between these locations.", status=404)

    routes.sort(key=lambda route: route.duration_s)
    accepted: list[RouteGeometry] = []
    for route in routes:
        if _distinct(route, accepted):
            accepted.append(route)
    if len(accepted) >= TARGET_ROUTES:
        return accepted[:TARGET_ROUTES]

    fastest = accepted[0]
    waypoint_sets = _detour_waypoints(fastest, origin, dest)

    def attempt(waypoints: list[list[float]]) -> RouteGeometry | None:
        try:
            found = directions(waypoints)
        except RoutingError as error:
            logger.info("Detour via %s failed: %s", waypoints[1], error)
            return None
        return found[0] if found else None

    # Two parallel requests at a time keeps us well under ORS's rate limit.
    with ThreadPoolExecutor(max_workers=2) as pool:
        for candidate in pool.map(attempt, waypoint_sets):
            if candidate is None:
                continue
            if candidate.duration_s > fastest.duration_s * MAX_DETOUR_FACTOR:
                continue
            if _distinct(candidate, accepted):
                accepted.append(candidate)
            if len(accepted) >= TARGET_ROUTES:
                break

    return sorted(accepted, key=lambda route: route.duration_s)
