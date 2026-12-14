import { useEffect, useState } from "react";
import type { Checkpoint, Plan, TripInput } from "./api/types";
import { ForecastBar } from "./components/ForecastBar";
import { MapLayers, ThemeSwitch } from "./components/MapChrome";
import { Results } from "./components/Results";
import { TripForm } from "./components/TripForm";
import { useTripPlanner } from "./hooks/useTripPlanner";
import type { Metric } from "./map/data";
import { MapView, type HeatStyle } from "./map/MapView";
import type { Theme } from "./map/styles";

export default function App() {
  const { status, error, plan, heatmap, heatmapLoading, heatmapError, trip, run } = useTripPlanner();
  const [editing, setEditing] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hour, setHour] = useState(0);
  const [metric, setMetric] = useState<Metric>("risk");
  const [theme, setTheme] = useState<Theme>("day");
  const [effects, setEffects] = useState(true);
  const [heatStyle, setHeatStyle] = useState<HeatStyle>("field");
  const [focus, setFocus] = useState<Checkpoint | null>(null);

  // A new plan: select the recommended route and show results.
  const submit = (input: TripInput) =>
    run(input, (planned: Plan) => {
      setSelectedId(planned.recommended_id);
      setEditing(false);
      setHour(0);
      setFocus(null);
    });

  useEffect(() => {
    document.documentElement.dataset.theme = theme === "day" ? "light" : "dark";
  }, [theme]);

  const showResults = !editing && plan && trip;

  return (
    <div className="app">
      <aside className="sidebar">
        <header className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" width={24} height={24} />
          <strong>Spotter</strong>
          <span>Weather routing</span>
        </header>

        {showResults ? (
          <Results
            trip={trip}
            plan={plan}
            selectedId={selectedId ?? plan.recommended_id}
            onSelect={setSelectedId}
            onEdit={() => setEditing(true)}
            onCheckpoint={setFocus}
          />
        ) : (
          <div className="panel">
            <h1>Find the best route</h1>
            <TripForm initial={trip} busy={status === "planning"} onSubmit={submit} />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {plan && (
              <button className="link" onClick={() => setEditing(false)}>
                Back to results
              </button>
            )}
          </div>
        )}
      </aside>

      <main className="stage">
        <MapView
          theme={theme}
          heatStyle={heatStyle}
          plan={plan}
          heatmap={heatmap}
          selectedId={selectedId}
          hour={hour}
          metric={metric}
          effects={effects}
          focus={focus}
          onSelectRoute={setSelectedId}
        />
        <ThemeSwitch theme={theme} onChange={setTheme} />
        {plan && <MapLayers metric={metric} heatStyle={heatStyle} onHeatStyle={setHeatStyle} effects={effects} onEffects={setEffects} />}
        {status === "planning" && <div className="map-card planning">Finding routes and forecasts…</div>}
        {plan && <ForecastBar heatmap={heatmap} loading={heatmapLoading} error={heatmapError} hour={hour} metric={metric} onHour={setHour} onMetric={setMetric} />}
      </main>
    </div>
  );
}
