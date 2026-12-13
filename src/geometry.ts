import { point } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";

export interface Affine {
  pivot?: XY;
  rotate?: number;
  scale?: number | XY;
  translate?: XY;
  shear?: XY;
  flip?: R.Flip;
}
export const pair = (p: XY, label: string): XY => {
  if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) {
    throw new Error(`${label} must be a pair of finite numbers.`);
  }
  return p;
};
const matrix = (o: Affine) => {
  const degrees = o.rotate ?? 0;
  const [sx, sy] = pair(
    typeof o.scale === "number" ? [o.scale, o.scale] : (o.scale ?? [1, 1]),
    "scale"
  );
  const [kx, ky] = pair(o.shear ?? [0, 0], "shear");
  if (
    !Number.isFinite(degrees) ||
    sx <= 0 ||
    sy <= 0 ||
    (o.flip !== undefined && !["h", "v", "hv"].includes(o.flip))
  ) {
    throw new Error("Invalid rotation, scale or flip.");
  }
  const angle = ((degrees % 360) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const ax = o.flip?.includes("h") ? -sx : sx;
  const ay = o.flip?.includes("v") ? -sy : sy;
  const a = ax * (cos - sin * ky);
  const b = ay * (cos * kx - sin);
  const c = ax * (sin + cos * ky);
  const d = ay * (sin * kx + cos);
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) {
    throw new Error("Singular transform.");
  }
  return { a, b, c, d, det };
};
export const replacePixels = (dest: R.Canvas, src: R.Canvas) => {
  let changes = 0;
  for (let i = 0; i < src.data.length; i += 4) {
    if (R.keyAt(dest.data, i) !== R.keyAt(src.data, i)) {
      changes += 1;
    }
  }
  dest.data = src.data;
  return changes;
};
// Pixel centres use integer coordinates. Check forward displacement before inverse sampling.
export const transform = (cv: R.Canvas, o: Affine) => {
  const { width: w, height: h, data } = cv;
  const [px, py] = pair(o.pivot ?? [(w - 1) / 2, (h - 1) / 2], "pivot");
  const [dx, dy] = pair(o.translate ?? [0, 0], "translate");
  const { a, b, c, d, det } = matrix(o);
  const next = R.blank(w, h);
  const sampled = new Uint8Array(w * h);
  const within = (u: number, v: number) => u >= 0 && v >= 0 && u < w && v < h;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = 4 * (y * w + x);
      const u = x - px;
      const v = y - py;
      if (
        data[i + 3] &&
        !within(
          Math.round(a * u + b * v + px + dx),
          Math.round(c * u + d * v + py + dy)
        )
      ) {
        throw new Error(
          "transform: visible pixels would leave the region. Add padding."
        );
      }
      const sx = Math.round((d * (u - dx) - b * (v - dy)) / det + px);
      const sy = Math.round((a * (v - dy) - c * (u - dx)) / det + py);
      if (within(sx, sy)) {
        const p = 4 * (sy * w + sx);
        sampled[sy * w + sx] = 1;
        next.data.set(data.subarray(p, p + 4), i);
      }
    }
  }
  // A 45-degree turn can miss an isolated pixel entirely. Restore missed samples
  // in empty destinations for non-shrinking transforms, never overwriting a sampled color.
  if (Math.abs(det) >= 1 - 1e-9) {
    for (let p = 0; p < sampled.length; p += 1) {
      if (sampled[p] || !data[p * 4 + 3]) {
        continue;
      }
      const u = (p % w) - px;
      const v = Math.floor(p / w) - py;
      const target =
        4 *
        (Math.round(c * u + d * v + py + dy) * w +
          Math.round(a * u + b * v + px + dx));
      if (!next.data[target + 3]) {
        next.data.set(data.subarray(p * 4, p * 4 + 4), target);
      }
    }
  }
  return replacePixels(cv, next);
};
type Edge = "top" | "bottom" | "left" | "right";
const vertical = (side: Edge) => {
  if (!["top", "bottom", "left", "right"].includes(side)) {
    throw new Error("Unknown contour side.");
  }
  return side === "top" || side === "bottom";
};
const transpose = (cv: R.Canvas) => {
  const dst = R.blank(cv.height, cv.width);
  const src = new Uint32Array(
    cv.data.buffer,
    cv.data.byteOffset,
    cv.width * cv.height
  );
  const out = new Uint32Array(dst.data.buffer);
  for (let i = 0; i < src.length; i += 1) {
    out[(i % cv.width) * cv.height + Math.floor(i / cv.width)] = src[i];
  }
  return dst;
};
export const adjustContour = (
  cv: R.Canvas,
  o: { side: Edge; offsets: R.RowOffsets }
) => {
  const swap = vertical(o.side);
  const target = swap ? transpose(cv) : cv;
  const side = o.side === "top" || o.side === "left" ? "left" : "right";
  const count = R.reshape(target, { [side]: o.offsets, span: "row" });
  if (swap) {
    cv.data = transpose(target).data;
  }
  return count;
};
// Simplify each unbroken run independently, preserving both end points.
const simplify = (points: XY[], tolerance: number) => {
  if (!tolerance || points.length < 3) {
    return points;
  }
  const stack = [[0, points.length - 1]];
  const keep = new Set([0, points.length - 1]);
  while (stack.length) {
    const [i, j] = stack.pop() as number[];
    const [x, y] = points[i];
    const dx = points[j][0] - x;
    const dy = points[j][1] - y;
    let best = tolerance * Math.hypot(dx, dy);
    let pos = -1;
    for (let k = i + 1; k < j; k += 1) {
      const err = Math.abs(dx * (points[k][1] - y) - dy * (points[k][0] - x));
      if (err > best) {
        pos = k;
        best = err;
      }
    }
    if (pos >= 0) {
      keep.add(pos);
      stack.push([i, pos], [pos, j]);
    }
  }
  return points.filter((_, i) => keep.has(i));
};
export const contour = (
  cv: R.Canvas,
  { side = "bottom", simplify: t = 0 }: { side?: Edge; simplify?: number } = {}
) => {
  if (!Number.isFinite(t) || t < 0) {
    throw new Error("Invalid simplify tolerance.");
  }
  const swap = vertical(side);
  const runs: XY[][] = [];
  let path: XY[] = [];
  for (const [i, span] of R.visibleSpans(
    swap ? transpose(cv) : cv,
    "row"
  ).entries()) {
    if (!span) {
      path = [];
      continue;
    }
    if (!path.length) {
      runs.push(path);
    }
    const j = span[side === "top" || side === "left" ? 0 : 1];
    path.push(swap ? [i, j] : [j, i]);
  }
  return runs.map((p) => simplify(p, t));
};
export const mirror = (
  cv: R.Canvas,
  o: { axis: "x" | "y"; at?: number; from?: "low" | "high" }
) => {
  const horizontal = o.axis === "x";
  const size = horizontal ? cv.width : cv.height;
  const at = o.at ?? (size - 1) / 2;
  if (
    !["x", "y"].includes(o.axis) ||
    !["low", "high"].includes(o.from ?? "low") ||
    !Number.isInteger(at * 2) ||
    at < 0 ||
    at >= size
  ) {
    throw new Error(
      "mirror: use an integer or half-pixel axis inside the region."
    );
  }
  const next = R.blank(cv.width, cv.height);
  next.data.set(cv.data);
  for (let i = 0; i < cv.width * cv.height; i += 1) {
    const u = horizontal ? i % cv.width : Math.floor(i / cv.width);
    if (o.from === "high" ? u <= at : u >= at) {
      continue;
    }
    const v = 2 * at - u;
    if (v < 0 || v >= size) {
      continue;
    }
    const dest = i + (v - u) * (horizontal ? 1 : cv.width);
    next.data.set(cv.data.subarray(i * 4, i * 4 + 4), dest * 4);
  }
  return replacePixels(cv, next);
};

