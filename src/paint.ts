import { wholeNumber } from "./check.ts";
import { parseHex, rgbToOklab, rgbToOklch, oklchToRgb } from "./color.ts";
import type { Oklch } from "./color.ts";
import { pair, replacePixels } from "./geometry.ts";
import { boundsOf, clone } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";

const unit = (n: number) => {
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error("Expected a number from 0 to 1.");
  }
  return n;
};
const rgb = (hex: string): Oklch => {
  const [r, g, b, a] = parseHex(hex);
  if (!a) {
    throw new Error("Use visible paint colors.");
  }
  return [r, g, b];
};
const palette = (colors: string[], min = 1) => {
  if (!Array.isArray(colors) || colors.length < min || colors.length > 64) {
    throw new Error(`Supply ${min} to 64 colors.`);
  }
  return colors.map(rgb);
};
type Paint = (x: number, y: number, i: number) => number[] | undefined;
const paint = (cv: R.Canvas, fn: Paint) => {
  const out = clone(cv);
  for (let p = 0; p < cv.width * cv.height; p += 1) {
    if (!cv.data[4 * p + 3]) {
      continue;
    }
    const color = fn(p % cv.width, Math.floor(p / cv.width), 4 * p);
    if (color) {
      out.data.set(color, p * 4);
    }
  }
  return replacePixels(cv, out);
};
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const direction = (p: XY) => {
  const [x, y] = pair(p, "direction");
  if (!Math.hypot(x, y)) {
    throw new Error("Use a nonzero direction.");
  }
  return [x, y];
};
export const shade = (
  cv: R.Canvas,
  {
    light = [-1, -1],
    strength = 0.16,
    steps = 4,
    colors,
  }: { light?: XY; strength?: number; steps?: number; colors?: string[] } = {}
) => {
  const ramp = colors ? palette(colors, 2) : undefined;
  const n = ramp?.length ?? wholeNumber("steps", steps, 2);
  if (n > 64) {
    throw new Error("Use at most 64 steps.");
  }
  unit(strength);
  const [dx, dy] = direction(light);
  const bounds = boundsOf(cv, null);
  if (!bounds) {
    return 0;
  }
  const [x, y, w, h] = bounds;
  const span = Math.abs(dx) * (w - 1) + Math.abs(dy) * (h - 1);
  const start = Math.min(0, dx * (w - 1)) + Math.min(0, dy * (h - 1));
  return paint(cv, (i, j, p) => {
    const level = Math.round(
      (span ? ((i - x) * dx + (j - y) * dy - start) / span : 0.5) * (n - 1)
    );
    if (ramp) {
      return ramp[level];
    }
    const [l, c, hue] = rgbToOklch(cv.data[p], cv.data[p + 1], cv.data[p + 2]);
    return oklchToRgb(
      clamp(l + strength * ((2 * level) / (n - 1) - 1)),
      c,
      hue
    );
  });
};
// Depth from the silhouette. A directional pass colors only edges facing the light.
export const border = (cv: R.Canvas, colors: string[], light?: XY) => {
  const ramp = palette(colors);
  const dirs = light
    ? [direction(light)]
    : [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ];
  if (cv.width * cv.height * dirs.length * ramp.length > 64_000_000) {
    throw new Error("Use fewer border bands.");
  }
  const w = cv.width;
  const h = cv.height;
  const out = clone(cv);
  let live = Uint8Array.from({ length: w * h }, (_, p) =>
    Number(cv.data[p * 4 + 3] > 0)
  );
  for (const color of ramp) {
    const previous = live;
    const next = new Uint8Array(previous);
    for (let p = 0; p < live.length; p += 1) {
      if (!live[p]) {
        continue;
      }
      const x = p % w;
      const y = Math.floor(p / w);
      const edge = dirs.some(([u, v]) => {
        const i = x + Math.sign(u);
        const j = y + Math.sign(v);
        return i < 0 || j < 0 || i >= w || j >= h || !previous[j * w + i];
      });
      if (edge) {
        next[p] = 0;
        out.data.set(color, p * 4);
      }
    }
    live = next;
  }
  return replacePixels(cv, out);
};
export const texture = (
  cv: R.Canvas,
  o: { colors: string[]; density?: number; seed?: number }
) => {
  const colors = palette(o.colors);
  const density = unit(o.density ?? 0.2);
  const seed = wholeNumber("seed", o.seed ?? 1, 0);
  // Position-based deterministic hash, independent of how many preceding pixels were visible.
  return paint(cv, (x, y) => {
    // The hash deliberately mixes unsigned 32-bit words.
    /* oxlint-disable no-bitwise */
    let h = Math.imul(x, 374_761_393) + Math.imul(y, 668_265_263) + seed;
    h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
    const v = ((h ^ (h >>> 16)) >>> 0) / 4_294_967_296;
    /* oxlint-enable no-bitwise */
    return v < density
      ? colors[Math.floor((v / density) * colors.length)]
      : undefined;
  });
};
export const paletteGroups = (
  cv: R.Canvas,
  { bins = 12, limit = 128 }: { bins?: number; limit?: number } = {}
) => {
  if (wholeNumber("bins", bins) > 48 || wholeNumber("limit", limit) > 512) {
    throw new Error("Use at most 48 hue bins and 512 colors.");
  }
  const groups = new Map<number, { color: string; l: number }[]>();
  for (const color of R.colors(cv, limit)) {
    const [l, c, h] = rgbToOklch(...rgb(color));
    const key = c < 0.03 ? -1 : Math.round((h * bins) / 360) % bins;
    const group = groups.get(key) ?? [];
    group.push({ color, l });
    groups.set(key, group);
  }
  return Array.from(groups, ([key, items]) => ({
    colors: items.toSorted((a, b) => a.l - b.l).map((item) => item.color),
    hue: key < 0 ? null : (key * 360) / bins,
  }));
};
const mix = (a: Oklch, b: Oklch, t: number): Oklch => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const project = (p: Oklch, from: Oklch[]) => {
  let distance = Infinity;
  let pos = 0;
  for (let i = 1; i < from.length; i += 1) {
    const a = from[i - 1];
    const b = from[i];
    const v = b.map((n, j) => n - a[j]);
    const len = v.reduce((acc, n) => acc + n * n, 0);
    if (!len) {
      throw new Error("Consecutive source colors must differ.");
    }
    const t = clamp(v.reduce((acc, n, j) => acc + n * (p[j] - a[j]), 0) / len);
    const q = mix(a, b, t);
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (d < distance) {
      distance = d;
      pos = (i - 1 + t) / (from.length - 1);
    }
  }
  return { distance, pos };
};
const lab = (r: Oklch) => rgbToOklab(...r);
export const remapRamp = (
  cv: R.Canvas,
  o: {
    from: string[];
    to: string[];
    preserveLightness?: boolean;
    tolerance?: number;
  }
) => {
  const from = palette(o.from, 2).map(lab);
  const to = palette(o.to, 2).map(lab);
  const tolerance = unit(o.tolerance ?? 0.05);
  if (cv.width * cv.height * from.length > 64_000_000) {
    throw new Error("Use a smaller source ramp or region.");
  }
  const cache = new Map<number, Oklch | null>();
  return paint(cv, (_x, _y, i) => {
    const k = R.keyAt(cv.data, i);
    if (cache.has(k)) {
      return cache.get(k) ?? undefined;
    }
    const p = rgbToOklab(cv.data[i], cv.data[i + 1], cv.data[i + 2]);
    const { distance, pos } = project(p, from);
    if (distance > tolerance) {
      cache.set(k, null);
      return;
    }
    const f = pos * (to.length - 1);
    const j = Math.min(to.length - 2, Math.floor(f));
    const [l, a, b] = mix(to[j], to[j + 1], f - j);
    const color = oklchToRgb(
      o.preserveLightness ? p[0] : l,
      Math.hypot(a, b),
      (Math.atan2(b, a) * 180) / Math.PI
    );
    cache.set(k, color);
    return color;
  });
};
