import { Map as MapLibreMap, NavigationControl, Popup, setWorkerUrl, type ExpressionSpecification, type GeoJSONSource, type MapLayerMouseEvent } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Checkpoint, Heatmap, Plan } from "../api/types";
import { CheckpointPopup } from "../components/CheckpointPopup";
import { RISK_COLOR } from "../lib/format";
import { bounds, buildGrid, cellSize, checkpointsFC, heatRadius, heatmapFC, positionAt, riskSegmentsFC, routesFC, type Metric } from "./data";
import { FieldLayer } from "./FieldLayer";
import { MAP_PALETTE, MAP_STYLES, type Theme } from "./styles";
import { WeatherFx } from "./WeatherFx";

export type HeatStyle = "field" | "glow" | "off";

interface Props {
  theme: Theme;
  heatStyle: HeatStyle;
  plan: Plan | null;
  heatmap: Heatmap | null;
  selectedId: string | null;
  hour: number;
  metric: Metric;
  effects: boolean;
  focus: Checkpoint | null;
  onSelectRoute: (id: string) => void;
}

// MapLibre builds its worker URL at runtime, which bundlers can't see; point it at the copied file.
setWorkerUrl(workerUrl);

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const RISK_MATCH = [
  "match", ["get", "level"],
  "low", RISK_COLOR.low,
  "moderate", RISK_COLOR.moderate,
  "high", RISK_COLOR.high,
  "severe", RISK_COLOR.severe,
  RISK_COLOR.no_travel,
] as unknown as ExpressionSpecification;

