import { RISK_COLOR, RISK_LABEL, RISK_ORDER } from "../lib/format";
import type { Metric } from "../map/data";
import type { HeatStyle } from "../map/MapView";
import { SCALES, cssGradient } from "../map/palettes";
import type { Theme } from "../map/styles";

const THEMES: { key: Theme; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "night", label: "Night" },
  { key: "satellite", label: "Satellite" },
];

export function ThemeSwitch({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  return (
    <div className="map-card theme-switch" role="radiogroup" aria-label="Map style">
      {THEMES.map((t) => (
        <button key={t.key} role="radio" aria-checked={theme === t.key} className={theme === t.key ? "on" : ""} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

const STYLES: { key: HeatStyle; label: string }[] = [
  { key: "field", label: "Field" },
  { key: "glow", label: "Glow" },
  { key: "off", label: "Off" },
];

const METRIC_NAME: Record<Metric, string> = {
  risk: "Weather risk",
  wind: "Wind speed",
  rain: "Rain",
  snow: "Snowfall",
  temp: "Temperature",
  cloud: "Cloud cover",
};

interface LayersProps {
  metric: Metric;
  heatStyle: HeatStyle;
  onHeatStyle: (style: HeatStyle) => void;
  effects: boolean;
  onEffects: (on: boolean) => void;
}

/** Heatmap style filter, colour scale for the active layer, and the weather-effects toggle. */
export function MapLayers({ metric, heatStyle, onHeatStyle, effects, onEffects }: LayersProps) {
  const scale = SCALES[metric];
  const min = scale.stops[0][0];
  const max = scale.stops[scale.stops.length - 1][0];
  return (
    <div className="map-card layers">
      <div className="layers-head">
        <strong>{METRIC_NAME[metric]}</strong>
        <div className="segmented tiny" role="radiogroup" aria-label="Heatmap style">
          {STYLES.map((s) => (
            <button key={s.key} role="radio" aria-checked={heatStyle === s.key} className={heatStyle === s.key ? "on" : ""} onClick={() => onHeatStyle(s.key)}>
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {metric === "risk" ? (
        <div className="legend-ramp">
          {RISK_ORDER.map((key) => (
            <span key={key}>
              <i style={{ background: RISK_COLOR[key] }} />
              {RISK_LABEL[key]}
            </span>
          ))}
        </div>
      ) : (
        <div className="colorbar">
          <div className="colorbar-bar" style={{ background: cssGradient(scale) }} />
          <div className="colorbar-ticks">
            {scale.ticks.map((t) => (
              <span key={t} style={{ left: `${((t - min) / (max - min)) * 100}%` }}>
                {t}
              </span>
            ))}
            <em>{scale.unit}</em>
          </div>
        </div>
      )}
      <label className="toggle">
        <input type="checkbox" checked={effects} onChange={(e) => onEffects(e.target.checked)} />
        <span aria-hidden />
        Animated weather
      </label>
    </div>
  );
}
