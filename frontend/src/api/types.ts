// Shapes returned by the Django API (backend/planner/services/planner.py).

export type RiskKey = "low" | "moderate" | "high" | "severe" | "no_travel";

export interface Place {
  label: string;
  lat: number;
  lon: number;
}

export interface TripInput {
  origin: Place;
  destination: Place;
  departure: string; // ISO with offset
  load_lb: number;
  interval_mi: number; // 10 / 25 / 50 presets, or custom 5–100
}

export interface CheckpointWeather {
  wind_mph: number;
  gust_mph: number;
  wind_dir_deg: number | null;
  rain_in_hr: number;
  snow_in_hr: number;
  temperature_f: number | null;
  weather_code: number | null;
  cloud_pct: number | null;
}

export interface Checkpoint {
  mile: number;
  lon: number;
  lat: number;
  eta: string;
  offset_s: number;
  weather: CheckpointWeather;
  risk: {
    level: RiskKey;
    label: string;
    score: number;
    by_condition: { wind: RiskKey; rain: RiskKey; snow: RiskKey };
    reasons: string[];
  };
}

export interface Route {
  id: string;
  rank: number;
  recommended: boolean;
  summary: string;
  roads: string[];
  distance_mi: number;
  duration_s: number;
  arrival: string;
  risk: { worst: RiskKey; average: number; miles: Record<RiskKey, number> };
  geometry: GeoJSON.LineString;
  timeline_s: number[];
  checkpoints: Checkpoint[];
}

export interface Plan {
  departure: string;
  load_lb: number;
  interval_mi: number;
  recommended_id: string;
  recommendation: string;
  routes: Route[];
}

export interface HeatCell {
  lon: number;
  lat: number;
  risk: number[];
  wind: number[];
  wind_dir: number[];
  rain: number[];
  snow: number[];
  temp: number[];
  cloud: number[];
}

export interface Heatmap {
  start: string;
  hours: number;
  cells: HeatCell[];
}
