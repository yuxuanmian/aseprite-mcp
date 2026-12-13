import { wholeNumber } from "./check.ts";
import { deform, shift } from "./deform.ts";
import type { DeformOptions } from "./deform.ts";
import type { RegionState } from "./drafts.ts";
import {
  adjustContour,
  contour,
  fit,
  mirror,
  smoothContour,
  transform,
} from "./geometry.ts";
import type { Affine } from "./geometry.ts";
import {
  boundsOf,
  clone,
  combineMask,
  components,
  growMask,
  inside,
  masked,
  point,
  selectMask,
} from "./mask.ts";
import type { Combine, ComponentOptions, Selection, XY } from "./mask.ts";
import { shade, border, texture, remapRamp, paletteGroups } from "./paint.ts";
import { path, stamp } from "./path.ts";
import type { Command } from "./path.ts";
import type { ImageHandle } from "./program.ts";
import * as R from "./raster.ts";
import { diagnose, difference } from "./region-check.ts";
import type { CheckOptions } from "./region-check.ts";
import { sampleStroke } from "./sample-stroke.ts";
// Region pixels stay in the host. Only explicit read() or inspect({rows:true}) returns text rows.
import { spatial, smartRead, readPixels, globalRect } from "./spatial.ts";
import type { Space, Tile, AutoRead } from "./spatial.ts";
import { stroke } from "./stroke.ts";

interface Reference {
  frame?: number;
  layer?: string;
  composite?: boolean;
}
export interface InspectOptions extends Reference, AutoRead {
  compare?: boolean;
  diff?: boolean;
  issues?: boolean | CheckOptions;
  mask?: boolean;
  rows?: boolean;
  grid?: boolean | number;
  rulers?: boolean;
  scale?: number;
  background?: string;
}

type Inspect = (
  frames: R.Canvas[],
  options: InspectOptions
) => Promise<{ path: string; width: number; height: number }>;

interface RegionSource {
  anchor: (name: string) => XY | null;
  layer: string;
  frame: number;
  save: (name: string, box: R.Rect, snapshot: RegionState) => string;
  spaces: Space[];
  sprite: number;
  read: (frame?: number, layer?: string) => R.Canvas;
  write: () => R.Canvas;
  inspect: Inspect;
  reserve: (bytes: number) => void;
  image: (cv: R.Canvas) => ImageHandle;
  picture: (ref: { image: number }) => R.Canvas;
  composite: (box: R.Rect, pixels?: R.Canvas, frame?: number) => R.Canvas;
}

/** Reject stale writes before touching the draft. Other edits, even inside the box, survive. */
const planChanges = (
  source: RegionSource,
  box: R.Rect,
  base: R.Canvas,
  edit: R.Canvas
) => {
  const dest = source.read();
  const [x, y, w, h] = inside(dest, box);
  const pixels = R.crop(dest, box);
  let count = 0;
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      const local = (j * w + i) * 4;
      const before = R.keyAt(base.data, local);
      const after = R.keyAt(edit.data, local);
      if (before === after) {
        continue;
      }
      const current = R.keyAt(dest.data, ((y + j) * dest.width + x + i) * 4);
      if (current !== before && current !== after) {
        throw new Error(
          `region.apply: conflicting edit at (${x + i}, ${y + j}). Read a new region.`
        );
      }
      if (current !== after) {
        pixels.data.set(edit.data.subarray(local, local + 4), local);
        count += 1;
      }
    }
  }
  const apply = () => {
    if (count) {
      const { data, width } = source.write();
      for (let j = 0; j < h; j += 1) {
        data.set(
          pixels.data.subarray(j * w * 4, (j + 1) * w * 4),
          ((j + y) * width + x) * 4
        );
      }
    }
    base.data.set(edit.data);
    return count;
  };
  return { apply, count, patch: { layer: source.layer, pixels, x, y } };
};

const drawMap = (
  cv: R.Canvas,
  palette: R.Palette,
  input: R.MapRow[],
  options: R.MapOptions = {}
) => {
  const rows = R.expandRows(input);
  let columns = 0;
  for (const row of rows) {
    columns = Math.max(columns, [...row].length);
  }
  if (!columns) {
    return 0;
  }
  inside(cv, [options.x ?? 0, options.y ?? 0, columns, rows.length]);
  return R.map(cv, palette, rows, options);
};

