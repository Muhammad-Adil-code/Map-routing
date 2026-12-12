import type { Metric } from "./data";

type RGBA = [number, number, number, number];
export interface Scale {
  stops: [number, RGBA][];
  unit: string;
  ticks: number[];
  format?: (value: number) => string;
}

const hex = (value: string, alpha = 1): RGBA => [
  parseInt(value.slice(1, 3), 16),
  parseInt(value.slice(3, 5), 16),
  parseInt(value.slice(5, 7), 16),
  alpha,
];

/** Colour scales in each metric's own units, roughly following common weather-map conventions. */
export const SCALES: Record<Metric, Scale> = {
  risk: {
    unit: "",
    ticks: [0, 1, 2, 3, 4],
    format: (v) => ["Low", "Mod", "High", "Severe", "No"][Math.round(v)],
    stops: [
      [0, hex("#3f9a5c", 0.35)],
      [1, hex("#e0a526", 0.75)],
      [2, hex("#ee6a24", 0.85)],
      [3, hex("#d32f2f", 0.9)],
      [4, hex("#6a1b4d", 0.95)],
    ],
  },
  wind: {
    unit: "mph",
    ticks: [0, 15, 30, 45, 60],
    stops: [
      [0, hex("#3b4cc0", 0.55)],
      [12, hex("#3a9bd1", 0.65)],
      [22, hex("#4fbf8a", 0.72)],
      [32, hex("#e6d84a", 0.8)],
      [42, hex("#f08a2c", 0.85)],
      [52, hex("#d6342c", 0.9)],
      [62, hex("#8e2a8c", 0.95)],
    ],
  },
  rain: {
    unit: "in/h",
    ticks: [0, 0.25, 0.5, 1],
    stops: [
      [0, hex("#a6d8ff", 0)],
      [0.02, hex("#a6d8ff", 0.45)],
      [0.1, hex("#3d9be9", 0.7)],
      [0.25, hex("#2b5bd7", 0.8)],
      [0.5, hex("#7b2fc9", 0.88)],
      [1, hex("#d02aa8", 0.95)],
    ],
  },
  snow: {
    unit: "in/h",
    ticks: [0, 1, 2, 3],
    stops: [
      [0, hex("#dff3ff", 0)],
      [0.1, hex("#dff3ff", 0.5)],
      [0.5, hex("#a9d6ff", 0.7)],
      [1, hex("#7aa2ff", 0.8)],
      [2, hex("#9b6bff", 0.88)],
      [3, hex("#e06bff", 0.95)],
    ],
  },
  cloud: {
    unit: "%",
    ticks: [0, 50, 100],
    stops: [
      [0, hex("#c9d3dc", 0)],
      [30, hex("#c9d3dc", 0.15)],
      [70, hex("#aebbc7", 0.5)],
      [100, hex("#8f9daa", 0.72)],
    ],
  },
  temp: {
    unit: "°F",
    ticks: [0, 32, 60, 90],
    stops: [
      [-10, hex("#7b2fc9", 0.75)],
      [10, hex("#3b4cc0", 0.72)],
      [32, hex("#5fb7e8", 0.68)],
      [50, hex("#6cc36c", 0.65)],
      [70, hex("#f0d24a", 0.7)],
      [85, hex("#f08a2c", 0.78)],
      [100, hex("#c62828", 0.85)],
    ],
  },
};

export function colorAt(scale: Scale, value: number): RGBA {
  const { stops } = scale;
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i];
    if (value <= v1) {
      const [v0, c0] = stops[i - 1];
      const t = (value - v0) / (v1 - v0);
      return [0, 1, 2, 3].map((k) => c0[k] + (c1[k] - c0[k]) * t) as RGBA;
    }
  }
  return stops[stops.length - 1][1];
}

/** CSS gradient for a legend bar. */
export function cssGradient(scale: Scale): string {
  const min = scale.stops[0][0];
  const max = scale.stops[scale.stops.length - 1][0];
  const parts = scale.stops.map(([v, [r, g, b, a]]) => `rgba(${r},${g},${b},${Math.max(a, 0.25)}) ${((v - min) / (max - min)) * 100}%`);
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}