type Landmark = XY | string;
type Landmarks = [Landmark, Landmark];
export const fit = (
  cv: R.Canvas,
  o: { from: Landmarks; to: Landmarks },
  resolve: (name: string) => XY
) => {
  const vector = (points: Landmarks) => {
    if (!Array.isArray(points) || points.length !== 2) {
      throw new Error("fit: supply two points per pair.");
    }
    const [pivot, end] = points.map((p) => {
      const xy = typeof p === "string" ? resolve(p) : p;
      point(cv, xy);
      return xy;
    });
    const dx = end[0] - pivot[0];
    const dy = end[1] - pivot[1];
    const length = Math.hypot(dx, dy);
    if (!length) {
      throw new Error("fit: each pair needs two distinct points.");
    }
    return { angle: Math.atan2(dy, dx), length, pivot };
  };
  const from = vector(o.from);
  const to = vector(o.to);
  const translate: XY = [
    to.pivot[0] - from.pivot[0],
    to.pivot[1] - from.pivot[1],
  ];
  const rotate =
    ((((to.angle - from.angle) * 180) / Math.PI + 540) % 360) - 180;
  return {
    pivot: from.pivot,
    rotate,
    scale: to.length / from.length,
    translate,
  };
};

interface Smooth {
  side: Edge;
  strength?: number;
  maxShift?: number;
}

