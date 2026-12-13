// A mask is one byte per local Region pixel. A set byte permits an edit.
import { wholeNumber } from "./check.ts";
import { parseHex } from "./color.ts";
import * as R from "./raster.ts";

export type XY = [x: number, y: number];
export type Combine = "replace" | "add" | "subtract" | "intersect";
export interface Selection {
  rect?: R.Rect;
  polygon?: XY[];
  colors?: string[];
  wand?: XY;
  tolerance?: number;
  connected?: XY;
  alpha?: [number, number];
  opaque?: boolean;
  mask?: { image: number };
}

export const inside = (canvas: R.Canvas, rect: R.Rect): R.Rect => {
  const [x, y, w, h] = R.checkRect(rect);
  if (
    x < 0 ||
    y < 0 ||
    w < 1 ||
    h < 1 ||
    x + w > canvas.width ||
    y + h > canvas.height
  ) {
    throw new Error(
      `region: expected a nonempty rect inside ${canvas.width}x${canvas.height}.`
    );
  }
  return [x, y, w, h];
};

export const point = (cv: R.Canvas, p: XY): number => {
  if (!Array.isArray(p) || p.length !== 2) {
    throw new Error("Expected a local [x,y] point.");
  }
  const [x, y] = inside(cv, [p[0], p[1], 1, 1]);
  return y * cv.width + x;
};

export const clone = (cv: R.Canvas): R.Canvas => ({
  data: new Uint8Array(cv.data),
  height: cv.height,
  width: cv.width,
});

export const masked = (
  cv: R.Canvas,
  mask: Uint8Array | null,
  stencil = false
): R.Canvas => {
  const out = clone(cv);
  for (let i = 0; i < out.data.length; i += 4) {
    if (mask && !mask[i / 4]) {
      out.data.fill(0, i, i + 4);
    } else if (stencil) {
      out.data.fill(255, i, i + 4);
    }
  }
  return out;
};

const byte = (value: number, label: string) => {
  if (wholeNumber(label, value, 0) > 255) {
    throw new Error(`${label} exceeds 255.`);
  }
  return value;
};

// Even-odd scan conversion through integer pixel centres. Include the polygon boundary.
export const polygonMask = (
  cv: R.Canvas,
  vertices: XY[],
  out: Uint8Array,
  limit = 256
) => {
  if (
    !Array.isArray(vertices) ||
    vertices.length < 3 ||
    vertices.length > limit
  ) {
    throw new Error(`A polygon needs 3 to ${limit} points.`);
  }
  for (const v of vertices) {
    point(cv, v);
  }
  for (let y = 0; y < cv.height; y += 1) {
    const cuts: number[] = [];
    const row = y * cv.width;
    for (const [i, [x0, y0]] of vertices.entries()) {
      const [x1, y1] = vertices[(i + 1) % vertices.length];
      if (y0 === y) {
        out[row + x0] = 1;
        if (y1 === y) {
          out.fill(1, row + Math.min(x0, x1), row + Math.max(x0, x1) + 1);
        }
      }
      if (y0 > y !== y1 > y) {
        cuts.push(x0 + ((x1 - x0) * (y - y0)) / (y1 - y0));
      }
    }
    cuts.sort((a, b) => a - b);
    for (let k = 0; k < cuts.length; k += 2) {
      out.fill(1, row + Math.ceil(cuts[k]), row + Math.floor(cuts[k + 1]) + 1);
    }
  }
};

const flood = (
  cv: R.Canvas,
  start: number,
  candidates: Uint8Array,
  queue: Int32Array
) => {
  let end = 0;
  const add = (p: number) => {
    if (candidates[p] === 1) {
      candidates[p] = 2;
      queue[end] = p;
      end += 1;
    }
  };
  add(start);
  for (let i = 0; i < end; i += 1) {
    const p = queue[i];
    if (p % cv.width > 0) {
      add(p - 1);
    }
    if (p % cv.width < cv.width - 1) {
      add(p + 1);
    }
    add(p - cv.width);
    add(p + cv.width);
  }
  return end;
};

