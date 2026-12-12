import { useState, type FormEvent } from "react";
import type { Place, TripInput } from "../api/types";
import { isoToLocal, localToIso, nextHourLocal } from "../lib/format";
import { SwapIcon } from "./icons";
import { PlaceInput } from "./PlaceInput";

const INTERVALS = [10, 25, 50];
const CUSTOM_MIN = 5;
const CUSTOM_MAX = 100;
const WEIGHT_CLASSES = [
  { max: 30_000, label: "Standard" },
  { max: 40_000, label: "Heavy · 45+ mph is No Travel" },
  { max: Infinity, label: "Very heavy · 35+ mph is Severe" },
];

interface Props {
  initial: TripInput | null;
  busy: boolean;
  onSubmit: (trip: TripInput) => void;
}

export function TripForm({ initial, busy, onSubmit }: Props) {
  const [origin, setOrigin] = useState<Place | null>(initial?.origin ?? null);
  const [destination, setDestination] = useState<Place | null>(initial?.destination ?? null);
  const [departure, setDeparture] = useState(() => (initial ? isoToLocal(initial.departure) : nextHourLocal()));
  const [load, setLoad] = useState(initial?.load_lb ?? 36_000);
  const [swaps, setSwaps] = useState(0); // remounts the place fields so they show swapped text
  const [spacing, setSpacing] = useState(initial?.interval_mi ?? 25);
  const isCustom = !INTERVALS.includes(spacing);
  const [custom, setCustom] = useState(isCustom ? String(spacing) : "");
  const customValid = Number(custom) >= CUSTOM_MIN && Number(custom) <= CUSTOM_MAX;

  const weightClass = WEIGHT_CLASSES.findIndex((c) => load <= c.max);
  const ready = origin && destination && load >= 0 && departure && (!isCustom || customValid);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!origin || !destination) return;
    onSubmit({ origin, destination, departure: localToIso(departure), load_lb: load, interval_mi: spacing });
  };

  return (
    <form className="trip-form" onSubmit={submit}>
      <div className="stops">
        <PlaceInput key={`o${swaps}`} value={origin} onChange={setOrigin} placeholder="Origin" marker="start" />
        <PlaceInput key={`d${swaps}`} value={destination} onChange={setDestination} placeholder="Destination" marker="end" />
        <button
          type="button"
          className="swap"
          aria-label="Swap origin and destination"
          onClick={() => {
            setOrigin(destination);
            setDestination(origin);
            setSwaps((n) => n + 1);
          }}
        >
          <SwapIcon size={15} />
        </button>
      </div>

      <label className="field">
        <span>Departure</span>
        <input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} required />
      </label>

      <div className="pair">
        <label className="field">
          <span>Load</span>
          <div className="with-unit">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={80000}
              step={500}
              value={load}
              onChange={(e) => setLoad(Number(e.target.value))}
              required
            />
            <em>lb</em>
          </div>
          <div className="weight-class" title={WEIGHT_CLASSES[weightClass].label}>
            {WEIGHT_CLASSES.map((_, i) => (
              <i key={i} className={i <= weightClass ? `on c${weightClass}` : ""} />
            ))}
          </div>
        </label>
        <div className="field">
          <span>Checkpoints</span>
          <div className="segmented" role="radiogroup" aria-label="Checkpoint spacing">
            {INTERVALS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={spacing === value}
                className={spacing === value ? "on" : ""}
                onClick={() => setSpacing(value)}
              >
                {value}
              </button>
            ))}
            <input
              className={`seg-custom ${isCustom ? "on" : ""} ${isCustom && !customValid ? "bad" : ""}`}
              type="number"
              inputMode="numeric"
              min={CUSTOM_MIN}
              max={CUSTOM_MAX}
              placeholder="mi"
              aria-label={`Custom spacing, ${CUSTOM_MIN} to ${CUSTOM_MAX} miles`}
              title={`Custom: every ${CUSTOM_MIN}–${CUSTOM_MAX} mi`}
              value={custom}
              onFocus={() => custom && setSpacing(Number(custom))}
              onChange={(e) => {
                setCustom(e.target.value);
                if (e.target.value) setSpacing(Number(e.target.value));
              }}
            />
          </div>
        </div>
      </div>

      <button className="primary" type="submit" disabled={!ready || busy}>
        {busy ? <span className="spinner" /> : "Find routes"}
      </button>
    </form>
  );
}