// Minimize displacement plus total variation along an unbroken silhouette.
// Monotone stair steps already have minimum variation, so they stay exactly put.
const smoothRun = (
  edges: number[],
  candidates: (i: number) => number[],
  weight: number
) => {
  let costs = new Map([[0, 0]]);
  const back: Map<number, number>[] = [];
  for (let i = 1; i < edges.length; i += 1) {
    const step = edges[i] - edges[i - 1];
    const next = new Map<number, number>();
    const previous = new Map<number, number>();
    for (const move of i === edges.length - 1 ? [0] : candidates(i)) {
      let best = Infinity;
      for (const [last, cost] of costs) {
        const value =
          cost + move * move + weight * Math.abs(step + move - last);
        if (value < best) {
          best = value;
          previous.set(move, last);
        }
      }
      next.set(move, best);
    }
    back.push(previous);
    costs = next;
  }
  const result = new Int8Array(edges.length);
  for (let i = back.length - 1; i >= 0; i -= 1) {
    result[i] = back[i].get(result[i + 1]) ?? 0;
  }
  return result;
};
const checkSmoothing = (strength: number, maxShift: number) => {
  if (
    !Number.isFinite(strength) ||
    strength < 0 ||
    strength > 1 ||
    !Number.isInteger(maxShift) ||
    maxShift < 0 ||
    maxShift > 8
  ) {
    throw new Error("smoothContour: strength 0..1, integer maxShift 0..8.");
  }
};
export const smoothContour = (
  cv: R.Canvas,
  { side, strength = 0.75, maxShift = 1 }: Smooth,
  mask: Uint8Array | null
) => {
  const swap = vertical(side);
  checkSmoothing(strength, maxShift);
  if (!strength || !maxShift) {
    return 0;
  }
  const sign = side === "left" || side === "top" ? -1 : 1;
  const stride = swap ? cv.width : 1;
  const length = swap ? cv.height : cv.width;
  const out = R.blank(cv.width, cv.height);
  out.data.set(cv.data);
  const at = (p: XY) => p[0] + p[1] * cv.width;
  for (const run of contour(cv, { side })) {
    if (run.length < 3) {
      continue;
    }
    const axis = run.map((p) => p[swap ? 1 : 0]);
    const allowed = (i: number) => {
      const choices = [0];
      const index = at(run[i]);
      const inward = -sign * stride;
      const depth = sign > 0 ? axis[i] : length - 1 - axis[i];
      const opaque = (j: number) => !!cv.data[4 * (index + inward * j) + 3];
      if (depth < 2 || !opaque(1) || !opaque(2) || (mask && !mask[index])) {
        return choices;
      }
      // Move the outline only across a uniform fill. Skip thin runs and keep holes and detail pixels.
      const fill = R.keyAt(cv.data, (index + inward) * 4);
      for (let d = 1; d <= maxShift; d += 1) {
        if (
          d + 1 > depth ||
          R.keyAt(cv.data, (index + (d + 1) * inward) * 4) !== fill ||
          (mask && !mask[index + inward * d])
        ) {
          break;
        }
        choices.push(-sign * d);
      }
      for (let d = 1; d <= maxShift; d += 1) {
        if (
          axis[i] + sign * d < 0 ||
          axis[i] + sign * d >= length ||
          (mask && !mask[index - inward * d])
        ) {
          break;
        }
        choices.push(sign * d);
      }
      return choices;
    };
    const moves = smoothRun(axis, allowed, 2.5 * strength);
    for (const [i, delta] of moves.entries()) {
      if (!delta) {
        continue;
      }
      const start = at(run[i]);
      const end = start + stride * delta;
      const inner = 4 * (start - sign * stride);
      for (let j = start; j !== end; j += Math.sign(delta) * stride) {
        if (sign * delta > 0) {
          out.data.set(cv.data.subarray(inner, inner + 4), j * 4);
        } else {
          out.data.fill(0, j * 4, j * 4 + 4);
        }
      }
      out.data.set(cv.data.subarray(start * 4, start * 4 + 4), end * 4);
    }
  }
  return replacePixels(cv, out);
};