const keepConnected = (cv: R.Canvas, start: number, out: Uint8Array) => {
  flood(cv, start, out, new Int32Array(out.length));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number(out[i] === 2);
  }
};

export interface ComponentOptions {
  minPixels?: number;
  limit?: number;
  rect?: R.Rect;
}

interface Component {
  seed: XY;
  bounds: R.Rect;
  pixels: number;
}

const describeComponent = (
  width: number,
  queue: Int32Array,
  pixels: number
): Component => {
  let left = width;
  let right = 0;
  let top = Number.POSITIVE_INFINITY;
  let bottom = 0;
  for (let i = 0; i < pixels; i += 1) {
    const p = queue[i];
    const x = p % width;
    const y = Math.floor(p / width);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return {
    bounds: [left, top, right - left + 1, bottom - top + 1],
    pixels,
    seed: [queue[0] % width, top],
  };
};

// Keep only the largest components. Equal sizes stay in reading order.
export const components = (
  cv: R.Canvas,
  options: ComponentOptions = {},
  mask?: Uint8Array | null
) => {
  const minPixels = wholeNumber("minPixels", options.minPixels ?? 1);
  const limit = wholeNumber("limit", options.limit ?? 32);
  if (limit > 256) {
    throw new Error("components: use a limit of 256 or less.");
  }
  const [x0, y0, x1, y1] = R.clip(cv, options.rect);
  const result: Component[] = [];
  const visited = new Uint8Array(cv.width * cv.height);
  let visible = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = y * cv.width + x;
      if ((!mask || mask[p]) && cv.data[p * 4 + 3]) {
        visited[p] = 1;
        visible += 1;
      }
    }
  }
  const queue = new Int32Array(visible);
  let total = 0;
  for (let i = 0; i < visited.length; i += 1) {
    if (visited[i] !== 1) {
      continue;
    }
    const pixels = flood(cv, i, visited, queue);
    if (pixels < minPixels) {
      continue;
    }
    total += 1;
    if (result.length === limit && result[limit - 1].pixels >= pixels) {
      continue;
    }
    const info = describeComponent(cv.width, queue, pixels);
    let k = result.length;
    while (k && result[k - 1].pixels < pixels) {
      k -= 1;
    }
    result.splice(k, 0, info);
    if (result.length > limit) {
      result.pop();
    }
  }
  return { items: result, total };
};

