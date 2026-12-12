"""Pick the best route using the assessment's priority order.

    0. Fewest No Travel miles (any No Travel stretch makes a route unsafe;
       the brief ranks Severe first, so No Travel goes ahead of it)
    1. Fewest Severe miles
    2. Fewest High miles
    3. Lowest average risk
    4. Shortest travel time

The comparison is lexicographic: a later rule only breaks ties left by the
earlier ones. Mile totals are rounded to 0.1 mi and the average to 0.01, so
noise from floating-point sums never decides the result.
"""

from __future__ import annotations

from dataclasses import dataclass

from .analysis import RouteRisk
from .risk import RiskLevel


@dataclass
class Candidate:
    id: str
    risk: RouteRisk
    duration_s: float


def sort_key(candidate: Candidate) -> tuple[float, float, float, float, float]:
    risk = candidate.risk
    return (
        round(risk.miles(RiskLevel.NO_TRAVEL), 1),
        round(risk.miles(RiskLevel.SEVERE), 1),
        round(risk.miles(RiskLevel.HIGH), 1),
        round(risk.average, 2),
        candidate.duration_s,
    )


def _hours(seconds: float) -> str:
    minutes = round(seconds / 60)
    return f"{minutes // 60} h {minutes % 60:02d} min"


def _decider(best: Candidate, other: Candidate) -> str:
    """Why `best` ranks ahead of `other`, by the first rule that differs."""
    a, b = sort_key(best), sort_key(other)
    if a[0] != b[0]:
        return f"{b[0] - a[0]:.0f} fewer No Travel miles"
    if a[1] != b[1]:
        return f"{b[1] - a[1]:.0f} fewer Severe miles"
    if a[2] != b[2]:
        return f"{b[2] - a[2]:.0f} fewer High-risk miles"
    if a[3] != b[3]:
        return f"lower average risk ({a[3]:.2f} vs {b[3]:.2f})"
    if a[4] != b[4]:
        return f"{_hours(b[4] - a[4])} faster with equal weather risk"
    return "identical risk and travel time"


def rank(candidates: list[Candidate]) -> tuple[list[Candidate], str]:
    """Candidates best first, plus a one-line explanation for the top pick."""
    ordered = sorted(candidates, key=sort_key)
    best = ordered[0]
    if len(ordered) == 1:
        reason = "Only one distinct truck route was found."
    else:
        runner_up = ordered[1]
        reason = f"Recommended over the next-best route: {_decider(best, runner_up)}."
    if best.risk.miles(RiskLevel.NO_TRAVEL) > 0:
        reason = "Every route crosses No Travel conditions; this one has the least exposure. " + reason
    return ordered, reason
