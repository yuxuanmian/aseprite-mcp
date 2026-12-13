import type { XY } from "./mask.ts";
import { clone, point } from "./mask.ts";
import * as R from "./raster.ts";

export interface CheckOptions {
  checks?: string[];
  at?: XY[];
  dry?: boolean;
  palette?: string[] | R.Palette;
  composite?: boolean;
}

interface Finding {
  at: XY;
  check: string;
  color?: string;
}

export const difference = (
  old: R.Canvas,
  cv: R.Canvas,
  mask: Uint8Array | null,
  paint?: R.Canvas
) => {
  const w = cv.width;
  let top = cv.height;
  let left = w;
  let bottom = -1;
  let right = -1;
  let added = 0;
  let erased = 0;
  let recolored = 0;
  let outside = 0;
  for (let i = 0; i < cv.data.length; i += 4) {
    const a = R.keyAt(old.data, i);
    const b = R.keyAt(cv.data, i);
    if (a === b) {
      continue;
    }
    const x = (i / 4) % w;
    const y = Math.floor(i / (4 * w));
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
    const protectedPixel = mask && !mask[i / 4];
    if (protectedPixel) {
      outside += 1;
    }
    let color = [255, 195, 90, 255];
    if (!a) {
      added += 1;
      color = [61, 230, 174, 255];
    } else if (b) {
      recolored += 1;
    } else {
      erased += 1;
      color = [255, 82, 123, 255];
    }
    paint?.data.set(protectedPixel ? [180, 113, 255, 255] : color, i);
  }
  return {
    added,
    bounds: right < 0 ? null : [left, top, right - left + 1, bottom - top + 1],
    erased,
    outside,
    pixels: added + erased + recolored,
    recolored,
  };
};

const repairable = ["hole", "gap", "stray"];
const checks = [...repairable, "double", "semi-alpha", "off-palette"];
const neighbors = (cv: R.Canvas, p: number) => {
  const w = cv.width;
  const x = p % w;
  const y = Math.floor(p / w);
  const key = (dx: number, dy: number) =>
    x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= cv.height
      ? 0
      : R.keyAt(cv.data, (p + dx + w * dy) * 4);
  return key;
};

const holeFill = (a: number, b: number, c: number, d: number) => {
  if (a === b && (a === c || a === d)) {
    return a;
  }
  if (c === d && (a === c || b === c)) {
    return c;
  }
};

type Report = (p: number, check: string, to?: number) => void;

const transparent = (
  p: number,
  a: number,
  b: number,
  c: number,
  d: number,
  found: Report
) => {
  if (a && b && c && d) {
    found(p, "hole", holeFill(a, b, c, d));
  } else if (a && a === b && !c && !d) {
    found(p, "gap", a);
  } else if (c && c === d && !a && !b) {
    found(p, "gap", c);
  }
};

const doubleStroke = (get: ReturnType<typeof neighbors>, k: number) =>
  k === get(1, 0) &&
  k === get(0, 1) &&
  k === get(1, 1) &&
  ((!get(0, -1) && !get(1, -1) && !get(0, 2) && !get(1, 2)) ||
    (!get(-1, 0) && !get(-1, 1) && !get(2, 0) && !get(2, 1)));

const candidates = (
  cv: R.Canvas,
  p: number,
  palette: Set<number> | null,
  found: Report
) => {
  const get = neighbors(cv, p);
  const k = get(0, 0);
  if (!k) {
    transparent(p, get(-1, 0), get(1, 0), get(0, -1), get(0, 1), found);
    return;
  }
  if (cv.data[p * 4 + 3] < 255) {
    found(p, "semi-alpha");
  }
  if (palette && !palette.has(k)) {
    found(p, "off-palette");
  }
  if (
    !(
      get(-1, 0) ||
      get(1, 0) ||
      get(0, -1) ||
      get(0, 1) ||
      get(-1, -1) ||
      get(1, -1) ||
      get(-1, 1) ||
      get(1, 1)
    )
  ) {
    found(p, "stray", 0);
  }
  if (doubleStroke(get, k)) {
    found(p, "double");
  }
};

const selectedChecks = (options: CheckOptions, repair: boolean) => {
  const active = options.checks ?? checks;
  if (
    !Array.isArray(active) ||
    !active.length ||
    active.some((k) => !(repair ? repairable : checks).includes(k)) ||
    (repair && (!options.checks || options.composite))
  ) {
    throw new Error(
      repair
        ? "repair: explicitly choose checks from hole, gap and stray on a single region."
        : "Unknown region check."
    );
  }
  return new Set(active);
};

// Classify the unmodified input even when repairing. One fix must not seed another.
export const diagnose = (
  cv: R.Canvas,
  mask: Uint8Array | null,
  options: CheckOptions = {},
  repair = false,
  overlay?: R.Canvas
) => {
  const active = selectedChecks(options, repair);
  const requested = options.at
    ? new Set(options.at.map((pos) => point(cv, pos)))
    : null;
  const palette = options.palette
    ? new Set(Object.values(options.palette).map(R.colorKey))
    : null;
  const issues: Finding[] = [];
  const counts: Record<string, number> = {};
  const next = repair && !options.dry ? clone(cv) : null;
  const output = next ? new DataView(next.data.buffer) : null;
  let total = 0;
  let fixable = 0;
  const record: Report = (p, check, to) => {
    if (!active.has(check)) {
      return;
    }
    total += 1;
    counts[check] = (counts[check] ?? 0) + 1;
    if (issues.length < 50) {
      issues.push({
        at: [p % cv.width, Math.floor(p / cv.width)],
        check,
        ...(to === undefined ? {} : { color: R.keyHex(to) }),
      });
    }
    overlay?.data.set(
      to === undefined ? [255, 174, 68, 255] : [255, 42, 121, 255],
      p * 4
    );
    if (to !== undefined) {
      fixable += 1;
      // keyAt packs RGBA in big-endian order.
      output?.setUint32(p * 4, to);
    }
  };
  for (let p = 0; p < cv.width * cv.height; p += 1) {
    if ((mask && !mask[p]) || (requested && !requested.has(p))) {
      continue;
    }
    candidates(cv, p, palette, record);
  }
  if (next) {
    cv.data = next.data;
  }
  return { counts, fixable, fixed: next ? fixable : 0, issues, total };
};
