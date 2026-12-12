import { useState } from "react";
import type { Checkpoint, Plan, Route, TripInput } from "../api/types";
import { RISK_COLOR, RISK_LABEL, RISK_ORDER, duration, fmtDayTime, fmtTime, miles, shortPlace } from "../lib/format";
import { ArrowLeftIcon, CheckIcon, WeatherIcon } from "./icons";

interface Props {
  trip: TripInput;
  plan: Plan;
  selectedId: string;
  onSelect: (id: string) => void;
  onEdit: () => void;
  onCheckpoint: (checkpoint: Checkpoint) => void;
}

export function Results({ trip, plan, selectedId, onSelect, onEdit, onCheckpoint }: Props) {
  const [tab, setTab] = useState<"routes" | "checkpoints">("routes");
  const selected = plan.routes.find((r) => r.id === selectedId) ?? plan.routes[0];

  return (
    <div className="results">
      <button className="trip-summary" onClick={onEdit} title="Edit trip">
        <ArrowLeftIcon size={16} />
        <div>
          <strong>
            {shortPlace(trip.origin.label)} → {shortPlace(trip.destination.label)}
          </strong>
          <span>
            {fmtDayTime(plan.departure)} · {miles(plan.load_lb)} lb · every {plan.interval_mi} mi
          </span>
        </div>
        <em>Edit</em>
      </button>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "routes"} onClick={() => setTab("routes")}>
          Routes <small>{plan.routes.length}</small>
        </button>
        <button role="tab" aria-selected={tab === "checkpoints"} onClick={() => setTab("checkpoints")}>
          Checkpoints <small>{selected.checkpoints.length}</small>
        </button>
      </div>

      {tab === "routes" ? (
        <>
          <Recommendation plan={plan} />
          <ul className="route-list">
            {plan.routes.map((route) => (
              <RouteCard key={route.id} route={route} selected={route.id === selected.id} onSelect={onSelect} />
            ))}
          </ul>
        </>
      ) : (
        <CheckpointList route={selected} onPick={onCheckpoint} />
      )}
    </div>
  );
}

function Recommendation({ plan }: { plan: Plan }) {
  const best = plan.routes.find((r) => r.id === plan.recommended_id)!;
  const fastest = [...plan.routes].sort((a, b) => a.duration_s - b.duration_s)[0];
  const severe = (r: Route) => r.risk.miles.severe + r.risk.miles.no_travel;
  const saved = severe(fastest) - severe(best);
  const highSaved = fastest.risk.miles.high - best.risk.miles.high;
  const extra = best.duration_s - fastest.duration_s;
  const unsafe = best.risk.miles.no_travel > 0;

  return (
    <div className={`recommend ${unsafe ? "unsafe" : ""}`} title={plan.recommendation}>
      <span className="recommend-icon">{unsafe ? "!" : <CheckIcon size={13} />}</span>
      <div>
        <span className="recommend-label">Recommended</span>
        <strong>
          Route {best.id} · {unsafe ? "least unsafe option" : best.id === fastest.id ? "fastest and safest" : "safest"}
        </strong>
        <div className="chips">
          {saved > 0 && <span className="chip good">−{miles(saved)} mi severe</span>}
          {saved <= 0 && highSaved > 0 && <span className="chip good">−{miles(highSaved)} mi high</span>}
          {saved <= 0 && highSaved <= 0 && best.id !== fastest.id && (
            <span className="chip good">
              risk {best.risk.average.toFixed(2)} vs {fastest.risk.average.toFixed(2)}
            </span>
          )}
          {extra > 60 && <span className="chip">+{duration(extra)}</span>}
        </div>
      </div>
    </div>
  );
}

function RouteCard({ route, selected, onSelect }: { route: Route; selected: boolean; onSelect: (id: string) => void }) {
  const total = RISK_ORDER.reduce((sum, key) => sum + route.risk.miles[key], 0) || 1;
  const flagged = route.risk.miles.no_travel > 0 ? "no_travel" : route.risk.miles.severe > 0 ? "severe" : null;
  return (
    <li>
      <button className={`route-card ${selected ? "selected" : ""}`} onClick={() => onSelect(route.id)} aria-pressed={selected}>
        <span className="route-id">{route.id}</span>
        <div className="route-main">
          <div className="route-title">
            <strong>{route.summary.replace(/^via /, "")}</strong>
            {route.recommended && <span className="badge best">Recommended</span>}
            {!route.recommended && flagged && (
              <span className="badge" style={{ color: RISK_COLOR[flagged] }}>
                {RISK_LABEL[flagged]}
              </span>
            )}
          </div>
          <span className="route-meta">
            {miles(route.distance_mi)} mi · arrive {fmtDayTime(route.arrival)}
          </span>
        </div>
        <span className="route-time">{duration(route.duration_s)}</span>
        <div className="ribbon" aria-label="Miles by risk level">
          {RISK_ORDER.filter((key) => route.risk.miles[key] > 0).map((key) => (
            <i
              key={key}
              style={{ flexGrow: route.risk.miles[key] / total, background: RISK_COLOR[key] }}
              title={`${RISK_LABEL[key]}: ${miles(route.risk.miles[key])} mi`}
            />
          ))}
        </div>
        <div className="risk-legend">
          {RISK_ORDER.filter((key) => route.risk.miles[key] > 0).map((key) => (
            <span key={key}>
              <i style={{ background: RISK_COLOR[key] }} />
              {miles(route.risk.miles[key])} mi {RISK_LABEL[key].toLowerCase()}
            </span>
          ))}
        </div>
      </button>
    </li>
  );
}

function CheckpointList({ route, onPick }: { route: Route; onPick: (c: Checkpoint) => void }) {
  return (
    <ol className="checkpoints">
      {route.checkpoints.map((c) => (
        <li key={c.mile}>
          <button onClick={() => onPick(c)}>
            <span className="cp-mile">{Math.round(c.mile)}</span>
            <span className="cp-time">{fmtTime(c.eta)}</span>
            <span className="cp-wx">
              <WeatherIcon weather={c.weather} size={15} />
              {Math.round(c.weather.wind_mph)} mph
            </span>
            <span className="cp-risk" style={{ color: RISK_COLOR[c.risk.level] }}>
              <i style={{ background: RISK_COLOR[c.risk.level] }} />
              {c.risk.label}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
