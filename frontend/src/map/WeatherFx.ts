import type { Map as MapLibreMap } from "maplibre-gl";
import type { Heatmap } from "../api/types";
import { buildGrid, sampleGrid, type Grid } from "./data";
import type { Theme } from "./styles";

/**
 * Animated weather drawn above the map on two canvases.
 *
 *  - Wind: streamlines. Particles drift through the forecast wind field
 *    (bilinear between grid cells) and leave fading trails, so lines are long
 *    and follow the flow. The trail canvas is faded a little each frame
 *    instead of cleared, which is what makes the lines.
 *  - Clouds: soft puffy sprites wherever cloud cover is high, drifting with
 *    the wind; darker and denser where it rains or snows.
 *  - Rain and snow: streaks and flakes falling under those clouds.
 *
 * Everything is anchored to lon/lat, so it stays in place as the map moves.
 * Particle counts are capped so frame time does not depend on trip length.
 */

interface Streamline {
  lon: number;
  lat: number;
  age: number;
  life: number;
}

interface Drop {
  kind: "rain" | "snow";
  lon: number;
  lat: number;
  age: number;
  life: number;
  speed: number;
  slant: number;
  size: number;
}

interface CloudPuff {
  lon: number;
  lat: number;
  cover: number; // 0..1
  wet: number; // 0..1 precipitation darkness
  sprite: number;
  phase: number;
  scale: number;
}

interface Field {
  grid: Grid;
  u: Float32Array; // eastward wind, mph
  v: Float32Array; // northward wind, mph
}

const MAX_STREAMLINES = 700;
const MAX_DROPS = 800;
const MAX_CLOUDS = 4;
const TURBULENCE = 0.6; // swirl strength relative to the wind speed
const TRAIL_FADE = 0.965; // fraction of the trail kept per frame (~60 fps); higher = longer lines
const DEG = Math.PI / 180;

const PALETTE: Record<Theme, { wind: string; rain: string; snow: string; snowEdge: string; cloud: [number, number, number]; storm: [number, number, number] }> = {
  day: { wind: "rgba(22, 34, 44, 0.42)", rain: "rgba(38, 92, 168, 0.8)", snow: "#ffffff", snowEdge: "rgba(30,41,48,0.7)", cloud: [250, 251, 253], storm: [120, 132, 145] },
  night: { wind: "rgba(235, 242, 245, 0.6)", rain: "rgba(150, 196, 255, 0.85)", snow: "#ffffff", snowEdge: "rgba(0,0,0,0.35)", cloud: [205, 214, 222], storm: [112, 124, 136] },
  satellite: { wind: "rgba(255, 255, 255, 0.65)", rain: "rgba(170, 210, 255, 0.9)", snow: "#ffffff", snowEdge: "rgba(0,0,0,0.5)", cloud: [245, 247, 250], storm: [128, 138, 150] },
};

export class WeatherFx {
  private map: MapLibreMap;
  private trails: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private trailCtx: CanvasRenderingContext2D;
  private ctx: CanvasRenderingContext2D;
  private field: Field | null = null;
  private source: Heatmap | null = null; // the trip the current lines belong to
  private streamlines: Streamline[] = [];
  private drops: Drop[] = [];
  private clouds: CloudPuff[] = [];
  private windyCells: Heatmap["cells"] = []; // where streamlines respawn this hour
  private sprites: HTMLCanvasElement[];
  private theme: Theme = "day";
  private windOnField = false;
  private frame = 0;
  private last = 0;
  private running = false;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(map: MapLibreMap) {
    this.map = map;
    this.trails = this.makeCanvas("weather-trails");
    this.overlay = this.makeCanvas("weather-fx");
    this.trailCtx = this.trails.getContext("2d")!;
    this.ctx = this.overlay.getContext("2d")!;
    this.sprites = [0, 1, 2].map(makeCloudSprite);
    this.resize();
    map.on("resize", this.resize);
    map.on("move", this.clearTrails);
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    this.clearTrails();
  }

  /** Brighter streamlines when they sit on top of the coloured wind field. */
  setWindOnField(on: boolean) {
    this.windOnField = on;
  }

