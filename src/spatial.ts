import { wholeNumber } from "./check.ts";
import { normHex } from "./color.ts";
import { boundsOf, inside } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";

export const padded = (
  cv: Pick<R.Canvas, "width" | "height">,
  [x, y, w, h]: R.Rect,
  padding = 0
): R.Rect => {
  const n = wholeNumber("padding", padding, 0);
  const l = Math.max(0, x - n);
  const t = Math.max(0, y - n);
  return [
    l,
    t,
    Math.min(cv.width, x + w + n) - l,
    Math.min(cv.height, y + h + n) - t,
  ];
};
export interface AutoRead extends R.ReadOptions {
  offset?: number;
  limit?: number;
}
interface SmartOptions extends AutoRead {
  focus?: "art" | "changes" | "all";
  padding?: number;
}
export interface Tile extends R.PixelRows {
  rect: R.Rect;
}
const halves = ([x, y, w, h]: R.Rect): [R.Rect, R.Rect] => {
  const a = Math.floor(w / 2);
  const b = Math.floor(h / 2);
  return w >= h
    ? [
        [x, y, a, h],
        [x + a, y, w - a, h],
      ]
    : [
        [x, y, w, b],
        [x, y + b, w, h - b],
      ];
};
const focusRect = (
  cv: R.Canvas,
  o: SmartOptions,
  changes: R.Rect | null | undefined,
  mask: Uint8Array | null
) => {
  const focus = o.focus ?? "art";
  if (
    !["all", "changes", "art"].includes(focus) ||
    (focus === "changes" && changes === undefined)
  ) {
    throw new Error(
      "smartRead: changes requires a Region. Use art or all for an Image."
    );
  }
  const area =
    focus === "all"
      ? ([0, 0, cv.width, cv.height] as R.Rect)
      : boundsOf(cv, mask);
  let box = focus === "changes" ? changes : area;
  if (o.rect) {
    box = inside(cv, o.rect);
  }
  return box ? padded(cv, box, o.padding) : null;
};
// A preferred key should survive a split, even if unused keys exhaust the alphabet.
const tileRows = (cv: R.Canvas, rect: R.Rect, palette?: R.Palette) => {
  if (!palette) {
    return R.read(cv, { rect });
  }
  const used = new Set(R.colors(R.crop(cv, rect), 1536).map(normHex));
  const local = Object.fromEntries(
    Object.entries(palette).filter(([, color]) => used.has(normHex(color)))
  );
  return R.read(cv, { palette: local, rect });
};
// A tile has its own alphabet. Stop at page boundaries even for a high-entropy image.
export const smartRead = (
  cv: R.Canvas,
  o: SmartOptions = {},
  changes?: R.Rect | null,
  mask: Uint8Array | null = null
) => {
  const rect = focusRect(cv, o, changes, mask);
  const offset = wholeNumber("offset", o.offset ?? 0, 0);
  const limit = wholeNumber("limit", o.limit ?? 8);
  if (limit > 12) {
    throw new Error("smartRead: limit must be 1..12.");
  }
  const tiles: Tile[] = [];
  const queue = rect ? [rect] : [];
  let seen = 0;
  while (queue.length) {
    const tile = queue.pop() as R.Rect;
    if (tile[2] * tile[3] <= 1536) {
      try {
        const rows = tileRows(cv, tile, o.palette);
        if (seen >= offset) {
          tiles.push({ rect: tile, ...rows });
        }
        seen += 1;
        if (tiles.length === limit) {
          break;
        }
        continue;
      } catch (error) {
        if (!(error instanceof R.PaletteOverflowError)) {
          throw error;
        }
      }
    }
    const [first, second] = halves(tile);
    queue.push(second, first);
  }
  return { next: queue.length ? seen : null, rect, tiles };
};

export const globalRect = ([x, y, w, h]: R.Rect, [u, v]: XY): R.Rect => [
  x + u,
  y + v,
  w,
  h,
];
export type TileRead = R.PixelRows & {
  rowError?: string;
  tiles?: (Tile & { spriteRect?: R.Rect })[];
  rect?: R.Rect;
  next?: number | null;
};
export const readPixels = (
  cv: R.Canvas,
  o: AutoRead = {},
  origin?: XY,
  hints?: R.Palette
): TileRead => {
  try {
    return R.read(cv, o);
  } catch (error) {
    if (!(error instanceof R.PaletteOverflowError)) {
      throw error;
    }
  }
  const [x, y, right, bottom] = R.clip(cv, o.rect);
  const rect: R.Rect = [x, y, right - x, bottom - y];
  const { tiles, next } = smartRead(cv, {
    limit: o.limit,
    offset: o.offset,
    palette: o.palette ?? hints,
    rect,
  });
  return {
    next,
    palette: {},
    rect,
    rowError:
      "Too many colors for a single map. Use tiles or smartRead with offset:next.",
    rows: [],
    tiles: origin
      ? tiles.map((tile) => ({
          ...tile,
          spriteRect: globalRect(tile.rect, origin),
        }))
      : tiles,
  };
};
export interface Space {
  box: R.Rect;
  sprite: number;
  art: () => R.Canvas;
  pixels: R.Canvas;
  layer: string;
  frame: number;
}
interface Ref {
  regionId: number;
}
const xy = (p: XY) => {
  if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) {
    throw new Error("Expected [x,y].");
  }
  return p;
};
export const translate = (p: XY, x: number, y: number): XY => [
  xy(p)[0] + x,
  p[1] + y,
];