// Paint operations are clipped to the mask. Geometry sees selected pixels only.
// Refuse a move out of the mask rather than erasing pixels that hit its edge.
const paint = (
  cv: R.Canvas,
  mask: Uint8Array | null,
  op: (c: R.Canvas) => number,
  geometry = false
) => {
  if (!mask) {
    return op(cv);
  }
  const next = geometry ? masked(cv, mask) : clone(cv);
  op(next);
  let count = 0;
  for (let p = 0; p < mask.length; p += 1) {
    const i = p * 4;
    if (!mask[p]) {
      if (geometry && next.data[i + 3]) {
        throw new Error(
          "Pixels would leave the mask. Grow the selection or reduce movement."
        );
      }
      next.data.set(cv.data.subarray(i, i + 4), i);
    } else if (R.keyAt(next.data, i) !== R.keyAt(cv.data, i)) {
      count += 1;
    }
  }
  cv.data = next.data;
  return count;
};

const paste = (
  cv: R.Canvas,
  part: R.Canvas,
  options: R.MapOptions & R.RectOptions
) => {
  const { x = 0, y = 0, flip, rect } = options;
  const cropped = rect ? R.crop(part, inside(part, rect)) : part;
  inside(cv, [x, y, cropped.width, cropped.height]);
  const src = flip ? R.transform(cropped, { flip }) : cropped;
  let count = 0;
  for (let j = 0; j < src.height; j += 1) {
    for (let i = 0; i < src.width; i += 1) {
      const offset = (j * src.width + i) * 4;
      const k = ((j + y) * cv.width + i + x) * 4;
      if (
        src.data[offset + 3] &&
        R.keyAt(src.data, offset) !== R.keyAt(cv.data, k)
      ) {
        cv.data.set(src.data.subarray(offset, offset + 4), k);
        count += 1;
      }
    }
  }
  return count;
};

const regionViews = (
  source: RegionSource,
  box: R.Rect,
  base: R.Canvas,
  edit: R.Canvas,
  getMask: () => Uint8Array | null
) => {
  const current = (o: Reference) =>
    o.composite ? source.composite(box, edit) : edit;
  const reference = (o: Reference) => {
    if (o.composite) {
      if (o.layer !== undefined) {
        throw new Error("A composite reference takes a frame only.");
      }
      return source.composite(
        box,
        o.frame === undefined ? base : undefined,
        o.frame
      );
    }
    return o.frame === undefined && o.layer === undefined
      ? base
      : R.crop(source.read(o.frame, o.layer), box);
  };
  let last: R.Palette = {};
  const origin: XY = [box[0], box[1]];
  const read = (o: AutoRead = {}) => {
    if (o.palette === undefined) {
      try {
        const result = R.read(edit, { ...o, palette: last });
        last = { ...last, ...result.palette };
        return result;
      } catch (error) {
        if (!(error instanceof R.PaletteOverflowError)) {
          throw error;
        }
      }
    }
    const result = readPixels(edit, o, origin, last);
    if (!result.tiles) {
      last = { ...o.palette, ...result.palette };
    }
    return result;
  };
  const inspectRows = (cv: R.Canvas, o: InspectOptions, rect?: R.Rect) => {
    if (!o.rows) {
      return;
    }
    const options = {
      limit: o.limit,
      offset: o.offset,
      palette: o.palette,
      rect,
    };
    return o.composite ? readPixels(cv, options, origin) : read(options);
  };
  const inspect = async (o: InspectOptions = {}) => {
    const mask = getMask();
    const cv = current(o);
    const frames: R.Canvas[] = [];
    const before = o.compare || o.diff ? reference(o) : base;
    if (o.compare) {
      frames.push(before);
    }
    frames.push(cv);
    const overlay = o.diff ? R.blank(cv.width, cv.height) : null;
    const diff = overlay ? difference(before, cv, mask, overlay) : undefined;
    if (overlay) {
      frames.push(overlay);
    }
    if (o.mask) {
      frames.push(masked(edit, mask, true));
    }
    const marked = o.issues ? clone(cv) : null;
    const issues = marked
      ? diagnose(
          cv,
          mask,
          typeof o.issues === "object" ? o.issues : {},
          false,
          marked
        )
      : undefined;
    if (marked) {
      frames.push(marked);
    }
    const crop = o.rect === undefined ? undefined : inside(edit, o.rect);
    const rows = inspectRows(cv, o, crop);
    const view = await source.inspect(
      crop ? frames.map((f) => R.crop(f, crop)) : frames,
      o
    );
    return {
      ...view,
      rect: crop ?? [0, 0, edit.width, edit.height],
      ...(diff && { diff }),
      ...(issues && { issues }),
      ...rows,
    };
  };
  const patch = (
    rows: Record<string, R.MapRow>,
    o: { x?: number; palette?: R.Palette } = {}
  ) => {
    const pal = { ...last, ...o.palette };
    const next = clone(edit);
    const count = paint(next, getMask(), (c) => {
      let changed = 0;
      for (const [index, row] of Object.entries(rows)) {
        if (!/^(?:0|[1-9]\d*)$/u.test(index)) {
          throw new Error("patch: use local row numbers as keys.");
        }
        changed += drawMap(c, pal, [row], { x: o.x, y: Number(index) });
      }
      return changed;
    });
    edit.data = next.data;
    return count;
  };
  return {
    check: (o: CheckOptions = {}) => diagnose(current(o), getMask(), o),
    diff: (o: Reference = {}) =>
      difference(reference(o), current(o), getMask()),
    inspect,
    patch,
    read,
    repair: (o: CheckOptions) => diagnose(edit, getMask(), o, true),
  };
};

