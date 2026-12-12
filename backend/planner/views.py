import logging

from rest_framework.decorators import api_view, throttle_classes
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import exception_handler as drf_exception_handler

from .serializers import TripSerializer
from .services import ors, planner
from .services.ors import RoutingError

logger = logging.getLogger(__name__)


class PlanThrottle(AnonRateThrottle):
    """Tighter per-IP limit for endpoints that call ORS and Open-Meteo."""

    scope = "plan"


def exception_handler(exc, context):
    """Return upstream service failures as JSON errors with a useful status."""
    if isinstance(exc, RoutingError):
        logger.warning("Upstream error: %s", exc)
        return Response({"detail": str(exc)}, status=exc.status)
    return drf_exception_handler(exc, context)


@api_view(["GET"])
def health(request):
    return Response({"status": "ok"})


@api_view(["GET"])
def geocode(request):
    return Response({"results": ors.geocode(request.query_params.get("q", ""))})


@api_view(["POST"])
@throttle_classes([PlanThrottle])
def plan(request):
    serializer = TripSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    return Response(planner.plan(serializer.to_trip()))


@api_view(["POST"])
@throttle_classes([PlanThrottle])
def heatmap(request):
    serializer = TripSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    return Response(planner.heatmap(serializer.to_trip()))
