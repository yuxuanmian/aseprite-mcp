import { clone, point } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";

export interface Anchor {
  from: XY;
  to: XY;
}

export interface DeformOptions {
  anchors: Anchor[];
  radius?: number;
}

const validate = (cv: R.Canvas, { anchors, radius }: DeformOptions) => {
  if (
    !Array.isArray(anchors) ||
    anchors.length < 1 ||
    anchors.length > 64 ||
    anchors.length * cv.width * cv.height > 32_000_000
  ) {
    throw new Error(
      "deform: use 1 to 64 anchors and at most 32 million pixel-anchor pairs."
    );
  }
  if (radius !== undefined && (!Number.isFinite(radius) || radius <= 0)) {
    throw new Error("deform: radius must be positive.");
  }
  const sources = new Set<number>();
  const targets = new Set<number>();
  for (const { from, to } of anchors) {
    const start = point(cv, from);
    const end = point(cv, to);
    if (sources.has(start) || targets.has(end)) {
      throw new Error(
        "deform: source and destination positions must each be unique."
      );
    }
    sources.add(start);
    targets.add(end);
  }
};

// Inverse distance weighting. Fixed anchors contribute to the denominator. The
// extra zero-displacement weight tapers smoothly to the unmodified image.
const projected = (
  x: number,
  y: number,
  anchors: Anchor[],
  range: number,
  reverse: boolean,
  w: number,
  h: number
) => {
  let total = 0;
  let dx = 0;
  let dy = 0;
  let closest = range;
  for (const { from, to } of anchors) {
    const a = reverse ? to : from;
    const b = reverse ? from : to;
    const d = (x - a[0]) ** 2 + (y - a[1]) ** 2;
    if (!d) {
      return b[1] * w + b[0];
    }
    if (d >= range) {
      continue;
    }
    closest = Math.min(closest, d);
    const weight = (1 - d / range) ** 2 / d;
    total += weight;
    dx += (b[0] - a[0]) * weight;
    dy += (b[1] - a[1]) * weight;
  }
  if (!total) {
    return y * w + x;
  }
  const factor = (1 - closest / range) ** 2 / total;
  const u = Math.round(x + dx * factor);
  const v = Math.round(y + dy * factor);
  return u >= 0 && u < w && v >= 0 && v < h ? v * w + u : -1;
};

export const deform = (cv: R.Canvas, options: DeformOptions) => {
  validate(cv, options);
  const { width: w, height: h, data } = cv;
  const { anchors, radius } = options;
  const range = radius === undefined ? Number.POSITIVE_INFINITY : radius ** 2;
  const moved = R.blank(w, h);
  let changed = 0;
  for (let p = 0; p < w * h; p += 1) {
    const x = p % w;
    const y = Math.floor(p / w);
    if (data[p * 4 + 3] && projected(x, y, anchors, range, false, w, h) < 0) {
      throw new Error(
        `deform: (${x}, ${y}) would leave the region. Include more margin or pin the edges.`
      );
    }
    const source = projected(x, y, anchors, range, true, w, h);
    if (source >= 0) {
      const i = source * 4;
      moved.data.set(data.subarray(i, i + 4), p * 4);
    }
    if (R.keyAt(data, p * 4) !== R.keyAt(moved.data, p * 4)) {
      changed += 1;
    }
  }
  cv.data = moved.data;
  return changed;
};

export const shift = (cv: R.Canvas, dx: number, dy: number) => {
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
    throw new TypeError("region.shift: dx and dy must be whole numbers.");
  }
  const moved = clone(cv);
  const count = R.shift(moved, dx, dy);
  if (moved.clipped) {
    throw new Error(
      "region.shift: pixels would leave the region. Include transparent margins."
    );
  }
  cv.data = moved.data;
  return count;
};