interface Choice {
  regionId: number;
}
const compareChoices = (
  source: RegionSource,
  box: R.Rect,
  edit: R.Canvas,
  mask: Uint8Array | null,
  refs: Choice[],
  o: Pick<InspectOptions, "composite" | "scale" | "background" | "grid">
) => {
  if (!Array.isArray(refs) || !refs.length || refs.length > 12) {
    throw new Error("compare: use 1..12 Regions.");
  }
  const canvases = refs.map((ref) => {
    const option = source.spaces[ref.regionId];
    if (
      !option ||
      option.sprite !== source.sprite ||
      option.layer !== source.layer ||
      option.frame !== source.frame ||
      option.box.some((v, i) => v !== box[i])
    ) {
      throw new Error("compare: use the same layer, frame and rectangle.");
    }
    return option.pixels;
  });
  const panels = [edit, ...canvases].map((cv) =>
    o.composite ? source.composite(box, cv) : cv
  );
  return source.inspect(panels, o).then((view) => ({
    ...view,
    diffs: panels.slice(1).map((cv) => difference(panels[0], cv, mask)),
  }));
};

const regionHandle = (
  source: RegionSource,
  rect: R.Rect,
  initial?: RegionState
) => {
  const canvas = source.read();
  const box = inside(canvas, rect);
  const [x, y, width, height] = box;
  source.reserve(width * height * 9);
  const base = initial ? clone(initial.base) : R.crop(canvas, box);
  const edit = clone(initial?.edit ?? base);
  let mask: Uint8Array | null = initial?.mask
    ? new Uint8Array(initial.mask)
    : null;
  const state = () => ({ base, edit, mask });
  const set = (next: Uint8Array) => {
    mask = next;
    let pixels = 0;
    for (const v of next) {
      pixels += v;
    }
    return pixels;
  };
  const extract = (stencil: boolean, trim = false) => {
    const area = trim ? boundsOf(edit, mask) : box;
    if (!area) {
      throw new Error("extract: no visible pixels to trim.");
    }
    source.reserve(area[2] * area[3] * 4);
    const part = masked(edit, mask, stencil);
    return source.image(trim ? R.crop(part, area) : part);
  };
  const draw = (op: (cv: R.Canvas) => number) => paint(edit, mask, op);
  const move = (op: (cv: R.Canvas) => number) => paint(edit, mask, op, true);
  return {
    adjustContour: (o: Parameters<typeof adjustContour>[1]) =>
      move((c) => adjustContour(c, o)),
    contour: (o?: Parameters<typeof contour>[1]) =>
      contour(mask ? masked(edit, mask) : edit, o),
    fit: (o: Parameters<typeof fit>[1]) => {
      const pose = fit(edit, o, (name) => {
        const p = source.anchor(name);
        if (!p) {
          throw new Error("Unknown anchor.");
        }
        return [p[0] - x, p[1] - y];
      });
      return { ...pose, pixels: move((c) => transform(c, pose)) };
    },
    innerOutline: (colors: string[]) => draw((c) => border(c, colors)),
    mirror: (o: Parameters<typeof mirror>[1]) => draw((c) => mirror(c, o)),
    paletteGroups: (o?: Parameters<typeof paletteGroups>[1]) =>
      paletteGroups(mask ? masked(edit, mask) : edit, o),
    path: (commands: Command[], o: Parameters<typeof path>[2]) =>
      draw((c) => path(c, commands, o)),
    remapRamp: (o: Parameters<typeof remapRamp>[1]) =>
      draw((c) => remapRamp(c, o)),
    rim: (colors: string[], light: XY = [-1, -1]) =>
      draw((c) => border(c, colors, light)),
    sampleStroke: (
      input: Parameters<typeof sampleStroke>[1],
      o?: Parameters<typeof sampleStroke>[2]
    ) => sampleStroke(mask ? masked(edit, mask) : edit, input, o),
    shade: (o?: Parameters<typeof shade>[1]) => draw((c) => shade(c, o)),
    smoothContour: (o: Parameters<typeof smoothContour>[1]) =>
      smoothContour(edit, o, mask),
    stamp: (
      ref: {
        image: number;
      },
      o: Parameters<typeof stamp>[2]
    ) => draw((c) => stamp(c, source.picture(ref), o)),
    stroke: (input: Command[] | XY[], o: Parameters<typeof stroke>[2]) =>
      draw((c) => stroke(c, input, o)),
    texture: (o: Parameters<typeof texture>[1]) => draw((c) => texture(c, o)),
    transform: (o: Affine) => move((c) => transform(c, o)),
    ...regionViews(source, box, base, edit, () => mask),
    ...spatial(
      source.spaces,
      {
        art: () => (mask ? masked(edit, mask) : edit),
        box,
        frame: source.frame,
        layer: source.layer,
        pixels: edit,
        sprite: source.sprite,
      },
      (dx, dy) => move((c) => shift(c, dx, dy))
    ),
    bounds: () => boundsOf(edit, mask),
    clear: (area?: R.Rect) => draw((c) => R.clear(c, area)),
    compare: (
      refs: Choice[],
      o: Pick<
        InspectOptions,
        "composite" | "scale" | "background" | "grid"
      > = {}
    ) => compareChoices(source, box, edit, mask, refs, o),
    components: (o?: ComponentOptions) => components(edit, o, mask),
    deform: (options: DeformOptions) => move((c) => deform(c, options)),
    deselect: () => {
      mask = null;
    },
    draft: (name: string) => source.save(name, box, state()),
    extract: (o?: { trim?: boolean }) => extract(false, o?.trim),
    grow: (n = 1) => set(growMask(edit, mask, n, false)),
    height,
    invert: () =>
      set(mask ? mask.map((a) => 1 - a) : new Uint8Array(width * height)),
    map: (palette: R.Palette, rows: R.MapRow[], options?: R.MapOptions) =>
      draw((c) => drawMap(c, palette, rows, options)),
    mask: () => extract(true),
    outline: (color?: string, options?: R.OutlineOptions) =>
      draw((c) => R.outline(c, color, options)),
    paste: (
      ref: {
        image: number;
      },
      options: R.MapOptions & R.RectOptions = {}
    ) => draw((c) => paste(c, source.picture(ref), options)),
    pick: (col: number, row: number) =>
      R.keyHex(R.keyAt(edit.data, point(edit, [col, row]) * 4)),
    plan: () => planChanges(source, box, base, edit),
    putTile: (tile: Tile) => {
      const [tx, ty, w, h] = inside(edit, tile.rect);
      if (
        tile.rows.length !== h ||
        tile.rows.some((row) => [...row].length > w)
      ) {
        throw new Error("Tile rows must fit their rect.");
      }
      return draw((c) =>
        drawMap(c, tile.palette, tile.rows, {
          x: tx,
          y: ty,
        })
      );
    },
    px: (points: R.Point[]) => {
      for (const [col, row] of points) {
        inside(edit, [col, row, 1, 1]);
      }
      return draw((c) => R.px(c, points));
    },
    recolor: (mapping: Record<string, string>, options?: R.RectOptions) =>
      draw((c) => R.recolor(c, mapping, options)),
    reshape: (options: R.ReshapeOptions) => move((c) => R.reshape(c, options)),
    select: (spec: Selection, mode: Combine = "replace") =>
      set(combineMask(mask, selectMask(edit, spec, source.picture), mode)),
    shift: (dx: number, dy: number) => move((c) => shift(c, dx, dy)),
    shiftRows: (points: R.RowOffsets) =>
      move((c) =>
        R.reshape(c, {
          left: points,
          right: points,
          span: "row",
        })
      ),
    shrink: (n = 1) => set(growMask(edit, mask, n, true)),
    smartRead: (o: Parameters<typeof smartRead>[1] = {}) => {
      const page = smartRead(
        edit,
        o,
        o.focus === "changes"
          ? (difference(base, edit, mask).bounds as R.Rect | null)
          : null,
        mask
      );
      return {
        ...page,
        tiles: page.tiles.map((tile) => ({
          ...tile,
          spriteRect: globalRect(tile.rect, [x, y]),
        })),
      };
    },
    state,
    width,
    x,
    y,
  };
};

export type RegionHandle = Omit<
  ReturnType<typeof regionHandle>,
  "state" | "plan"
> & {
  apply: () => number;
  variants: (n: number) => RegionHandle[];
};
export const createRegion = (
  source: RegionSource,
  box: R.Rect,
  initial?: RegionState
) => {
  const { plan, state, ...methods } = regionHandle(source, box, initial);
  const handle: RegionHandle = {
    ...methods,
    apply: () => plan().apply(),
    variants: (n: number) => {
      if (wholeNumber("variants", n) > 12) {
        throw new Error("Use up to 12 variants.");
      }
      return Array.from(
        { length: n },
        () => createRegion(source, box, state()).handle
      );
    },
  };
  return { handle, methods, plan, state };
};
