"""Small geometry helpers. Coordinates are (lon, lat) pairs, as in GeoJSON."""

from __future__ import annotations

import itertools
import math
from bisect import bisect_left
from collections.abc import Sequence

Coord = Sequence[float]  # (lon, lat)

EARTH_RADIUS_MI = 3958.7613
METERS_PER_MILE = 1609.344


def haversine_mi(a: Coord, b: Coord) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


def cumulative_miles(coords: Sequence[Coord]) -> list[float]:
    """Distance from the first coordinate to each coordinate, in miles."""
    totals = [0.0]
    for previous, current in itertools.pairwise(coords):
        totals.append(totals[-1] + haversine_mi(previous, current))
    return totals


def locate(cumulative: Sequence[float], mile: float) -> tuple[int, float]:
    """Find the segment containing `mile`.

    Returns (i, t): the point lies between coordinate i and i + 1 at
    fraction t of that segment.
    """
    if mile <= 0:
        return 0, 0.0
    last = len(cumulative) - 1
    if mile >= cumulative[last]:
        return max(0, last - 1), 1.0
    index = bisect_left(cumulative, mile)
    start = index - 1
    span = cumulative[index] - cumulative[start]
    fraction = 0.0 if span == 0 else (mile - cumulative[start]) / span
    return start, fraction


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def point_at(coords: Sequence[Coord], cumulative: Sequence[float], mile: float) -> tuple[float, float]:
    index, t = locate(cumulative, mile)
    a, b = coords[index], coords[min(index + 1, len(coords) - 1)]
    return (lerp(a[0], b[0], t), lerp(a[1], b[1], t))


def bearing_deg(a: Coord, b: Coord) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def destination(origin: Coord, bearing: float, distance_mi: float) -> tuple[float, float]:
    """Point reached by travelling `distance_mi` from origin on a bearing."""
    lon1, lat1 = math.radians(origin[0]), math.radians(origin[1])
    angular = distance_mi / EARTH_RADIUS_MI
    theta = math.radians(bearing)
    lat2 = math.asin(math.sin(lat1) * math.cos(angular) + math.cos(lat1) * math.sin(angular) * math.cos(theta))
    lon2 = lon1 + math.atan2(
        math.sin(theta) * math.sin(angular) * math.cos(lat1),
        math.cos(angular) - math.sin(lat1) * math.sin(lat2),
    )
    return (round((math.degrees(lon2) + 540) % 360 - 180, 6), round(math.degrees(lat2), 6))


def resample(coords: Sequence[Coord], spacing_mi: float) -> list[tuple[float, float]]:
    """Points every `spacing_mi` along a line, always including both ends."""
    cumulative = cumulative_miles(coords)
    total = cumulative[-1]
    if total == 0:
        return [tuple(coords[0])]  # type: ignore[list-item]
    count = max(1, math.ceil(total / spacing_mi))
    return [point_at(coords, cumulative, total * i / count) for i in range(count + 1)]


def overlap_ratio(a: Sequence[Coord], b: Sequence[Coord], tolerance_mi: float = 0.6) -> float:
    """Share of line `a` (sampled every ~2 mi) that lies within tolerance of line `b`.

    Uses a coarse grid index over b's sampled points, so it stays fast for
    routes of thousands of miles.
    """
    samples_a = resample(a, 2.0)
    samples_b = resample(b, 0.5)
    cell = 0.05  # degrees, ~3.5 mi; larger than the tolerance
    grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for point in samples_b:
        grid.setdefault((int(point[0] // cell), int(point[1] // cell)), []).append(point)

    near = 0
    for point in samples_a:
        cx, cy = int(point[0] // cell), int(point[1] // cell)
        found = any(
            haversine_mi(point, other) <= tolerance_mi
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for other in grid.get((cx + dx, cy + dy), ())
        )
        near += found
    return near / len(samples_a)
