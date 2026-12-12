"""Weather risk classification from the assessment's risk and load rules.

Threshold table (per checkpoint):

    Condition  Low        Moderate    High        Severe      No Travel
    Wind       <25 mph    25-34       35-44       45-54       >=55 mph
    Rain       <0.10 in/h 0.10-0.25   0.25-0.50   0.50-1.00   >1.00
    Snow       <0.5 in/h  0.5-1.0     1.0-2.0     2.0-3.0     >3.0

The ranges share their edges (e.g. 0.25 is in both Moderate and High), so
each band is read as lower-inclusive: a value equal to a boundary falls in
the higher band. The one exception is the top of the Severe band for rain
and snow, where the table says No Travel starts *above* 1.00 / 3.00, so
exactly 1.00 in/h rain or 3.00 in/h snow is still Severe. Wind is a
continuous mph value, so "25-34" means [25, 35).

Load rules raise the wind level for heavy trucks:
    >=55 mph                    -> No Travel for any load (already in table)
    45-54 mph and >30,000 lb    -> No Travel
    35-44 mph and >40,000 lb    -> Severe

A checkpoint's level is the worst level across wind, rain and snow.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return {
            RiskLevel.LOW: "Low",
            RiskLevel.MODERATE: "Moderate",
            RiskLevel.HIGH: "High",
            RiskLevel.SEVERE: "Severe",
            RiskLevel.NO_TRAVEL: "No Travel",
        }[self]

    @property
    def key(self) -> str:
        return self.name.lower()


# Lower bounds of Moderate, High, Severe and No Travel for each condition.
WIND_BOUNDS_MPH = (25.0, 35.0, 45.0, 55.0)
RAIN_BOUNDS_IN_HR = (0.10, 0.25, 0.50, 1.00)
SNOW_BOUNDS_IN_HR = (0.5, 1.0, 2.0, 3.0)

HEAVY_LOAD_NO_TRAVEL_LB = 30_000  # with 45-54 mph wind
HEAVY_LOAD_SEVERE_LB = 40_000  # with 35-44 mph wind


@dataclass(frozen=True)
class Weather:
    """Hourly conditions at one place and time, in the table's units."""

    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float
    gust_mph: float | None = None
    wind_dir_deg: float | None = None
    temperature_f: float | None = None
    weather_code: int | None = None
    cloud_pct: float | None = None


@dataclass
class RiskAssessment:
    level: RiskLevel
    wind: RiskLevel
    rain: RiskLevel
    snow: RiskLevel
    reasons: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "level": self.level.key,
            "label": self.level.label,
            "score": int(self.level),
            "by_condition": {
                "wind": self.wind.key,
                "rain": self.rain.key,
                "snow": self.snow.key,
            },
            "reasons": self.reasons,
        }


def _band(value: float, bounds: tuple[float, float, float, float], top_exclusive: bool) -> RiskLevel:
    """Map a value onto Low..No Travel using lower-inclusive bands.

    With top_exclusive, the No Travel bound itself still counts as Severe
    (the table's "> 1.00" / "> 3.0").
    """
    moderate, high, severe, no_travel = bounds
    if value > no_travel or (value == no_travel and not top_exclusive):
        return RiskLevel.NO_TRAVEL
    if value >= severe:
        return RiskLevel.SEVERE
    if value >= high:
        return RiskLevel.HIGH
    if value >= moderate:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_wind(wind_mph: float, load_lb: float) -> tuple[RiskLevel, str | None]:
    level = _band(wind_mph, WIND_BOUNDS_MPH, top_exclusive=False)
    if level == RiskLevel.SEVERE and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        return RiskLevel.NO_TRAVEL, (
            f"Wind {wind_mph:.0f} mph with a load over {HEAVY_LOAD_NO_TRAVEL_LB:,} lb"
        )
    if level == RiskLevel.HIGH and load_lb > HEAVY_LOAD_SEVERE_LB:
        return RiskLevel.SEVERE, f"Wind {wind_mph:.0f} mph with a load over {HEAVY_LOAD_SEVERE_LB:,} lb"
    return level, None


def assess(weather: Weather, load_lb: float) -> RiskAssessment:
    wind, load_reason = classify_wind(weather.wind_mph, load_lb)
    rain = _band(weather.rain_in_hr, RAIN_BOUNDS_IN_HR, top_exclusive=True)
    snow = _band(weather.snow_in_hr, SNOW_BOUNDS_IN_HR, top_exclusive=True)

    reasons: list[str] = []
    if load_reason:
        reasons.append(load_reason)
    elif wind > RiskLevel.LOW:
        reasons.append(f"Wind {weather.wind_mph:.0f} mph")
    if rain > RiskLevel.LOW:
        reasons.append(f"Rain {weather.rain_in_hr:.2f} in/hr")
    if snow > RiskLevel.LOW:
        reasons.append(f"Snow {weather.snow_in_hr:.2f} in/hr")

    return RiskAssessment(level=max(wind, rain, snow), wind=wind, rain=rain, snow=snow, reasons=reasons)


def _continuous(value: float, bounds: tuple[float, float, float, float]) -> float:
    """Piecewise-linear 0..4 score that agrees with the bands at their edges.

    Used only for the heatmap so the colour ramps smoothly between levels;
    every decision (checkpoints, miles per level, recommendation) uses the
    discrete levels from assess().
    """
    edges = (0.0, *bounds)
    for index in range(len(edges) - 1):
        low, high = edges[index], edges[index + 1]
        if value < high:
            return index + (value - low) / (high - low)
    return 4.0


def continuous_score(weather: Weather, load_lb: float) -> float:
    wind_score = _continuous(weather.wind_mph, WIND_BOUNDS_MPH)
    # Apply the load rules so the heatmap matches the discrete classification.
    if 3.0 <= wind_score < 4.0 and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        wind_score = 4.0
    elif 2.0 <= wind_score < 3.0 and load_lb > HEAVY_LOAD_SEVERE_LB:
        wind_score = max(wind_score, 3.0)
    rain_score = _continuous(weather.rain_in_hr, RAIN_BOUNDS_IN_HR)
    snow_score = _continuous(weather.snow_in_hr, SNOW_BOUNDS_IN_HR)
    return round(min(4.0, max(wind_score, rain_score, snow_score)), 2)
