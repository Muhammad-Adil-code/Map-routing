import type { Heatmap, Place, Plan, TripInput } from "./types";

const BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit & { signal?: AbortSignal }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/api${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("Can't reach the server. Check your connection and try again.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(errorMessage(body) ?? `Request failed (${response.status})`);
  return body as T;
}

/** Flatten DRF validation errors ({"field": ["msg"]}) into one readable line. */
function errorMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  if (typeof record.detail === "string") return record.detail;
  const first = Object.values(record).flat()[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object") return errorMessage(first);
  return undefined;
}

const toBody = (trip: TripInput) =>
  JSON.stringify({
    ...trip,
    origin: { lat: trip.origin.lat, lon: trip.origin.lon, label: trip.origin.label },
    destination: { lat: trip.destination.lat, lon: trip.destination.lon, label: trip.destination.label },
  });

export const api = {
  geocode: (query: string, signal?: AbortSignal) =>
    request<{ results: Place[] }>(`/geocode/?q=${encodeURIComponent(query)}`, { signal }).then((r) => r.results),
  plan: (trip: TripInput, signal?: AbortSignal) =>
    request<Plan>("/plan/", { method: "POST", body: toBody(trip), signal }),
  heatmap: (trip: TripInput, signal?: AbortSignal) =>
    request<Heatmap>("/heatmap/", { method: "POST", body: toBody(trip), signal }),
};