  /** Rebuild particles for one forecast hour. */
  setHour(heatmap: Heatmap | null, hour: number) {
    // A new trip starts fresh; a new hour of the same trip keeps the lines flowing.
    const sameTrip = heatmap !== null && heatmap === this.source;
    this.source = heatmap;
    if (!sameTrip) {
      this.streamlines = [];
      this.clearTrails();
    }
    this.drops = [];
    this.clouds = [];
    this.field = null;
    if (!heatmap?.cells.length) return;

    const grid = buildGrid(heatmap);
    const n = heatmap.cells.length;
    const u = new Float32Array(n);
    const v = new Float32Array(n);
    heatmap.cells.forEach((cell, i) => {
      // Meteorological direction is where wind comes FROM; flow goes the other way.
      const toward = (cell.wind_dir[hour] + 180) * DEG;
      u[i] = Math.sin(toward) * cell.wind[hour];
      v[i] = Math.cos(toward) * cell.wind[hour];
    });
    this.field = { grid, u, v };

    // Streamlines: density follows wind speed, so calm areas stay quiet.
    this.windyCells = heatmap.cells.filter((c) => c.wind[hour] >= 8);
    // Existing lines carry on and simply follow the new wind; lines that end up
    // in calm air respawn on their own. Only the count is adjusted.
    const count = Math.min(MAX_STREAMLINES, this.windyCells.length * 2);
    if (this.streamlines.length > count) this.streamlines.length = count;
    while (this.streamlines.length < count) {
      const line = { lon: 0, lat: 0, age: 0, life: 0 };
      this.respawn(line);
      line.age = Math.random() * line.life;
      this.streamlines.push(line);
    }

    // Clouds and precipitation.
    const candidates: { cell: (typeof heatmap.cells)[number]; cover: number; wet: number; score: number }[] = [];
    const dropDemand: { cell: (typeof heatmap.cells)[number]; kind: "rain" | "snow"; weight: number }[] = [];
    for (const cell of heatmap.cells) {
      const rain = cell.rain[hour];
      const snow = cell.snow[hour];
      const wet = Math.max(Math.min(1, rain / 0.3), Math.min(1, snow / 1.5));
      const cover = Math.max((cell.cloud?.[hour] ?? 0) / 100, rain >= 0.02 || snow >= 0.1 ? 0.75 : 0);
      if (cover >= 0.7 || wet > 0.1) candidates.push({ cell, cover, wet, score: cover + wet * 2 });
      if (rain >= 0.02) dropDemand.push({ cell, kind: "rain", weight: 3 + Math.min(1, rain / 0.4) * 11 });
      if (snow >= 0.1) dropDemand.push({ cell, kind: "snow", weight: 3 + Math.min(1, snow / 1.5) * 8 });
    }
    // Only a few clouds, at the wettest / most overcast spots and well apart,
    // so they mark the weather without covering the map.
    candidates.sort((x, y) => y.score - x.score);
    const spacing = grid.cell * 6;
    for (const c of candidates) {
      if (this.clouds.length >= MAX_CLOUDS) break;
      if (this.clouds.some((p) => Math.hypot(p.lon - c.cell.lon, p.lat - c.cell.lat) < spacing)) continue;
      this.clouds.push({
        lon: c.cell.lon,
        lat: c.cell.lat,
        cover: c.cover,
        wet: c.wet,
        sprite: this.clouds.length % this.sprites.length,
        // Seeded by position so a cloud keeps its look from hour to hour.
        phase: hash(c.cell.lon, c.cell.lat),
        scale: 2.2 + hash(c.cell.lat, c.cell.lon) * 0.6,
      });
    }

    const total = dropDemand.reduce((sum, d) => sum + d.weight, 0);
    const scale = total > MAX_DROPS ? MAX_DROPS / total : 1;
    for (const { cell, kind, weight } of dropDemand) {
      const slant = Math.max(-0.4, Math.min(0.4, Math.sin((cell.wind_dir[hour] + 180) * DEG) * cell.wind[hour] / 70));
      for (let i = 0; i < Math.max(1, Math.round(weight * scale)); i++) {
        const drop: Drop = {
          kind,
          lon: cell.lon + (Math.random() - 0.5) * grid.cell * 1.4,
          lat: cell.lat + (Math.random() - 0.5) * grid.cell * 1.4,
          age: 0,
          life: kind === "rain" ? 0.35 + Math.random() * 0.3 : 2.5 + Math.random() * 2,
          speed: kind === "rain" ? 160 + Math.random() * 90 : 12 + Math.random() * 12,
          slant,
          size: kind === "rain" ? 11 + Math.random() * 8 : 2.4 + Math.random() * 1.8,
        };
        drop.age = Math.random() * drop.life;
        this.drops.push(drop);
      }
    }
    // Shuffled, so thinning out at low zoom (drawing only the first N) is even.
    for (let i = this.drops.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.drops[i], this.drops[j]] = [this.drops[j], this.drops[i]];
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.clearTrails();
  }

