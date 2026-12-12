// Pure builders that turn API data into GeoJSON for the map.
import type { Heatmap, Plan, RiskKey, Route } from "../api/types";
import { RISK_ORDER } from "../lib/format";

type FC = GeoJSON.FeatureCollection;
type Position = GeoJSON.Position;

export type Metric = "risk" | "wind" | "rain" | "snow" | "temp" | "cloud";

export function routesFC(plan: Plan): FC {
  return {
    type: "FeatureCollection",
    features: plan.routes.map((route) => ({
      type: "Feature",
      properties: { id: route.id },
      geometry: route.geometry,
    })),
  };
}

/**
 * The selected route cut at its checkpoints. Each stretch takes the worse
 * of its two checkpoint levels, the same rule the backend uses for mile totals.
 * Coordinates are assigned to stretches by travel time, which is monotonic.
 */
export function riskSegmentsFC(route: Route): FC {
  const coords = route.geometry.coordinates;
  const times = route.timeline_s;
  const cps = route.checkpoints;
  const rank = (key: RiskKey) => RISK_ORDER.indexOf(key);
  const features: GeoJSON.Feature[] = [];
  let j = 0;
  for (let i = 0; i < cps.length - 1; i++) {
    const a = cps[i];
    const b = cps[i + 1];
    const points: Position[] = [[a.lon, a.lat]];
    while (j < coords.length && times[j] <= a.offset_s) j++;
    while (j < coords.length && times[j] < b.offset_s) points.push(coords[j++]);
    points.push([b.lon, b.lat]);
    const level = rank(a.risk.level) >= rank(b.risk.level) ? a.risk.level : b.risk.level;
    features.push({ type: "Feature", properties: { level }, geometry: { type: "LineString", coordinates: points } });
  }
  return { type: "FeatureCollection", features };
}

export function checkpointsFC(route: Route): FC {
  return {
    type: "FeatureCollection",
    features: route.checkpoints.map((c, index) => ({
      type: "Feature",
      properties: { index, level: c.risk.level },
      geometry: { type: "Point", coordinates: [c.lon, c.lat] },
    })),
  };
}

/** Where the truck is `seconds` after departure, interpolated along the route. */
export function positionAt(route: Route, seconds: number): Position {
  const coords = route.geometry.coordinates;
  const times = route.timeline_s;
  if (seconds <= 0) return coords[0];
  if (seconds >= times[times.length - 1]) return coords[coords.length - 1];
  let low = 0;
  let high = times.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (times[mid] <= seconds) low = mid;
    else high = mid;
  }
  const span = times[high] - times[low] || 1;
  const t = (seconds - times[low]) / span;
  return [coords[low][0] + (coords[high][0] - coords[low][0]) * t, coords[low][1] + (coords[high][1] - coords[low][1]) * t];
}

/** Normalised 0..1 values per metric, so one heatmap layer can show any of them. */
const NORMALISE: Record<Metric, (cell: Heatmap["cells"][number], hour: number) => number> = {
  risk: (c, h) => c.risk[h] / 4,
  wind: (c, h) => Math.min(1, Math.max(0, (c.wind[h] - 12) / 48)),
  rain: (c, h) => Math.min(1, c.rain[h] / 0.6),
  snow: (c, h) => Math.min(1, c.snow[h] / 2.5),
  temp: (c, h) => Math.min(1, Math.max(0, (c.temp[h] + 10) / 110)),
  cloud: (c, h) => c.cloud[h] / 100,
};

/**
 * Every hour of every metric is stored on each point (`risk_0` ... `snow_48`),
 * so moving the slider only changes which property the layer reads: no data
 * upload, no re-tessellation.
 */
export function heatmapFC(heatmap: Heatmap): FC {
  const metrics = Object.keys(NORMALISE) as Metric[];
  return {
    type: "FeatureCollection",
    features: heatmap.cells.map((cell) => {
      const properties: Record<string, number> = {};
      for (const metric of metrics) {
        for (let hour = 0; hour <= heatmap.hours; hour++) {
          properties[`${metric}_${hour}`] = Math.round(NORMALISE[metric](cell, hour) * 1000) / 1000;
        }
      }
      return { type: "Feature", properties, geometry: { type: "Point", coordinates: [cell.lon, cell.lat] } };
    }),
  };
}

