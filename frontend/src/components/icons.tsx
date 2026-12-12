import type { CheckpointWeather } from "../api/types";

type IconProps = { size?: number };
const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

const Cloud = () => <path d="M7 17h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.2 10.1 3.5 3.5 0 0 0 7 17Z" />;

export const SunIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1 1M17.4 17.4l1 1M5.6 18.4l1-1M17.4 6.6l1-1" />
  </svg>
);
export const CloudIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <Cloud />
  </svg>
);
export const RainIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.2 7.1 3.5 3.5 0 0 0 7 14Z" />
    <path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3" />
  </svg>
);
export const SnowIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.2 7.1 3.5 3.5 0 0 0 7 14Z" />
    <path d="M8 18h.01M12 20h.01M16 18h.01M10 22h.01M14 22h.01" strokeWidth={2.6} />
  </svg>
);
export const WindIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8" />
  </svg>
);
export const TruckIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2 6h11v10H2zM13 10h4l3 3v3h-7" />
    <circle cx="6" cy="17.5" r="1.8" />
    <circle cx="17" cy="17.5" r="1.8" />
  </svg>
);
export const SwapIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4" />
  </svg>
);
export const PlayIcon = ({ size = 14 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z" />
  </svg>
);
export const PauseIcon = ({ size = 14 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </svg>
);
export const CheckIcon = ({ size = 14 }: IconProps) => (
  <svg {...base(size)} strokeWidth={2.4}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const ArrowLeftIcon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M15 6l-6 6 6 6" />
  </svg>
);

/** The one icon that best describes a checkpoint's conditions. */
export function WeatherIcon({ weather, size = 16 }: { weather: CheckpointWeather } & IconProps) {
  if (weather.snow_in_hr >= 0.05) return <SnowIcon size={size} />;
  if (weather.rain_in_hr >= 0.02) return <RainIcon size={size} />;
  if (weather.wind_mph >= 25) return <WindIcon size={size} />;
  const code = weather.weather_code ?? 0;
  if (code >= 2) return <CloudIcon size={size} />;
  return <SunIcon size={size} />;
}
