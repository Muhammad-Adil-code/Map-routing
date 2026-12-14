"""API-level tests: request validation, error mapping and response shape.

The planner service is replaced with a stub, so these run without network access.
"""

from datetime import UTC, datetime, timedelta

import pytest
from rest_framework.test import APIClient

from planner import views
from planner.services.ors import RoutingError


@pytest.fixture
def client():
    return APIClient()


def trip(**overrides):
    body = {
        "origin": {"lat": 32.78, "lon": -96.8},
        "destination": {"lat": 29.76, "lon": -95.37},
        "departure": (datetime.now(UTC) + timedelta(hours=2)).isoformat(),
        "load_lb": 35_000,
        "interval_mi": 50,
    }
    body.update(overrides)
    return body


def test_health(client):
    assert client.get("/api/health/").json() == {"status": "ok"}


@pytest.mark.parametrize(
    "overrides",
    [
        {"load_lb": -1},
        {"load_lb": 80_001},
        {"interval_mi": 4},
        {"interval_mi": 101},
        {"departure": (datetime.now(UTC) - timedelta(days=1)).isoformat()},
        {"departure": (datetime.now(UTC) + timedelta(days=8)).isoformat()},
        {"destination": {"lat": 32.78, "lon": -96.8}},
        {"origin": {"lat": 120, "lon": 0}},
    ],
)
def test_plan_rejects_invalid_input(client, monkeypatch, overrides):
    monkeypatch.setattr(views.planner, "plan", lambda _trip: pytest.fail("planner must not run"))
    response = client.post("/api/plan/", trip(**overrides), format="json")
    assert response.status_code == 400


def test_plan_accepts_preset_and_custom_intervals(client, monkeypatch):
    seen = []
    monkeypatch.setattr(views.planner, "plan", lambda t: seen.append(t.interval_mi) or {"routes": []})
    for interval in (10, 25, 50, 37):
        assert client.post("/api/plan/", trip(interval_mi=interval), format="json").status_code == 200
    assert seen == [10, 25, 50, 37]


def test_upstream_failure_is_returned_as_json_error(client, monkeypatch):
    def boom(_trip):
        raise RoutingError("Weather service is busy", status=503)

    monkeypatch.setattr(views.planner, "plan", boom)
    response = client.post("/api/plan/", trip(), format="json")
    assert response.status_code == 503
    assert response.json() == {"detail": "Weather service is busy"}


def test_heatmap_uses_the_same_validation(client, monkeypatch):
    monkeypatch.setattr(views.planner, "heatmap", lambda _trip: {"cells": []})
    assert client.post("/api/heatmap/", trip(), format="json").status_code == 200
    assert client.post("/api/heatmap/", trip(load_lb=-5), format="json").status_code == 400


def test_geocode_passes_the_query(client, monkeypatch):
    monkeypatch.setattr(views.ors, "geocode", lambda q: [{"label": q}])
    assert client.get("/api/geocode/?q=Dallas").json() == {"results": [{"label": "Dallas"}]}
