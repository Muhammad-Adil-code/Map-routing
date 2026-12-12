import type { StyleSpecification } from "maplibre-gl";

export type Theme = "day" | "night" | "satellite";

const esri = (service: string) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`;

const satellite: StyleSpecification = {
  version: 8,
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {
    imagery: {
      type: "raster",
      tiles: [esri("World_Imagery")],
      tileSize: 256,
      maxzoom: 18,
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    },
    roads: { type: "raster", tiles: [esri("Reference/World_Transportation")], tileSize: 256 },
    places: { type: "raster", tiles: [esri("Reference/World_Boundaries_and_Places")], tileSize: 256 },
  },
  layers: [
    { id: "imagery", type: "raster", source: "imagery", paint: { "raster-saturation": -0.2, "raster-brightness-max": 0.85 } },
    { id: "roads", type: "raster", source: "roads", paint: { "raster-opacity": 0.55 } },
    { id: "places", type: "raster", source: "places" },
  ],
};

export const MAP_STYLES: Record<Theme, string | StyleSpecification> = {
  day: "https://tiles.openfreemap.org/styles/liberty",
  night: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  satellite,
};

/** Colours that depend on the basemap. */
export const MAP_PALETTE: Record<Theme, { casing: string; altRoute: string; accent: string; heatOpacity: number }> = {
  day: { casing: "#ffffff", altRoute: "#8a969d", accent: "#0b3d4c", heatOpacity: 0.62 },
  night: { casing: "#0b1012", altRoute: "#6f7c83", accent: "#2bb3a3", heatOpacity: 0.7 },
  satellite: { casing: "#0b1012", altRoute: "#c3ccd1", accent: "#2bb3a3", heatOpacity: 0.62 },
};
