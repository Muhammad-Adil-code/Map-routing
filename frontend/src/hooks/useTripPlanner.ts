import { useCallback, useRef, useState } from "react";
import { api } from "../api/client";
import type { Heatmap, Plan, TripInput } from "../api/types";

type Status = "idle" | "planning" | "ready" | "error";

/**
 * Runs a plan request, then the heatmap request for the same trip.
 * Routes show as soon as they arrive; the heatmap fills in afterwards.
 * Starting a new plan aborts anything still in flight.
 */
export function useTripPlanner() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [heatmap, setHeatmap] = useState<Heatmap | null>(null);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [heatmapError, setHeatmapError] = useState<string | null>(null);
  const [trip, setTrip] = useState<TripInput | null>(null);
  const controller = useRef<AbortController | null>(null);

  const run = useCallback(async (input: TripInput, onPlanned?: (plan: Plan) => void) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;

    setTrip(input);
    setStatus("planning");
    setError(null);
    setHeatmap(null);
    setHeatmapError(null);
    try {
      const result = await api.plan(input, abort.signal);
      setPlan(result);
      setStatus("ready");
      onPlanned?.(result);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError((err as Error).message);
      setStatus("error");
      return;
    }

    setHeatmapLoading(true);
    try {
      setHeatmap(await api.heatmap(input, abort.signal));
    } catch (err) {
      if ((err as Error).name !== "AbortError") setHeatmapError((err as Error).message);
    } finally {
      if (controller.current === abort) setHeatmapLoading(false);
    }
  }, []);

  return { status, error, plan, heatmap, heatmapLoading, heatmapError, trip, run };
}