export const boundsOf = (
  cv: R.Canvas,
  mask: Uint8Array | null
): R.Rect | null => {
  let left = cv.width;
  let top = cv.height;
  let right = -1;
  let bottom = -1;
  for (let p = 0; p < cv.width * cv.height; p += 1) {
    if ((mask && !mask[p]) || !cv.data[p * 4 + 3]) {
      continue;
    }
    const x = p % cv.width;
    const y = Math.floor(p / cv.width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return right < 0 ? null : [left, top, right - left + 1, bottom - top + 1];
};

const colorMask = (
  cv: R.Canvas,
  colors: string[],
  tolerance: number,
  out: Uint8Array
) => {
  if (!Array.isArray(colors) || !colors.length || colors.length > 256) {
    throw new Error("select: pass 1 to 256 colors.");
  }
  const exact = new Set(colors.map(R.colorKey));
  const shades = [...exact].map((key) => parseHex(R.keyHex(key)));
  const d = cv.data;
  if (tolerance && shades.length * out.length > 32_000_000) {
    throw new Error(
      "select: use fewer colors or a smaller region with tolerance."
    );
  }
  for (let i = 0; i < out.length; i += 1) {
    const p = i * 4;
    if (exact.has(R.keyAt(d, p))) {
      out[i] = 1;
    } else if (
      tolerance &&
      d[p + 3] &&
      shades.some(
        ([r, g, b, a]) =>
          a > 0 &&
          Math.abs(d[p] - r) <= tolerance &&
          Math.abs(d[p + 1] - g) <= tolerance &&
          Math.abs(d[p + 2] - b) <= tolerance &&
          Math.abs(d[p + 3] - a) <= tolerance
      )
    ) {
      out[i] = 1;
    }
  }
};

const selectors = [
  "rect",
  "polygon",
  "colors",
  "wand",
  "connected",
  "alpha",
  "opaque",
  "mask",
] as const;

const alphaMask = (cv: R.Canvas, s: Selection, out: Uint8Array) => {
  const range = s.alpha === undefined ? [1, 255] : s.alpha;
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    byte(range[0], "alpha") > byte(range[1], "alpha") ||
    (s.opaque !== undefined && s.opaque !== true)
  ) {
    throw new Error("select: pass alpha [min,max] or opaque:true.");
  }
  for (let p = 0; p < out.length; p += 1) {
    const a = cv.data[p * 4 + 3];
    out[p] = Number(a >= range[0] && a <= range[1]);
  }
  if (s.connected !== undefined) {
    keepConnected(cv, point(cv, s.connected), out);
  }
};

export const selectMask = (
  cv: R.Canvas,
  s: Selection,
  picture: (ref: { image: number }) => R.Canvas
) => {
  if (!s || selectors.filter((key) => s[key] !== undefined).length !== 1) {
    throw new Error(`select: pass exactly one of ${selectors.join(", ")}.`);
  }
  const out = new Uint8Array(cv.width * cv.height);
  if (s.rect !== undefined) {
    const [x, y, w, h] = inside(cv, s.rect);
    for (let row = y; row < y + h; row += 1) {
      out.fill(1, row * cv.width + x, row * cv.width + x + w);
    }
  } else if (s.polygon !== undefined) {
    polygonMask(cv, s.polygon, out);
  } else if (s.mask !== undefined) {
    const img = picture(s.mask);
    if (img.width !== cv.width || img.height !== cv.height) {
      throw new Error("select: mask dimensions must match the region.");
    }
    for (let p = 0; p < out.length; p += 1) {
      out[p] = Number(img.data[p * 4 + 3] > 0);
    }
  } else if (s.colors !== undefined || s.wand !== undefined) {
    const seed = s.wand === undefined ? null : point(cv, s.wand);
    const colors =
      seed === null ? s.colors : [R.keyHex(R.keyAt(cv.data, seed * 4))];
    colorMask(cv, colors ?? [], byte(s.tolerance ?? 0, "tolerance"), out);
    if (seed !== null) {
      keepConnected(cv, seed, out);
    }
  } else {
    alphaMask(cv, s, out);
  }
  return out;
};

export const combineMask = (
  a: Uint8Array | null,
  b: Uint8Array,
  mode: Combine
) => {
  if (mode === "replace") {
    return b;
  }
  if (!["add", "subtract", "intersect"].includes(mode)) {
    throw new Error("select: expected replace, add, subtract or intersect.");
  }
  for (let p = 0; p < b.length; p += 1) {
    const old = a?.[p] ?? 1;
    b[p] =
      mode === "add"
        ? Math.max(old, b[p])
        : old * (mode === "subtract" ? 1 - b[p] : b[p]);
  }
  return b;
};

// Two passes compute Manhattan distance from the opposite value. The exterior is unselected.
export const growMask = (
  cv: R.Canvas,
  mask: Uint8Array | null,
  amount: number,
  shrink: boolean
) => {
  const n = wholeNumber("mask distance", amount);
  const w = cv.width;
  const d = new Int32Array(w * cv.height);
  const seed = Number(!shrink);
  const edge = shrink ? 0 : w + cv.height;
  if (n > w + cv.height) {
    throw new Error("Mask distance exceeds the size of the region.");
  }
  for (let p = 0; p < d.length; p += 1) {
    if ((mask?.[p] ?? 1) !== seed) {
      d[p] = 1 + Math.min(p % w ? d[p - 1] : edge, p >= w ? d[p - w] : edge);
    }
  }
  const out = new Uint8Array(d.length);
  for (let p = d.length - 1; p >= 0; p -= 1) {
    d[p] = Math.min(
      d[p],
      1 + (p % w === w - 1 ? edge : d[p + 1]),
      1 + (p + w >= d.length ? edge : d[p + w])
    );
    out[p] = Number(d[p] <= n !== shrink);
  }
  return out;
};
