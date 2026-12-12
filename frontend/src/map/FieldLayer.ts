import type { ImageSource, Map as MapLibreMap } from "maplibre-gl";
import type { Heatmap } from "../api/types";
import type { Grid, Metric } from "./data";
import { SCALES, colorAt } from "./palettes";

const UPSCALE = 12; // output pixels per grid cell
const BLANK = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * A continuous weather "field" for one metric and hour, like a forecast map.
 *
 * One pixel per grid cell is painted with the metric's colour scale, then
 * drawn scaled up with smoothing and a light blur. The result goes into a
 * MapLibre image source, so it pans and zooms with the map on the GPU.
 */
export class FieldLayer {
  static readonly SOURCE = "field";
  static readonly LAYER = "field";

  private small = document.createElement("canvas");
  private large = document.createElement("canvas");

  /** Add the (empty) source and layer to the current style. */
  install(map: MapLibreMap, beforeId: string | undefined, opacity: number) {
    if (map.getSource(FieldLayer.SOURCE)) return;
    map.addSource(FieldLayer.SOURCE, {
      type: "image",
      url: BLANK,
      coordinates: [[-100, 40.001], [-99.999, 40.001], [-99.999, 40], [-100, 40]],
    });
    map.addLayer(
      {
        id: FieldLayer.LAYER,
        type: "raster",
        source: FieldLayer.SOURCE,
        paint: { "raster-opacity": opacity, "raster-fade-duration": 0, "raster-resampling": "linear" },
      },
      beforeId,
    );
  }

  render(map: MapLibreMap, heatmap: Heatmap | null, grid: Grid | null, metric: Metric, hour: number, visible: boolean) {
    const source = map.getSource(FieldLayer.SOURCE) as ImageSource | undefined;
    if (!source) return;
    map.setLayoutProperty(FieldLayer.LAYER, "visibility", visible && heatmap && grid ? "visible" : "none");
    if (!visible || !heatmap || !grid) return;

    const { cols, rows, index, cell, minLon, minLat } = grid;
    const scale = SCALES[metric];
    this.small.width = cols;
    this.small.height = rows;
    const ctx = this.small.getContext("2d")!;
    const image = ctx.createImageData(cols, rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = index[row * cols + col];
        if (i < 0) continue;
        const [r, g, b, a] = colorAt(scale, heatmap.cells[i][metric][hour]);
        // Canvas rows go top-down; grid rows go south-north.
        const p = ((rows - 1 - row) * cols + col) * 4;
        image.data[p] = r;
        image.data[p + 1] = g;
        image.data[p + 2] = b;
        image.data[p + 3] = a * 255;
      }
    }
    ctx.putImageData(image, 0, 0);

    this.large.width = cols * UPSCALE;
    this.large.height = rows * UPSCALE;
    const out = this.large.getContext("2d")!;
    out.clearRect(0, 0, this.large.width, this.large.height);
    out.imageSmoothingEnabled = true;
    out.imageSmoothingQuality = "high";
    out.filter = `blur(${UPSCALE * 0.45}px)`;
    out.drawImage(this.small, 0, 0, this.large.width, this.large.height);

    // Cells are centred on lattice points, so the image extends half a cell beyond them.
    const west = minLon - cell / 2;
    const east = minLon + (cols - 0.5) * cell;
    const south = minLat - cell / 2;
    const north = minLat + (rows - 0.5) * cell;
    source.updateImage({
      // A fresh ImageData each time so MapLibre always re-uploads the texture.
      image: out.getImageData(0, 0, this.large.width, this.large.height),
      coordinates: [[west, north], [east, north], [east, south], [west, south]],
    } as Parameters<ImageSource["updateImage"]>[0]);
  }
}
