import { layersOf } from "./analyze.ts";
import { wholeNumber } from "./check.ts";
import { inside, point } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";
import { renderSpriteView } from "./render.ts";
import type { Rendered } from "./render.ts";
import { patchedBytes } from "./session.ts";
import type { SpriteDraft } from "./session.ts";
import { nearest, overlap, readPixels, smartRead } from "./spatial.ts";
import type { AutoRead, Space, TileRead } from "./spatial.ts";
import type { Variant } from "./variants.ts";

interface Context {
  spaces: Space[];
  variants: Variant[];
  loaded: R.Canvas[];
  get: (id: number) => SpriteDraft | undefined;
  save: (
    render: Rendered
  ) => Promise<{ path: string; width: number; height: number }>;
}
interface Source {
  frame?: number;
  variant?: { variantId: number };
}
interface Reading extends Source, Omit<AutoRead, "rect"> {
  preview?: boolean;
  scale?: number;
  background?: string;
  rulers?: boolean;
  trace?: XY[];
}
interface Diff extends Source {
  layer?: string;
  rect: R.Rect;
  shift?: XY;
  offset?: number;
  limit?: number;
}
interface RegionRef {
  regionId: number;
}
type Ref =
  | RegionRef
  | { image: number }
  | (Source & { layer?: string; sprite?: number; id?: number });
type Pair = [string | RegionRef, string | RegionRef];

const sourceOf = (d: SpriteDraft, ctx: Context, o: Source) => {
  const v =
    o.variant === undefined
      ? undefined
      : ctx.variants[wholeNumber("variantId", o.variant?.variantId, 0)];
  const frame = wholeNumber("frame", o.frame ?? v?.frame ?? 0, 0);
  if (
    frame >= d.frames() ||
    (o.variant !== undefined && (!v || v.frame !== frame || v.sprite !== d.id))
  ) {
    throw new Error(
      "Expected an existing frame and a variant on the same sprite and frame."
    );
  }
  const patches = v
    ?.prepare()
    .filter((p) => p.count)
    .map((p) => p.patch);
  const layer = (path: string): R.Canvas => {
    const data = d.readable(path, frame);
    return {
      data: patchedBytes(
        data,
        d.width,
        patches?.find((p) => p.layer === path)
      ),
      height: d.height,
      width: d.width,
    };
  };
  return {
    frame,
    layer,
    picture: (path?: string) =>
      path === undefined ? d.flatten(frame, patches) : layer(path),
  };
};
type FrameSource = ReturnType<typeof sourceOf>;
const asSpace = (
  d: SpriteDraft,
  source: FrameSource,
  ctx: Context,
  value: string | RegionRef
): Space => {
  if (typeof value !== "string") {
    const item = ctx.spaces[wholeNumber("regionId", value?.regionId, 0)];
    if (!item || item.sprite !== d.id || item.frame !== source.frame) {
      throw new Error("Use Regions on this sprite and frame.");
    }
    return item;
  }
  const pixels = source.layer(value);
  return {
    art: () => pixels,
    box: [0, 0, d.width, d.height],
    frame: source.frame,
    layer: value,
    pixels,
    sprite: d.id,
  };
};

const contacts = (
  d: SpriteDraft,
  ctx: Context,
  pairs: Pair[],
  o: Source = {}
) => {
  if (
    !Array.isArray(pairs) ||
    !pairs.length ||
    pairs.length > 64 ||
    pairs.length * d.width * d.height > 32_000_000
  ) {
    throw new Error("contacts: use 1..64 pairs in a smaller batch.");
  }
  const source = sourceOf(d, ctx, o);
  return pairs.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error("contacts: supply pairs of layers or Regions.");
    }
    const [a, b] = pair.map((v) => asSpace(d, source, ctx, v));
    const hit = overlap(a, b);
    const near = nearest(a, b);
    const distance = near?.distance ?? null;
    let kind = "separate";
    if (distance === null) {
      kind = "empty";
    } else if (hit.pixels) {
      kind = "overlap";
    } else if (distance === 1) {
      kind = "edge";
    } else if (distance === Math.SQRT2) {
      kind = "diagonal";
    }
    return {
      bounds: hit.bounds,
      distance,
      from: near?.from ?? null,
      kind,
      layers: [a.layer, b.layer],
      overlap: hit.pixels,
      to: near?.to ?? null,
    };
  });
};

const reference = (d: SpriteDraft, ctx: Context, ref: Ref) => {
  if (!ref || typeof ref !== "object") {
    throw new Error(
      "alignedDiff: use an Image, Region, Cel, Sprite or {frame}."
    );
  }
  if ("image" in ref) {
    const image = ctx.loaded[wholeNumber("image", ref.image, 0)];
    if (!image) {
      throw new Error("Expected an image from this program.");
    }
    return image;
  }
  if ("regionId" in ref) {
    const r = ctx.spaces[wholeNumber("regionId", ref.regionId, 0)];
    if (!r) {
      throw new Error("Expected a Region from this program.");
    }
    return r.pixels;
  }
  const id = ref.sprite ?? ref.id;
  const s = id === undefined ? d : ctx.get(id);
  if (!s) {
    throw new Error("Open the reference Sprite in this program.");
  }
  // A Sprite handle also has methods named frame and layer.
  if ("id" in ref && typeof ref.frame === "function") {
    return sourceOf(s, ctx, {}).picture();
  }
  return sourceOf(s, ctx, ref).picture(ref.layer);
};

