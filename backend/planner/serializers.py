from datetime import datetime, timedelta, timezone

from rest_framework import serializers

from .services.analysis import MAX_INTERVAL_MI, MIN_INTERVAL_MI
from .services.planner import TripRequest

MAX_DEPARTURE_AHEAD = timedelta(days=7)  # keeps ETA + 48 h inside the 16-day forecast
MAX_LOAD_LB = 80_000  # US federal gross weight limit


class PointSerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)
    label = serializers.CharField(required=False, allow_blank=True, max_length=200)


class TripSerializer(serializers.Serializer):
    origin = PointSerializer()
    destination = PointSerializer()
    departure = serializers.DateTimeField()
    load_lb = serializers.FloatField(min_value=0, max_value=MAX_LOAD_LB)
    interval_mi = serializers.IntegerField(min_value=MIN_INTERVAL_MI, max_value=MAX_INTERVAL_MI, default=25)

    def validate_departure(self, value: datetime) -> datetime:
        now = datetime.now(timezone.utc)
        if value < now - timedelta(hours=1):
            raise serializers.ValidationError("Departure must be now or in the future.")
        if value > now + MAX_DEPARTURE_AHEAD:
            raise serializers.ValidationError("Departure must be within the next 7 days (forecast range).")
        return value

    def validate(self, attrs):
        origin, destination = attrs["origin"], attrs["destination"]
        if abs(origin["lat"] - destination["lat"]) < 1e-4 and abs(origin["lon"] - destination["lon"]) < 1e-4:
            raise serializers.ValidationError("Origin and destination must be different places.")
        return attrs

    def to_trip(self) -> TripRequest:
        data = self.validated_data
        return TripRequest(
            origin=(data["origin"]["lon"], data["origin"]["lat"]),
            destination=(data["destination"]["lon"], data["destination"]["lat"]),
            departure=data["departure"],
            load_lb=data["load_lb"],
            interval_mi=int(data["interval_mi"]),
        )