const positions = {
  bottom: [0.5, 1],
  bottomLeft: [0, 1],
  bottomRight: [1, 1],
  center: [0.5, 0.5],
  left: [0, 0.5],
  right: [1, 0.5],
  top: [0.5, 0],
  topLeft: [0, 0],
  topRight: [1, 0],
};
type Side = keyof typeof positions;
export const anchorAt = ([x, y, w, h]: R.Rect, side: Side = "center"): XY => {
  if (!Object.hasOwn(positions, side)) {
    throw new Error("Unknown edge or corner.");
  }
  const [a, b] = positions[side];
  return [x + Math.round((w - 1) * a), y + Math.round((h - 1) * b)];
};
const locate = (space: Space, side: Side) => {
  const box = boundsOf(space.art(), null);
  if (!box) {
    throw new Error("No selected artwork.");
  }
  return translate(anchorAt(box, side), space.box[0], space.box[1]);
};
export const overlap = (a: Space, b: Space) => {
  const [x, y, w, h] = a.box;
  const [u, v, j, k] = b.box;
  const one = a.art();
  const two = b.art();
  let pixels = 0;
  let left = x + w;
  let top = y + h;
  let right = -1;
  let bottom = -1;
  for (let row = Math.max(y, v); row < Math.min(y + h, v + k); row += 1) {
    for (let col = Math.max(x, u); col < Math.min(x + w, u + j); col += 1) {
      if (
        one.data[((row - y) * w + col - x) * 4 + 3] &&
        two.data[((row - v) * j + col - u) * 4 + 3]
      ) {
        pixels += 1;
        left = Math.min(left, col);
        right = Math.max(right, col);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      }
    }
  }
  return {
    bounds: pixels ? [left, top, right - left + 1, bottom - top + 1] : null,
    pixels,
  };
};

// Each row is sorted by x. Only rows within the best distance need a binary search.
const runs = (space: Space) => {
  const cv = space.art();
  const [x, y] = space.box;
  const rows: { y: number; xs: number[] }[] = [];
  for (let row = 0; row < cv.height; row += 1) {
    const xs: number[] = [];
    for (let i = 0; i < cv.width; i += 1) {
      if (cv.data[4 * (row * cv.width + i) + 3]) {
        xs.push(i + x);
      }
    }
    if (xs.length) {
      rows.push({ xs, y: row + y });
    }
  }
  return rows;
};
const closestX = (xs: number[], x: number) => {
  let l = 0;
  let h = xs.length - 1;
  while (l < h) {
    const mid = Math.floor((l + h) / 2);
    if (xs[mid] < x) {
      l = mid + 1;
    } else {
      h = mid;
    }
  }
  return l > 0 && x - xs[l - 1] <= xs[l] - x ? xs[l - 1] : xs[l];
};
export const nearest = (a: Space, b: Space) => {
  const target = runs(b);
  let distance = Number.POSITIVE_INFINITY;
  let best: { from: XY; to: XY; distance: number } | null = null;
  let budget = 16_000_000;
  for (const row of runs(a)) {
    for (const other of target) {
      const dy = other.y - row.y;
      if (dy * dy >= distance) {
        continue;
      }
      budget -= row.xs.length;
      if (budget < 0) {
        throw new Error("nearestPoint: use smaller regions.");
      }
      for (const x of row.xs) {
        const u = closestX(other.xs, x);
        const d = dy * dy + (x - u) ** 2;
        if (d < distance) {
          distance = d;
          best = { distance: Math.sqrt(d), from: [x, row.y], to: [u, other.y] };
          if (!d) {
            return best;
          }
        }
      }
    }
  }
  return best;
};
export const spatial = (
  spaces: Space[],
  space: Space,
  move: (dx: number, dy: number) => number
) => {
  const regionId = spaces.push(space) - 1;
  const [x, y] = space.box;
  const other = (ref: Ref) => {
    const s = spaces[ref.regionId];
    if (!Number.isInteger(ref.regionId) || !s || s.sprite !== space.sprite) {
      throw new Error("Expected a Region on this sprite.");
    }
    return s;
  };
  const at = (side: Side = "center") => translate(locate(space, side), -x, -y);
  return {
    align: (
      ref: Ref,
      side: Side = "center",
      target: Side = side,
      offset: XY = [0, 0]
    ) => {
      const [l, t] = locate(space, side);
      const [u, v] = locate(other(ref), target);
      const [dx, dy] = xy(offset);
      const horizontal =
        side === target && (side === "bottom" || side === "top");
      const vertical = side === target && (side === "left" || side === "right");
      return move((horizontal ? 0 : u - l) + dx, (vertical ? 0 : v - t) + dy);
    },
    at,
    center: () => at(),
    nearestPoint: (ref: Ref) => nearest(space, other(ref)),
    overlap: (ref: Ref) => overlap(space, other(ref)),
    regionId,
    rightCenter: () => at("right"),
    toGlobal: (p: XY) => translate(p, x, y),
    toLocal: (p: XY) => translate(p, -x, -y),
  };
};
