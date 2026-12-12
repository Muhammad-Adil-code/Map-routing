import type { RiskKey } from "../api/types";

export const RISK_ORDER: RiskKey[] = ["low", "moderate", "high", "severe", "no_travel"];

export const RISK_COLOR: Record<RiskKey, string> = {
  low: "#3f9a5c",
  moderate: "#e0a526",
  high: "#ee6a24",
  severe: "#d32f2f",
  no_travel: "#6a1b4d",
};

export const RISK_LABEL: Record<RiskKey, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  severe: "Severe",
  no_travel: "No Travel",
};

export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

const dayTime = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export const fmtDayTime = (iso: string | Date) => dayTime.format(new Date(iso));
export const fmtTime = (iso: string | Date) => time.format(new Date(iso));
export const miles = (value: number) => Math.round(value).toLocaleString();

/** Short place name: "Chicago, IL, USA" -> "Chicago". */
export const shortPlace = (label: string) => label.split(",")[0];

/** Value for <input type="datetime-local"> at the next full hour. */
export function nextHourLocal(): string {
  const date = new Date();
  date.setMinutes(0, 0, 0);
  date.setHours(date.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`;
}

/** datetime-local string (browser time zone) -> ISO with offset. */
export const localToIso = (value: string) => new Date(value).toISOString();

/** ISO -> datetime-local string in the browser's time zone. */
export function isoToLocal(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
