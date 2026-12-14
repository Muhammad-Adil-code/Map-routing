import itertools

import pytest

from planner.services import geo
from planner.services.analysis import Checkpoint, place_checkpoints, summarize
from planner.services.ors import RouteGeometry
from planner.services.recommend import Candidate, rank
from planner.services.risk import RiskAssessment, RiskLevel, Weather, assess, continuous_score

L, M, H, S, NT = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


def w(wind=0.0, rain=0.0, snow=0.0):
    return Weather(wind_mph=wind, rain_in_hr=rain, snow_in_hr=snow)


# --- Risk table -------------------------------------------------------------


@pytest.mark.parametrize(
    "wind, expected",
    [(0, L), (24.9, L), (25, M), (34.9, M), (35, H), (44.9, H), (45, S), (54.9, S), (55, NT), (80, NT)],
)
def test_wind_bands_light_load(wind, expected):
    assert assess(w(wind=wind), load_lb=10_000).level == expected


@pytest.mark.parametrize(
    "rain, expected",
    [(0.09, L), (0.10, M), (0.24, M), (0.25, H), (0.49, H), (0.50, S), (1.00, S), (1.01, NT)],
)
def test_rain_bands(rain, expected):
    assert assess(w(rain=rain), load_lb=0).level == expected


@pytest.mark.parametrize(
    "snow, expected",
    [(0.4, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.1, NT)],
)
def test_snow_bands(snow, expected):
    assert assess(w(snow=snow), load_lb=0).level == expected


def test_worst_condition_wins():
    result = assess(w(wind=30, rain=0.3, snow=2.5), load_lb=0)
    assert (result.wind, result.rain, result.snow, result.level) == (M, H, S, S)


# --- Load rules -------------------------------------------------------------


@pytest.mark.parametrize(
    "wind, load, expected",
    [
        (55, 0, NT),  # >= 55 mph is No Travel for any load
        (50, 30_000, S),  # exactly 30,000 lb is not "> 30,000"
        (50, 30_001, NT),
        (45, 35_000, NT),
        (40, 40_000, H),  # exactly 40,000 lb is not "> 40,000"
        (40, 40_001, S),
        (35, 79_000, S),
        (30, 79_000, M),  # Moderate wind is not affected by load
    ],
)
def test_load_rules(wind, load, expected):
    result = assess(w(wind=wind), load_lb=load)
    assert result.level == expected
    if expected != assess(w(wind=wind), load_lb=0).level:
        assert any("load" in reason for reason in result.reasons)


def test_continuous_score_matches_bands_and_load_rules():
    assert continuous_score(w(wind=25), 0) == pytest.approx(1.0)
    assert continuous_score(w(wind=40), 0) == pytest.approx(2.5)
    assert continuous_score(w(wind=40), 45_000) == pytest.approx(3.0)
    assert continuous_score(w(wind=50), 35_000) == pytest.approx(4.0)
    assert continuous_score(w(rain=5), 0) == 4.0


# --- Checkpoints and route totals -------------------------------------------


def straight_route(miles: float, mph: float = 60) -> RouteGeometry:
    """A due-north route of `miles`, with a coordinate every mile."""
    count = int(miles) + 1
    coords = [list(geo.destination((-100.0, 35.0), 0, i * miles / (count - 1))) for i in range(count)]
    seconds = [i * miles / (count - 1) / mph * 3600 for i in range(count)]
    return RouteGeometry(coords, seconds, distance_mi=miles, duration_s=miles / mph * 3600, road_names=["I-35"])


@pytest.mark.parametrize("interval", [5, 10, 25, 37, 50, 100])
def test_checkpoints_every_interval_including_ends(interval):
    checkpoints = place_checkpoints(straight_route(120), interval)
    miles = [c.mile for c in checkpoints]
    assert miles[0] == 0
    assert miles[-1] == pytest.approx(120, abs=0.2)
    assert all(b - a == pytest.approx(interval, abs=0.2) for a, b in itertools.pairwise(miles[:-1]))
    assert miles[-1] - miles[-2] <= interval + 0.2


