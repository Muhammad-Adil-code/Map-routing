"""Checkpoints along a route, the risk at each one, and the route's risk totals."""

from __future__ import annotations

import itertools
from collections.abc import Callable
from dataclasses import dataclass, field

from . import geo
from .ors import RouteGeometry
from .risk import RiskAssessment, RiskLevel, Weather, assess

PRESET_INTERVALS_MI = (10, 25, 50)  # the brief's options, shown as quick picks
MIN_INTERVAL_MI, MAX_INTERVAL_MI = 5, 100  # custom spacing allowed in between


@dataclass
class Checkpoint:
    mile: float
    lon: float
    lat: float
    offset_s: float  # travel time from departure
    weather: Weather | None = None
    risk: RiskAssessment | None = None


@dataclass
class RouteRisk:
    miles_by_level: dict[RiskLevel, float] = field(default_factory=dict)
    average: float = 0.0  # distance-weighted mean of level scores (0-4)
    worst: RiskLevel = RiskLevel.LOW

    def miles(self, level: RiskLevel) -> float:
        return self.miles_by_level.get(level, 0.0)


def place_checkpoints(route: RouteGeometry, interval_mi: float) -> list[Checkpoint]:
    """Checkpoints at mile 0, every `interval_mi`, and at the destination.

    Miles are measured with ORS's road distance; haversine distances along
    the polyline are scaled to match it so mile markers agree with the
    route summary.
    """
    cumulative = geo.cumulative_miles(route.coords)
    polyline_total = cumulative[-1] or 1.0
    scale = (route.distance_mi or polyline_total) / polyline_total
    road_total = polyline_total * scale

    marks: list[float] = []
    mile = 0.0
    while mile < road_total - 0.5:  # skip a stub checkpoint right before the end
        marks.append(mile)
        mile += interval_mi
    marks.append(road_total)

    checkpoints = []
    for road_mile in marks:
        index, t = geo.locate(cumulative, road_mile / scale)
        nxt = min(index + 1, len(route.coords) - 1)
        a, b = route.coords[index], route.coords[nxt]
        checkpoints.append(
            Checkpoint(
                mile=round(road_mile, 1),
                lon=round(geo.lerp(a[0], b[0], t), 5),
                lat=round(geo.lerp(a[1], b[1], t), 5),
                offset_s=geo.lerp(route.seconds[index], route.seconds[nxt], t),
            )
        )
    return checkpoints


def assess_checkpoints(
    checkpoints: list[Checkpoint],
    weather_at: Callable[[int, float], Weather],
    departure_epoch: float,
    load_lb: float,
) -> None:
    """Attach weather at each checkpoint's ETA and its risk assessment.

    weather_at(index, unix_time) returns the forecast for checkpoint `index`.
    """
    for index, checkpoint in enumerate(checkpoints):
        checkpoint.weather = weather_at(index, departure_epoch + checkpoint.offset_s)
        checkpoint.risk = assess(checkpoint.weather, load_lb)


def summarize(checkpoints: list[Checkpoint]) -> RouteRisk:
    """Miles at each risk level, plus the average and worst level.

    Each stretch between two consecutive checkpoints takes the worse of its
    two end levels. Weather is only known at the checkpoints, and for a
    safety decision it is better to overstate a stretch than to understate it.
    """
    result = RouteRisk(miles_by_level={level: 0.0 for level in RiskLevel})
    total = 0.0
    weighted = 0.0
    for start, end in itertools.pairwise(checkpoints):
        assert start.risk and end.risk
        length = end.mile - start.mile
        level = max(start.risk.level, end.risk.level)
        result.miles_by_level[level] += length
        total += length
        weighted += length * int(level)

    levels = [checkpoint.risk.level for checkpoint in checkpoints if checkpoint.risk]
    result.worst = max(levels, default=RiskLevel.LOW)
    result.average = weighted / total if total else float(result.worst)
    result.miles_by_level = {level: round(miles, 1) for level, miles in result.miles_by_level.items()}
    result.average = round(result.average, 3)
    return result