const alignedDiff = (d: SpriteDraft, ctx: Context, ref: Ref, o: Diff) => {
  const a = reference(d, ctx, ref);
  const b = sourceOf(d, ctx, o).picture(o.layer);
  const [x, y, w, h] = inside(a, o.rect);
  const shift = o.shift ?? [0, 0];
  if (
    !Array.isArray(shift) ||
    shift.length !== 2 ||
    !shift.every(Number.isInteger)
  ) {
    throw new Error("shift must be two integer offsets.");
  }
  const target = inside(b, [x + shift[0], y + shift[1], w, h]);
  const limit = wholeNumber("limit", o.limit ?? 64);
  const offset = wholeNumber("offset", o.offset ?? 0, 0);
  if (limit > 512) {
    throw new Error("alignedDiff: limit is 1..512.");
  }
  let pixels = 0;
  let left = b.width;
  let top = b.height;
  let right = -1;
  let bottom = -1;
  const changes = [];
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      const u = target[0] + i;
      const v = target[1] + j;
      const before = R.keyAt(a.data, 4 * ((y + j) * a.width + x + i));
      const after = R.keyAt(b.data, 4 * (v * b.width + u));
      if (before === after) {
        continue;
      }
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
      if (pixels >= offset && changes.length < limit) {
        changes.push({
          after: R.keyHex(after),
          before: R.keyHex(before),
          from: [x + i, y + j],
          to: [u, v],
        });
      }
      pixels += 1;
    }
  }
  return {
    bounds: pixels ? [left, top, right - left + 1, bottom - top + 1] : null,
    changes,
    next: pixels > offset + limit ? offset + limit : null,
    pixels,
    target,
  };
};

interface Hit {
  id: number;
  path: string;
  color: string;
  blend: string;
  opacity: number;
  shown: boolean;
  covered: boolean;
}
const ownership = (
  d: SpriteDraft,
  source: FrameSource,
  flat: R.Canvas,
  boxes: R.Rect[],
  trace: XY[]
) => {
  const layers = layersOf(d).map(({ path, shown, opacity, blend }, i) => ({
    blend,
    id: i + 1,
    opacity,
    path,
    shown,
  }));
  const owners = boxes.map((box) =>
    Array.from({ length: box[3] }, () =>
      Array.from({ length: box[2] }, () => 0)
    )
  );
  const hits = trace.map((p) => ({
    at: p,
    color: R.keyHex(R.keyAt(flat.data, 4 * point(flat, p))),
    layers: [] as Hit[],
  }));
  const covered = new Set<number>();
  for (const l of layers.toReversed()) {
    const { data } = source.layer(l.path);
    for (const [i, hit] of hits.entries()) {
      const index = (hit.at[1] * d.width + hit.at[0]) * 4;
      const k = R.keyAt(data, index);
      if (k) {
        hit.layers.push({ ...l, color: R.keyHex(k), covered: covered.has(i) });
        if (
          l.shown &&
          l.blend === "normal" &&
          l.opacity === 255 &&
          data[index + 3] === 255
        ) {
          covered.add(i);
        }
      }
    }
    if (!l.shown) {
      continue;
    }
    for (const [i, [x, y, w, h]] of boxes.entries()) {
      const rows = owners[i];
      for (let j = 0; j < h; j += 1) {
        for (let k = 0; k < w; k += 1) {
          if (!rows[j][k] && data[4 * ((y + j) * d.width + x + k) + 3]) {
            rows[j][k] = l.id;
          }
        }
      }
    }
  }
  return { layers, owners, trace: hits };
};

const compositeRead = async (
  d: SpriteDraft,
  ctx: Context,
  area: R.Rect,
  o: Reading = {}
) => {
  const source = sourceOf(d, ctx, o);
  const flat = source.picture();
  const rect = inside(flat, area);
  const [x, y, w, h] = rect;
  const trace = o.trace ?? [];
  if (!Array.isArray(trace) || trace.length > 64) {
    throw new Error("trace takes up to 64 sprite points.");
  }
  const options = {
    limit: o.limit,
    offset: o.offset,
    palette: o.palette,
    rect,
  };
  let read: TileRead;
  if (w * h > 1536) {
    const page = smartRead(flat, options);
    read = { next: page.next, palette: {}, rows: [], tiles: page.tiles };
  } else {
    read = readPixels(flat, options);
  }
  const boxes = read.tiles?.map((t) => t.rect) ?? [rect];
  const info = ownership(d, source, flat, boxes, trace);
  const view =
    o.preview === false
      ? undefined
      : await ctx.save(
          renderSpriteView([R.crop(flat, rect)], {
            background: o.background,
            origin: [x, y],
            rulers: o.rulers,
            scale: o.scale,
          })
        );
  return {
    ...read,
    frame: source.frame,
    layers: info.layers,
    owners: read.tiles ? undefined : info.owners[0],
    rect,
    tiles: read.tiles?.map((t, i) => ({ ...t, owners: info.owners[i] })),
    trace: info.trace,
    view,
  };
};
export const inspection = (d: SpriteDraft, ctx: Context) => ({
  alignedDiff: (ref: Ref, o: Diff) => alignedDiff(d, ctx, ref, o),
  contacts: (pairs: Pair[], o?: Source) => contacts(d, ctx, pairs, o),
  readComposite: (rect: R.Rect, o?: Reading) => compositeRead(d, ctx, rect, o),
});