export function MapView(props: Props) {
  const { theme, heatStyle, plan, heatmap, selectedId, hour, metric, effects, focus } = props;
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const fxRef = useRef<WeatherFx | null>(null);
  const fieldRef = useRef(new FieldLayer());
  const popupRef = useRef<{ popup: Popup; root: Root } | null>(null);
  const selected = plan?.routes.find((r) => r.id === selectedId) ?? null;
  // Built once per heatmap response (49 hours x 4 metrics per point).
  const heatData = useMemo(() => (heatmap ? heatmapFC(heatmap) : EMPTY), [heatmap]);
  const cellDeg = useMemo(() => (heatmap ? cellSize(heatmap) : 0.3), [heatmap]);
  const grid = useMemo(() => (heatmap ? buildGrid(heatmap) : null), [heatmap]);
  // Map event handlers outlive renders; they read current props through this ref.
  const latest = useRef({ ...props, heatData, cellDeg, grid });
  useLayoutEffect(() => {
    latest.current = { ...props, heatData, cellDeg, grid };
  });

  // ---- Create the map once -------------------------------------------------
  useEffect(() => {
    const map = new MapLibreMap({
      container: container.current!,
      style: MAP_STYLES[latest.current.theme],
      center: [-96, 39.5],
      zoom: 3.6,
      attributionControl: { compact: true },
      fadeDuration: 0,
    });
    map.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current = map;
    fxRef.current = new WeatherFx(map);

    map.on("style.load", () => installLayers(map));
    map.on("click", "routes-alt", (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      if (id) latest.current.onSelectRoute(id);
    });
    map.on("mouseenter", "routes-alt", () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", "routes-alt", () => (map.getCanvas().style.cursor = ""));
    map.on("mouseenter", "checkpoints", (e: MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = "pointer";
      const index = e.features?.[0]?.properties?.index;
      const route = latest.current.plan?.routes.find((r) => r.id === latest.current.selectedId);
      if (route && index !== undefined) showPopup(map, route.checkpoints[index]);
    });
    map.on("mouseleave", "checkpoints", () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.popup.remove();
    });

    return () => {
      fxRef.current?.destroy();
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function showPopup(map: MapLibreMap, checkpoint: Checkpoint) {
    if (!popupRef.current) {
      const node = document.createElement("div");
      popupRef.current = {
        popup: new Popup({ closeButton: false, offset: 14, maxWidth: "280px", className: "cp-popup" }).setDOMContent(node),
        root: createRoot(node),
      };
    }
    const { popup, root } = popupRef.current;
    root.render(<CheckpointPopup checkpoint={checkpoint} />);
    popup.setLngLat([checkpoint.lon, checkpoint.lat]).addTo(map);
  }

  /** (Re)create all app layers; runs after every style load, including theme switches. */
  function installLayers(map: MapLibreMap) {
    if (map.getSource("heat")) return;
    const { theme: t, metric: m, hour: h } = latest.current;
    const palette = MAP_PALETTE[t];
    const firstLabel = t === "satellite" ? "places" : map.getStyle().layers.find((l) => l.type === "symbol")?.id;

    fieldRef.current.install(map, firstLabel, t === "day" ? 0.72 : 0.78);
    fieldRef.current.render(map, latest.current.heatmap, latest.current.grid, m, h, latest.current.heatStyle === "field");
    map.addSource("heat", { type: "geojson", data: latest.current.heatData });
    map.addLayer(
      {
        id: "heat",
        type: "heatmap",
        source: "heat",
        layout: { visibility: latest.current.heatStyle === "glow" ? "visible" : "none" },
        paint: {
          "heatmap-weight": ["coalesce", ["get", `${m}_${h}`], 0],
          // Tuned so a cell surrounded by equal neighbours reaches about its own value.
          "heatmap-intensity": 1.1,
          "heatmap-radius": heatRadius(latest.current.cellDeg) as ExpressionSpecification,
          "heatmap-opacity": palette.heatOpacity,
          "heatmap-color": [
            "interpolate", ["linear"], ["heatmap-density"],
            0, "rgba(0,0,0,0)",
            0.12, "rgba(63,154,92,0.22)",
            0.3, "rgba(224,165,38,0.55)",
            0.55, "rgba(238,106,36,0.72)",
            0.8, "rgba(211,47,47,0.82)",
            1, "rgba(106,27,77,0.9)",
          ],
        },
      },
      firstLabel,
    );

    map.addSource("routes", { type: "geojson", data: EMPTY });
    map.addSource("segments", { type: "geojson", data: EMPTY });
    map.addSource("checkpoints", { type: "geojson", data: EMPTY });
    map.addSource("truck", { type: "geojson", data: EMPTY });
    const round = { "line-join": "round", "line-cap": "round" } as const;
    map.addLayer({ id: "routes-alt-casing", type: "line", source: "routes", layout: round, paint: { "line-color": palette.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 6, 10, 11] } });
    map.addLayer({ id: "routes-alt", type: "line", source: "routes", layout: round, paint: { "line-color": palette.altRoute, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3.5, 10, 7] } });
    map.addLayer({ id: "segments-casing", type: "line", source: "segments", layout: round, paint: { "line-color": palette.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 9, 10, 15] } });
    map.addLayer({ id: "segments", type: "line", source: "segments", layout: round, paint: { "line-color": RISK_MATCH, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 5, 10, 9] } });
    map.addLayer({
      id: "checkpoints",
      type: "circle",
      source: "checkpoints",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.5, 6, 4.5, 10, 7],
        "circle-color": palette.casing,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 3, 1.5, 8, 3],
        "circle-stroke-color": RISK_MATCH,
      },
    });
    map.addLayer({ id: "truck-halo", type: "circle", source: "truck", paint: { "circle-radius": 15, "circle-color": palette.accent, "circle-opacity": 0.22 } });
    map.addLayer({ id: "truck", type: "circle", source: "truck", paint: { "circle-radius": 6.5, "circle-color": palette.accent, "circle-stroke-width": 2.5, "circle-stroke-color": "#ffffff" } });

    syncData(map);
  }

  /** Push the current React state into the map sources. */
  function syncData(map: MapLibreMap) {
    if (!map.getSource("routes")) return;
    const { plan: p, selectedId: id } = latest.current;
    const route = p?.routes.find((r) => r.id === id);
    (map.getSource("routes") as GeoJSONSource).setData(p ? routesFC(p) : EMPTY);
    (map.getSource("segments") as GeoJSONSource).setData(route ? riskSegmentsFC(route) : EMPTY);
    (map.getSource("checkpoints") as GeoJSONSource).setData(route ? checkpointsFC(route) : EMPTY);
    map.setFilter("routes-alt", ["!=", ["get", "id"], id ?? ""]);
    map.setFilter("routes-alt-casing", ["!=", ["get", "id"], id ?? ""]);
    (map.getSource("truck") as GeoJSONSource).setData(truckData());
  }

  function truckData(): GeoJSON.Point | GeoJSON.FeatureCollection {
    const { plan: p, selectedId: id, heatmap: hm, hour: h } = latest.current;
    const route = p?.routes.find((r) => r.id === id);
    if (!route || !p) return EMPTY;
    const zero = hm ? (Date.parse(hm.start) - Date.parse(p.departure)) / 1000 : 0;
    return { type: "Point", coordinates: positionAt(route, zero + h * 3600) };
  }

  // ---- React to state changes ---------------------------------------------
  const appliedTheme = useRef(theme);
  useEffect(() => {
    const map = mapRef.current;
    fxRef.current?.setTheme(theme);
    if (!map || appliedTheme.current === theme) return;
    appliedTheme.current = theme;
    map.setStyle(MAP_STYLES[theme], { diff: false });
  }, [theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getSource("routes")) syncData(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource("heat")) return;
    (map.getSource("heat") as GeoJSONSource).setData(heatData);
    map.setPaintProperty("heat", "heatmap-radius", heatRadius(cellDeg) as ExpressionSpecification);
  }, [heatData, cellDeg]);

  useEffect(() => {
    const map = mapRef.current;
    if (plan && map) map.fitBounds(bounds(plan), { padding: { top: 90, bottom: 150, left: 60, right: 60 }, duration: 900 });
  }, [plan]);

  // Field style: redraw the field image; glow style: toggle the heatmap layer.
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource(FieldLayer.SOURCE)) return;
    fieldRef.current.render(map, heatmap, grid, metric, hour, heatStyle === "field");
    map.setLayoutProperty("heat", "visibility", heatStyle === "glow" ? "visible" : "none");
    fxRef.current?.setWindOnField(heatStyle === "field" && metric === "wind");
  }, [heatmap, grid, metric, hour, heatStyle, theme]);

  // Slider hour or metric: only the heatmap's weight expression changes.
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer("heat")) map.setPaintProperty("heat", "heatmap-weight", ["coalesce", ["get", `${metric}_${hour}`], 0]);
  }, [hour, metric, theme]);

  useEffect(() => {
    const source = mapRef.current?.getSource("truck") as GeoJSONSource | undefined;
    source?.setData(truckData());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, hour, heatmap]);

  useEffect(() => {
    const fx = fxRef.current;
    if (!fx) return;
    if (effects && heatmap) {
      fx.setHour(heatmap, hour);
      fx.start();
    } else fx.stop();
  }, [effects, heatmap, hour]);

  useEffect(() => {
    const map = mapRef.current;
    if (!focus || !map) return;
    map.flyTo({ center: [focus.lon, focus.lat], zoom: Math.max(map.getZoom(), 8), duration: 800 });
    showPopup(map, focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  return <div ref={container} className="map" />;
}