/**
 * Per-hour summary for the timeline: the share of the corridor at or above a
 * threshold (bar height) and a "typical bad" risk, the 90th percentile, for
 * colour. A single extreme cell should not paint the whole hour.
 */
export function hourlySummary(heatmap: Heatmap, metric: Metric) {
  // Bar height: share of cells past a notable threshold (freezing for temperature).
  const test: Record<Metric, (v: number) => boolean> = {
    risk: (v) => v >= 2,
    wind: (v) => v >= 35,
    rain: (v) => v >= 0.1,
    snow: (v) => v >= 0.5,
    temp: (v) => v <= 32,
    cloud: (v) => v >= 75,
  };
  return Array.from({ length: heatmap.hours + 1 }, (_, hour) => {
    let over = 0;
    const risks: number[] = [];
    for (const cell of heatmap.cells) {
      if (test[metric](cell[metric][hour])) over++;
      risks.push(cell.risk[hour]);
    }
    risks.sort((a, b) => a - b);
    return { share: over / heatmap.cells.length, worst: risks[Math.floor(risks.length * 0.9)] ?? 0 };
  });
}

/** Spacing of the heatmap grid in degrees (the backend snaps cells to a square grid). */
export function cellSize(heatmap: Heatmap): number {
  const lats = [...new Set(heatmap.cells.map((c) => c.lat))].sort((a, b) => a - b);
  let best = Infinity;
  for (let i = 1; i < lats.length; i++) best = Math.min(best, lats[i] - lats[i - 1]);
  return Number.isFinite(best) && best > 0.01 ? best : 0.3;
}

/**
 * Heatmap radius that tracks the grid: about two cells wide at every zoom,
 * so the field looks continuous instead of a set of dots.
 */
export function heatRadius(cellDeg: number): unknown[] {
  const pxPerDegAtZoom0 = 512 / 360;
  const base = cellDeg * pxPerDegAtZoom0 * 2.0;
  return ["interpolate", ["exponential", 2], ["zoom"], 0, base, 11, base * 2048];
}

export function bounds(plan: Plan): [[number, number], [number, number]] {
  let minLon = 180, minLat = 90, maxLon = -180, maxLat = -90;
  for (const route of plan.routes) {
    for (const [lon, lat] of route.geometry.coordinates) {
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    }
  }
  return [[minLon, minLat], [maxLon, maxLat]];
}

/**
 * The backend snaps heatmap cells to a square lattice; index them by column and
 * row so renderers can interpolate between neighbours. Missing cells are -1.
 */
export interface Grid {
  cell: number;
  minLon: number;
  minLat: number;
  cols: number;
  rows: number;
  index: Int32Array;
}

export function buildGrid(heatmap: Heatmap): Grid {
  const cell = cellSize(heatmap);
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const c of heatmap.cells) {
    minLon = Math.min(minLon, c.lon); maxLon = Math.max(maxLon, c.lon);
    minLat = Math.min(minLat, c.lat); maxLat = Math.max(maxLat, c.lat);
  }
  const cols = Math.round((maxLon - minLon) / cell) + 1;
  const rows = Math.round((maxLat - minLat) / cell) + 1;
  const index = new Int32Array(cols * rows).fill(-1);
  heatmap.cells.forEach((c, i) => {
    const col = Math.round((c.lon - minLon) / cell);
    const row = Math.round((c.lat - minLat) / cell);
    index[row * cols + col] = i;
  });
  return { cell, minLon, minLat, cols, rows, index };
}

/**
 * Bilinear sample of a per-cell value at a point. Missing neighbours are left
 * out and the rest re-weighted; returns null outside the corridor.
 */
export function sampleGrid(grid: Grid, values: Float32Array, lon: number, lat: number): number | null {
  const x = (lon - grid.minLon) / grid.cell;
  const y = (lat - grid.minLat) / grid.cell;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  let sum = 0, weight = 0;
  for (let dy = 0; dy <= 1; dy++) {
    for (let dx = 0; dx <= 1; dx++) {
      const col = x0 + dx, row = y0 + dy;
      if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) continue;
      const i = grid.index[row * grid.cols + col];
      if (i < 0) continue;
      const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
      sum += values[i] * w;
      weight += w;
    }
  }
  return weight > 0.2 ? sum / weight : null;
}
