import type { Checkpoint } from "../api/types";
import { RISK_COLOR, fmtDayTime } from "../lib/format";
import { WeatherIcon } from "./icons";

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg: number | null) => (deg === null ? "" : COMPASS[Math.round(deg / 45) % 8]);

export function CheckpointPopup({ checkpoint: c }: { checkpoint: Checkpoint }) {
  const w = c.weather;
  return (
    <div className="popup">
      <header>
        <span className="popup-icon">
          <WeatherIcon weather={w} size={20} />
        </span>
        <div>
          <strong>Mile {Math.round(c.mile)}</strong>
          <span>ETA {fmtDayTime(c.eta)}</span>
        </div>
        <span className="popup-risk" style={{ background: RISK_COLOR[c.risk.level] }}>
          {c.risk.label}
        </span>
      </header>
      <dl>
        <div>
          <dt>Wind</dt>
          <dd>
            {Math.round(w.wind_mph)} <small>mph {compass(w.wind_dir_deg)}</small>
          </dd>
        </div>
        <div>
          <dt>Rain</dt>
          <dd>
            {w.rain_in_hr.toFixed(2)} <small>in/h</small>
          </dd>
        </div>
        <div>
          <dt>Snow</dt>
          <dd>
            {w.snow_in_hr.toFixed(1)} <small>in/h</small>
          </dd>
        </div>
        {w.temperature_f !== null && (
          <div>
            <dt>Temp</dt>
            <dd>
              {Math.round(w.temperature_f)}
              <small>°F</small>
            </dd>
          </div>
        )}
      </dl>
      {c.risk.reasons.length > 0 && <p>{c.risk.reasons.join(" · ")}</p>}
    </div>
  );
}