def test_checkpoint_eta_follows_travel_time():
    checkpoints = place_checkpoints(straight_route(100, mph=50), 25)
    assert [round(c.offset_s / 3600, 2) for c in checkpoints] == [0, 0.5, 1.0, 1.5, 2.0]


def cp(mile, level):
    return Checkpoint(mile=mile, lon=0, lat=0, offset_s=0, risk=RiskAssessment(level, L, L, L))


def test_stretch_takes_worse_endpoint_level():
    risk = summarize([cp(0, L), cp(25, H), cp(50, L), cp(60, L)])
    assert risk.miles(H) == 50
    assert risk.miles(L) == 10
    assert risk.worst == H
    assert risk.average == pytest.approx(2 * 50 / 60, abs=1e-3)


# --- Recommendation ---------------------------------------------------------


def candidate(cid, duration, **miles):
    risk = summarize([cp(0, L), cp(1, L)])
    risk.miles_by_level = {level: miles.get(level.key, 0.0) for level in RiskLevel}
    risk.average = miles.get("average", 0.0)
    return Candidate(cid, risk, duration)


def test_fewest_severe_miles_beats_speed():
    ordered, reason = rank([candidate("fast", 3600, severe=10), candidate("slow", 7200, high=200)])
    assert ordered[0].id == "slow"
    assert "Severe" in reason


def test_high_miles_then_average_then_time():
    ordered, _ = rank(
        [
            candidate("a", 100, high=20, average=0.1),
            candidate("b", 300, high=10, average=0.9),
            candidate("c", 200, high=10, average=0.5),
            candidate("d", 150, high=10, average=0.5),
        ]
    )
    assert [c.id for c in ordered] == ["d", "c", "b", "a"]


def test_no_travel_ranks_worst_even_without_severe():
    ordered, reason = rank([candidate("nt", 100, no_travel=5), candidate("ok", 200, severe=50)])
    assert ordered[0].id == "ok"
    assert "No Travel" in reason


# --- Geometry ---------------------------------------------------------------


def test_overlap_ratio_identical_and_disjoint():
    route = straight_route(50).coords
    shifted = [[lon + 1.0, lat] for lon, lat in route]  # ~56 mi east
    assert geo.overlap_ratio(route, route) == 1.0
    assert geo.overlap_ratio(route, shifted) == 0.0


# --- Detour spurs -------------------------------------------------------------


def _route_from(points: list[tuple[float, float]], mph: float = 60) -> RouteGeometry:
    miles = geo.cumulative_miles([list(p) for p in points])
    seconds = [m / mph * 3600 for m in miles]
    return RouteGeometry(
        [list(p) for p in points], seconds, distance_mi=miles[-1], duration_s=seconds[-1], road_names=[]
    )


def _walk(start, bearing, miles, step=0.25):
    return [geo.destination(start, bearing, i * step) for i in range(1, int(miles / step) + 1)]


def test_trim_spurs_removes_out_and_back_via_point_detour():
    from planner.services.alternatives import trim_spurs

    start = (-100.0, 35.0)
    north = [start, *_walk(start, 0, 20)]
    junction = north[-1]
    out = _walk(junction, 90, 5)  # drive 5 mi east to the via point...
    across = geo.destination(out[-1], 0, 0.05)  # ...cross to the other carriageway...
    back = _walk(across, 270, 5)  # ...and come back
    rejoin = back[-1]
    onward = _walk(rejoin, 0, 20)
    route = _route_from(north + out + [across] + back + onward)
    assert route.distance_mi == pytest.approx(50.05, abs=0.3)

    trimmed = trim_spurs(route)
    assert trimmed.distance_mi == pytest.approx(40, abs=0.5)
    assert trimmed.duration_s == pytest.approx(40 * 60, abs=60)
    assert trimmed.seconds == sorted(trimmed.seconds)
    assert len(trimmed.coords) == len(trimmed.seconds)


def test_trim_spurs_leaves_normal_routes_alone():
    from planner.services.alternatives import trim_spurs

    route = straight_route(120)
    assert trim_spurs(route) is route
