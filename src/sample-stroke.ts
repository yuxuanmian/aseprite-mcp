import { wholeNumber } from "./check.ts";
import type { XY } from "./mask.ts";
import type { Command } from "./path.ts";
import { keyAt, keyHex } from "./raster.ts";
import type { Canvas } from "./raster.ts";
import type { Band } from "./stroke-colors.ts";
import { segments } from "./stroke.ts";

interface Options {
  samples?: number;
  radius?: number;
}
const position = (path: ReturnType<typeof segments>, dist: number): XY => {
  const { lines } = path;
  let low = 0;
  let high = lines.length;
  while (high - low > 1) {
    const i = Math.floor((low + high) / 2);
    if (lines[i].offset <= dist) {
      low = i;
    } else {
      high = i;
    }
  }
  const { x, y, dx, dy, offset, size } = lines[low];
  const t = (dist - offset) / size;
  return [x + t * dx, y + t * dy];
};

const pixel = (cv: Canvas, x: number, y: number) =>
  keyAt(cv.data, (y * cv.width + x) * 4);

// Measure length inside each intersected pixel. Counting pixels alone biases diagonal slices.
const ray = (
  cv: Canvas,
  [x, y]: XY,
  dx: number,
  dy: number,
  radius: number
) => {
  let i = Math.round(x);
  let j = Math.round(y);
  const pieces: Band[] = [];
  let start = 0;
  while (start < radius) {
    if (i < 0 || j < 0 || i >= cv.width || j >= cv.height) {
      return { clipped: true, pieces };
    }
    const u = dx === 0 ? Infinity : (i + Math.sign(dx) * 0.5 - x) / dx;
    const v = dy === 0 ? Infinity : (j + Math.sign(dy) * 0.5 - y) / dy;
    const end = Math.min(u, v, radius);
    if (end - start > 1e-9) {
      const key = pixel(cv, i, j);
      if (!key) {
        return { clipped: false, pieces };
      }
      pieces.push([keyHex(key), end - start]);
    }
    if (u <= v) {
      i += Math.sign(dx);
    }
    if (v <= u) {
      j += Math.sign(dy);
    }
    start = end;
  }
  return { clipped: true, pieces };
};
const measure = (
  cv: Canvas,
  path: ReturnType<typeof segments>,
  at: number,
  radius: number
) => {
  const distance = path.length * at;
  const center = position(path, distance);
  const x = Math.round(center[0]);
  const y = Math.round(center[1]);
  if (!pixel(cv, x, y)) {
    throw new Error(
      `sampleStroke: transparent or unselected center at [${x},${y}]. Place the path inside the reference.`
    );
  }
  const a = position(path, Math.max(0, distance - 0.5));
  const b = position(path, Math.min(path.length, distance + 0.5));
  const dx = a[1] - b[1];
  const dy = b[0] - a[0];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    throw new Error("sampleStroke: undefined normal at a reversal.");
  }
  const left = ray(cv, center, -dx / len, -dy / len, radius);
  const right = ray(cv, center, dx / len, dy / len, radius);
  let width = 0;
  const bands: Band[] = [];
  for (const [hex, size] of [...left.pieces.toReversed(), ...right.pieces]) {
    const previous = bands.at(-1);
    if (previous?.[0] === hex) {
      previous[1] += size;
    } else {
      bands.push([hex, size]);
    }
    width += size;
  }
  if (bands.length > 32 || !width) {
    throw new Error(
      "sampleStroke: expected 1..32 bands. Use a narrower radius or mask."
    );
  }
  for (const band of bands) {
    band[1] /= width;
  }
  const clipped = left.clipped || right.clipped;
  return {
    section: { at, bands, center, clipped },
    width: Math.max(1, Math.min(64, width)),
  };
};

export const sampleStroke = (
  cv: Canvas,
  input: Command[] | XY[],
  options: Options = {}
) => {
  const samples = wholeNumber("samples", options.samples ?? 5, 2);
  const radius = wholeNumber("radius", options.radius ?? 32);
  if (samples > 64 || radius > 32) {
    throw new Error("sampleStroke: use 2..64 samples and radius 1..32.");
  }
  const path = segments(cv, input);
  const slices = Array.from({ length: samples }, (_, i) =>
    measure(cv, path, i / (samples - 1), radius)
  );
  return {
    sections: slices.map((s) => s.section),
    widths: slices.map((s) => s.width),
  };
};
