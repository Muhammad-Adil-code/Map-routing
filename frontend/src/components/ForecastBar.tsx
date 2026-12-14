import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { Heatmap } from "../api/types";
import { RISK_COLOR } from "../lib/format";
import { hourlySummary, type Metric } from "../map/data";
import { PauseIcon, PlayIcon } from "./icons";

const METRICS: { key: Metric; label: string }[] = [
  { key: "risk", label: "Risk" },
  { key: "wind", label: "Wind" },
  { key: "rain", label: "Rain" },
  { key: "snow", label: "Snow" },
  { key: "cloud", label: "Clouds" },
  { key: "temp", label: "Temp" },
];

const riskColor = (score: number) =>
  score < 1 ? RISK_COLOR.low : score < 2 ? RISK_COLOR.moderate : score < 3 ? RISK_COLOR.high : score < 4 ? RISK_COLOR.severe : RISK_COLOR.no_travel;

const clock = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

interface Props {
  heatmap: Heatmap | null;
  error: string | null;
  loading: boolean;
  hour: number;
  metric: Metric;
  onHour: Dispatch<SetStateAction<number>>;
  onMetric: (metric: Metric) => void;
}

/** 0-48 h forecast scrubber. Bars show how much of the corridor is at High risk or worse each hour. */
export function ForecastBar({ heatmap, loading, error, hour, metric, onHour, onMetric }: Props) {
  const [playing, setPlaying] = useState(false);
  const hours = heatmap?.hours ?? 48;
  const summary = useMemo(() => (heatmap ? hourlySummary(heatmap, metric) : []), [heatmap, metric]);
  const peak = Math.max(0.0001, ...summary.map((s) => s.share));

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => onHour((current) => (current + 1) % (hours + 1)), 280);
    return () => window.clearInterval(timer);
  }, [playing, hours, onHour]);

  const when = heatmap ? new Date(Date.parse(heatmap.start) + hour * 3_600_000) : null;

  return (
    <div className={`forecast ${heatmap ? "" : "is-empty"}`}>
      <button className="play" onClick={() => setPlaying((p) => !p)} disabled={!heatmap} aria-label={playing ? "Pause" : "Play forecast"}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <div className="forecast-clock">
        <strong>{when ? clock.format(when) : "Forecast"}</strong>
        <span>{loading ? "Loading weather…" : error ? "Weather map unavailable" : heatmap ? `+${hour} h` : "Find a route"}</span>
      </div>
      <div className="timeline">
        <div className="bars" aria-hidden>
          {summary.map((s, i) => (
            <i
              key={i}
              className={i === hour ? "now" : ""}
              style={{
                height: `${14 + 86 * (s.share / peak)}%`,
                background: metric === "risk" ? riskColor(s.worst) : "var(--accent)",
                opacity: 0.35 + 0.65 * (s.share / peak),
              }}
            />
          ))}
        </div>
        <input
          type="range"
          min={0}
          max={hours}
          value={hour}
          disabled={!heatmap}
          aria-label="Forecast hour"
          onChange={(e) => {
            setPlaying(false);
            onHour(Number(e.target.value));
          }}
        />
        <div className="playhead" style={{ left: `${(hour / hours) * 100}%` }} />
        <div className="ticks">
          {[0, 12, 24, 36, 48].map((h) => (
            <span key={h}>{h === 0 ? "Now" : `+${h}h`}</span>
          ))}
        </div>
      </div>
      <div className="segmented small" role="radiogroup" aria-label="Heatmap layer">
        {METRICS.map((m) => (
          <button key={m.key} role="radio" aria-checked={metric === m.key} className={metric === m.key ? "on" : ""} onClick={() => onMetric(m.key)}>
            {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}