  destroy() {
    this.stop();
    this.map.off("resize", this.resize);
    this.map.off("move", this.clearTrails);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.trails.remove();
    this.overlay.remove();
  }

  // ---------------------------------------------------------------------------

  private makeCanvas(className: string) {
    const canvas = document.createElement("canvas");
    canvas.className = className;
    this.map.getContainer().appendChild(canvas);
    return canvas;
  }

  private respawn(line: Streamline) {
    const cells = this.windyCells;
    if (!cells.length) return;
    const cell = cells[Math.floor(Math.random() * cells.length)];
    const size = this.field?.grid.cell ?? 0.3;
    line.lon = cell.lon + (Math.random() - 0.5) * size;
    line.lat = cell.lat + (Math.random() - 0.5) * size;
    line.age = 0;
    line.life = 3 + Math.random() * 4;
  }

  private clearTrails = () => {
    this.trailCtx.clearRect(0, 0, this.trails.width, this.trails.height);
  };

  private onVisibility = () => {
    if (document.hidden) cancelAnimationFrame(this.frame);
    else if (this.running) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  };

  private resize = () => {
    const { clientWidth, clientHeight } = this.map.getContainer();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    for (const [canvas, ctx] of [[this.trails, this.trailCtx], [this.overlay, this.ctx]] as const) {
      canvas.width = clientWidth * ratio;
      canvas.height = clientHeight * ratio;
      canvas.style.width = `${clientWidth}px`;
      canvas.style.height = `${clientHeight}px`;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
  };

  private tick = (now: number) => {
    if (!this.running) return;
    const dt = this.reducedMotion ? 0 : Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.drawStreamlines(dt, now / 1000);
    this.drawOverlay(dt, now / 1000);
    this.frame = requestAnimationFrame(this.tick);
  };

  private drawStreamlines(dt: number, seconds: number) {
    const { trailCtx: ctx, map, field } = this;
    const width = this.trails.clientWidth;
    const height = this.trails.clientHeight;

    // Fade what is already there; this is what turns moving points into lines.
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = `rgba(0,0,0,${Math.pow(TRAIL_FADE, dt * 60)})`;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
    if (!field || !this.streamlines.length || dt === 0) return;
    const detail = this.detail();
    if (detail === 0) return;

    const zoom = map.getZoom();
    const degPerPx = 360 / (512 * Math.pow(2, zoom));
    ctx.strokeStyle = this.windOnField ? "rgba(255,255,255,0.85)" : PALETTE[this.theme].wind;
    ctx.lineWidth = (this.windOnField ? 1.4 : 1.25) * (0.6 + 0.4 * detail);
    ctx.globalAlpha = detail;
    ctx.lineCap = "round";
    ctx.beginPath();
    const visible = Math.ceil(this.streamlines.length * detail);
    for (let i = 0; i < visible; i++) {
      const line = this.streamlines[i];
      line.age += dt;
      const u = sampleGrid(field.grid, field.u, line.lon, line.lat);
      const v = sampleGrid(field.grid, field.v, line.lon, line.lat);
      if (line.age > line.life || u === null || v === null || Math.hypot(u, v) < 3) {
        this.respawn(line);
        continue;
      }
      // Add slowly evolving swirls so lines meander around the forecast direction.
      const speed = Math.hypot(u, v);
      const [su, sv] = swirl(line.lon, line.lat, seconds, field.grid.cell);
      const flowU = u + speed * TURBULENCE * su;
      const flowV = v + speed * TURBULENCE * sv;
      // Screen speed grows with wind speed but not with zoom, like common wind maps.
      const pxPerSecPerMph = 2.6;
      const dx = flowU * pxPerSecPerMph * dt;
      const dy = flowV * pxPerSecPerMph * dt;
      const before = map.project([line.lon, line.lat]);
      line.lon += dx * degPerPx;
      line.lat += dy * degPerPx * Math.cos(line.lat * DEG);
      const after = map.project([line.lon, line.lat]);
      if (after.x < -20 || after.y < -20 || after.x > width + 20 || after.y > height + 20) continue;
      ctx.moveTo(before.x, before.y);
      ctx.lineTo(after.x, after.y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawOverlay(dt: number, seconds: number) {
    const { ctx, map } = this;
    const width = this.overlay.clientWidth;
    const height = this.overlay.clientHeight;
    ctx.clearRect(0, 0, width, height);
    const colors = PALETTE[this.theme];
    const zoom = map.getZoom();
    const zoomScale = Math.min(1.7, Math.max(0.3, (zoom - 3) / 3.5));
    const cellPx = this.cellPixels();
    const detail = this.detail();
    if (detail === 0) return;

    // Clouds: tinted sprites, gently drifting and breathing.
    for (const puff of this.clouds) {
      const drift = ((seconds * 0.04 + puff.phase) % 1) - 0.5;
      const p = map.project([puff.lon + drift * 0.25 * (this.field?.grid.cell ?? 0.3), puff.lat]);
      const r = cellPx * puff.scale;
      if (p.x < -r || p.y < -r || p.x > width + r || p.y > height + r) continue;
      const [cr, cg, cb] = mix(colors.cloud, colors.storm, puff.wet);
      // Kept translucent so routes and checkpoints always show through.
      ctx.globalAlpha = detail * (0.3 + puff.wet * 0.2) * (0.9 + 0.1 * Math.sin(seconds * 0.6 + puff.phase * 6));
      ctx.drawImage(tinted(this.sprites[puff.sprite], cr, cg, cb), p.x - r, p.y - r * 0.62, r * 2, r * 1.24);
    }
    ctx.globalAlpha = 1;

    ctx.lineCap = "round";
    const visibleDrops = Math.ceil(this.drops.length * detail * detail);
    for (let i = 0; i < visibleDrops; i++) {
      const drop = this.drops[i];
      drop.age += dt;
      if (drop.age > drop.life) drop.age -= drop.life;
      const base = map.project([drop.lon, drop.lat]);
      if (base.x < -40 || base.y < -40 || base.x > width + 40 || base.y > height + 40) continue;
      const fall = drop.age * drop.speed * zoomScale;
      const fade = Math.sin((drop.age / drop.life) * Math.PI);
      if (drop.kind === "rain") {
        const x = base.x + drop.slant * fall;
        const y = base.y + fall;
        const len = drop.size * zoomScale;
        ctx.strokeStyle = colors.rain;
        ctx.globalAlpha = detail * (0.3 + fade * 0.7);
        ctx.lineWidth = 0.8 + 0.6 * detail;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - drop.slant * len, y - len);
        ctx.stroke();
      } else {
        const sway = Math.sin(drop.age * 2.4 + drop.lon * 50) * 5 * zoomScale;
        ctx.globalAlpha = detail * (0.45 + fade * 0.55);
        ctx.fillStyle = colors.snow;
        ctx.strokeStyle = colors.snowEdge;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(base.x + sway + drop.slant * fall, base.y + fall, drop.size * zoomScale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** On-screen width of one grid cell at the current zoom. */
  private cellPixels(): number {
    const size = this.field?.grid.cell ?? 0.3;
    const center = this.map.getCenter();
    const a = this.map.project([center.lng, center.lat]);
    const b = this.map.project([center.lng + size, center.lat]);
    return Math.abs(b.x - a.x);
  }

  /**
   * 0..1: how much animation the current zoom can carry. Zoomed far out a grid
   * cell is only a few pixels wide, so pixel-sized rain, snow and wind would
   * swamp the map: they thin out and fade, and disappear at continent scale.
   */
  private detail(): number {
    const cellPx = this.cellPixels();
    return Math.min(1, Math.max(0, (cellPx - 8) / 10));
  }
}

/**
 * Divergence-free "curl noise": the rotated gradient of a smooth stream
 * function made of a few drifting sine waves. Adding it to the wind makes
 * streamlines weave and curl like real gusty flow without bunching up,
 * while the average direction stays the forecast's. Returns a vector of
 * roughly unit size.
 */
function swirl(lon: number, lat: number, t: number, cell: number): [number, number] {
  const k = (2 * Math.PI) / (cell * 2.4); // one swirl every ~2.4 grid cells
  const a = k * lon + t * 0.35;
  const b = k * 1.3 * lat - t * 0.25;
  const c = k * (0.6 * lon + 1.7 * lat) + t * 0.5;
  // psi = sin(a)·cos(b) + 0.5·sin(c);  velocity = (dpsi/dlat, -dpsi/dlon) / k
  const dPsiDLat = -Math.sin(a) * Math.sin(b) * 1.3 + 0.5 * Math.cos(c) * 1.7;
  const dPsiDLon = Math.cos(a) * Math.cos(b) + 0.5 * Math.cos(c) * 0.6;
  return [dPsiDLat, -dPsiDLon];
}

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t].map(Math.round) as [number, number, number];
}

/** Recolour a white sprite; results are cached per colour (only a few distinct tints occur). */
const tintCache = new Map<string, HTMLCanvasElement>();
function tinted(sprite: HTMLCanvasElement, r: number, g: number, b: number): HTMLCanvasElement {
  // Quantise so the cache stays small.
  const q = (n: number) => Math.round(n / 12) * 12;
  const key = `${sprite.dataset.id}:${q(r)},${q(g)},${q(b)}`;
  let canvas = tintCache.get(key);
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.width = sprite.width;
    canvas.height = sprite.height;
    const ctx = canvas.getContext("2d")!;
    // Multiply keeps the sprite's own shading; destination-in restores its alpha.
    ctx.drawImage(sprite, 0, 0);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `rgb(${q(r)},${q(g)},${q(b)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(sprite, 0, 0);
    tintCache.set(key, canvas);
  }
  return canvas;
}

/**
 * A puffy cloud: overlapping soft blobs on a flatter base, lit from the top
 * and shaded underneath. Three seeds give some variety.
 */
function makeCloudSprite(seed: number): HTMLCanvasElement {
  const w = 192;
  const h = 120;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.dataset.id = String(seed);
  const ctx = canvas.getContext("2d")!;
  let state = seed * 9301 + 49297;
  const rand = () => ((state = (state * 9301 + 49297) % 233280) / 233280);

  const blobs: [number, number, number][] = [];
  const count = 6 + Math.floor(rand() * 3);
  for (let i = 0; i < count; i++) {
    const x = 0.22 + (i / (count - 1)) * 0.56 + (rand() - 0.5) * 0.06;
    const top = 1 - Math.abs(x - 0.5) * 1.6; // taller in the middle
    blobs.push([x * w, (0.62 - top * 0.18 - rand() * 0.06) * h, (0.16 + top * 0.12 + rand() * 0.05) * h]);
  }
  for (const [x, y, r] of blobs) {
    const g = ctx.createRadialGradient(x, y - r * 0.3, r * 0.1, x, y, r * 1.25);
    g.addColorStop(0, "rgba(255,255,255,0.95)");
    g.addColorStop(0.45, "rgba(248,250,252,0.75)");
    g.addColorStop(1, "rgba(236,240,245,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.25, 0, Math.PI * 2);
    ctx.fill();
  }
  // Flat, slightly shaded base.
  const base = ctx.createLinearGradient(0, h * 0.55, 0, h * 0.85);
  base.addColorStop(0, "rgba(206,214,223,0.55)");
  base.addColorStop(1, "rgba(190,200,211,0)");
  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.ellipse(w / 2, h * 0.66, w * 0.34, h * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

/** Stable pseudo-random number in [0, 1) for a position. */
function hash(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}
