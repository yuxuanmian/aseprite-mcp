// The code-mode runtime: one execute() runs one agent program against a SpriteSession, then commits what is
// left as one undo step per sprite. Globals: sprite, sprites, image, ramp, palette, lib, use, help. Handles are plain objects of
// closures; mutable state is behind methods because psychoscript copies plain fields once at the boundary.
import { readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Runtime } from "psychoscript";
import type { Diagnostic } from "psychoscript";

import { analyze, probe } from "./analyze.ts";
import { messageOf, wholeNumber } from "./check.ts";
import { decodePng, encodePng } from "./codecs.ts";
import { ramp } from "./color.ts";
import { regionCache } from "./drafts.ts";
import type { RegionCache, RegionState } from "./drafts.ts";
import type { Workspace } from "./files.ts";
import { help } from "./help.ts";
import { inspection } from "./inspect.ts";
import { listLibs, mapError, prepare, readLib, saveLib } from "./library.ts";
import type { MappedError, Prepared } from "./library.ts";
import type { Link } from "./link.ts";
import { lint } from "./lint.ts";
import type { LintOptions, LintResult } from "./lint.ts";
import { components, inside } from "./mask.ts";
import type { ComponentOptions } from "./mask.ts";
import { anchor, motion } from "./motion.ts";
import * as R from "./raster.ts";
import { createRegion } from "./region.ts";
import type { RegionHandle } from "./region.ts";
import type { OnionGhosts } from "./render.ts";
import { buildSpriteExport, renderSpriteView } from "./render.ts";
import { sampleStroke } from "./sample-stroke.ts";
import { createSpriteStore } from "./session.ts";
import type {
  ArtistChange,
  CommitInfo,
  DiscardedSprite,
  Dither,
  FrameOptions,
  LayerOptions,
  QuantizeOptions,
  QuantizeResult,
  SpriteDraft,
  SpriteSession,
  SpriteSummary,
  TagDirection,
} from "./session.ts";
import { sketchHandle } from "./sketch.ts";
import type { Slice, SliceOptions } from "./slices.ts";
import type { AutoRead, TileRead, Space } from "./spatial.ts";
import { padded, readPixels, smartRead } from "./spatial.ts";
import { variantsFor } from "./variants.ts";
import type { Variant } from "./variants.ts";
import type { ColorMode } from "./wire.ts";

export { DESCRIPTION } from "./help.ts";
export type { ArtistChange, CommitInfo } from "./session.ts";

export interface Limits {
  draftBytes: number;
  maxOutputBytes: number;
  timeoutMs: number;
}

export interface RuntimeOptions {
  link: Link;
  workspace: Workspace;
  limits?: Partial<Limits>;
}

/** A rect, or "selection" for the artist's selection. */
type RectArg = R.Rect | "selection";
type WithRect<O> = Omit<O, "rect"> & { rect?: RectArg };

/**
 * What a program passes as `from` to copy(): a CelHandle, an ImageHandle, { layer, frame?, sprite? }, or { image }.
 * With translate.functions = "drop", handles cross as their plain data fields.
 */
interface CelRef {
  layer?: string;
  frame?: number;
  sprite?: number;
  image?: number;
}

/** A PNG loaded by image(); `image` indexes the run's loaded pictures. */
export interface ImageHandle {
  image: number;
  sampleStroke: (
    input: Parameters<typeof sampleStroke>[1],
    o?: Parameters<typeof sampleStroke>[2]
  ) => ReturnType<typeof sampleStroke>;
  smartRead: (
    o?: Parameters<typeof smartRead>[1]
  ) => ReturnType<typeof smartRead>;
  width: number;
  height: number;
  colors: (max?: number) => string[];
  components: (options?: ComponentOptions) => ReturnType<typeof components>;
  downscale: (factor: number) => ImageHandle;
  read: (o?: AutoRead) => TileRead;
}

export interface ExportOptions {
  scale?: number;
  tag?: string;
  sheet?: boolean;
  gif?: boolean;
  columns?: number;
  json?: "default" | "aseprite";
}

/** Absolute paths of the files written; width and height are one frame's size in them. */
export interface ExportResult {
  sheet?: string;
  json?: string;
  gif?: string;
  frames: number;
  width: number;
  height: number;
}

export interface CelHandle {
  layer: string;
  frame: number;
  sprite: number;
  clear: (r?: RectArg) => number;
  copy: (from: CelRef | undefined, o?: WithRect<R.CopyOptions>) => number;
  dither: (
    r: RectArg,
    colorA: string,
    colorB: string,
    o?: R.DitherOptions
  ) => number;
  ellipse: (r: RectArg, color: string, o?: R.FillOptions) => number;
  fill: (x: number, y: number, color: string) => number;
  line: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: string
  ) => number;
  map: (
    palette: R.Palette | undefined,
    rows: unknown,
    o?: R.MapOptions
  ) => number;
  outline: (
    color?: string | WithRect<R.OutlineOptions>,
    o?: WithRect<R.OutlineOptions>
  ) => number;
  px: (points: R.Point[]) => number;
  bounds: () => R.Rect | null;
  read: (o?: WithRect<AutoRead>) => TileRead;
  region: (rect: RectArg | "bounds", padding?: number) => RegionHandle;
  recolor: (
    mapping: Record<string, string>,
    o?: WithRect<R.RectOptions>
  ) => number;
  rect: (r: RectArg, color: string, o?: R.FillOptions) => number;
  shift: (dx: number, dy: number, o?: WithRect<R.RectOptions>) => number;
}

export interface ViewOptions {
  frame?: number | "all";
  rect?: RectArg;
  scale?: number;
  critique?: boolean;
  background?: string;
  grid?: boolean | number;
  rulers?: boolean;
  onion?: number | [before: number, after: number];
}

export interface ViewResult {
  path: string;
  width: number;
  height: number;
}

type LayerVariants = ReturnType<typeof variantsFor>["methods"];
export interface SpriteHandle
  extends
    ReturnType<typeof motion>,
    LayerVariants,
    ReturnType<typeof inspection> {
  analyze: (o?: Parameters<typeof analyze>[1]) => ReturnType<typeof analyze>;
  probe: (
    p: Parameters<typeof probe>[1],
    frame?: number
  ) => ReturnType<typeof probe>;
  id: number;
  name: string;
  width: number;
  height: number;
  colorMode: ColorMode;
  cel: (layer: string, frame?: number) => CelHandle;
  cels: (layer: string) => CelHandle[];
  changes: () => Promise<ArtistChange[]>;
  commit: (label?: unknown) => Promise<CommitInfo>;
  export: (nameOrPath: unknown, o?: ExportOptions) => Promise<ExportResult>;
  frame: (index: number, o?: FrameOptions) => void;
  frames: () => number;
  layer: (name: string, o?: LayerOptions) => void;
  layers: () => string[];
  lint: (o?: LintOptions) => LintResult;
  palette: () => string[];
  quantize: (
    colors: readonly string[] | R.Palette,
    o?: QuantizeOptions
  ) => QuantizeResult;
  slice: (name: string, o?: SliceOptions) => void;
  slices: () => Slice[];
  redo: (n?: number) => Promise<void>;
  resize: (
    width: number,
    height: number,
    o?: { x?: number; y?: number }
  ) => SpriteHandle;
  save: (path?: unknown) => Promise<unknown>;
  selection: () => R.Rect | null;
  setColorMode: (
    mode: ColorMode,
    o?: { dither?: Dither }
  ) => Promise<SpriteHandle>;
  setFrames: (count: number, o?: { duration?: unknown }) => void;
  setPalette: (
    colors: readonly string[] | { from: "art"; max?: number },
    o?: { remap?: boolean }
  ) => Promise<string[]>;
  tag: (
    name: string,
    from: number,
    to: number,
    o?: { direction?: TagDirection }
  ) => void;
  undo: (n?: number) => Promise<void>;
  view: (o?: ViewOptions) => Promise<ViewResult>;
}

interface Run {
  drafts: RegionCache;
  spaces: Space[];
  variants: Variant[];
  session: SpriteSession;
  handles: Map<number, SpriteHandle>;
  /** Pictures loaded by image() in this run, indexed by ImageHandle.image. */
  loaded: R.Canvas[];
  images: string[];
  regionBytesLeft: number;
  saveView: (
    name: string,
    out: ReturnType<typeof renderSpriteView>
  ) => Promise<ViewResult>;
  /** "map on \"body\"@0" -> opaque pixels dropped outside the canvas and the canvas size then. */
  clips: Map<string, { pixels: number; size: string }>;
  /** Libraries prepended to this run's program. */
  libraries: Set<string>;
}

export interface SpriteOptions {
  new?: [w: number, h: number];
  colorMode?: ColorMode;
  open?: unknown;
  id?: number;
  name?: string;
}

interface EnvelopeBase {
  commit: CommitInfo[];
  images: string[];
  logs?: readonly string[];
  ms: number;
}
export interface ExecuteSuccess extends EnvelopeBase {
  ok: true;
  value: unknown;
  /** Runtime diagnostics, then one line per drawing call that dropped pixels outside the canvas. */
  warnings?: readonly (Diagnostic | string)[];
}
export interface ExecuteFailure extends EnvelopeBase {
  ok: false;
  /** line is in the program, or in `library` when the error is inside a used library. */
  error: MappedError;
  discarded?: DiscardedSprite[];
}
/** What execute() hands back to the agent; it never rejects. */
export type ExecuteResult = ExecuteSuccess | ExecuteFailure;

export const DEFAULT_LIMITS: Limits = {
  draftBytes: 64 * 1024 * 1024,
  maxOutputBytes: 64_000,
  timeoutMs: 60_000,
};

const noteClip = (
  run: Run,
  call: string,
  pixels: number,
  draft: SpriteDraft
): void => {
  const seen = run.clips.get(call);
  run.clips.set(call, {
    pixels: (seen?.pixels ?? 0) + pixels,
    size: `${draft.width}x${draft.height}`,
  });
};

const selectionRect = (draft: SpriteDraft): R.Rect => {
  const sel = draft.selection;
  if (!sel) {
    throw new Error(
      `No selection in '${draft.name}'; pass a rect [x, y, w, h] instead.`
    );
  }
  return sel;
};
const rectOf = (draft: SpriteDraft, r: RectArg): R.Rect =>
  r === "selection" ? selectionRect(draft) : r;
const rectIn = (
  draft: SpriteDraft,
  o?: { rect?: RectArg }
): R.Rect | undefined =>
  o?.rect === undefined ? undefined : rectOf(draft, o.rect);

const DEFAULT_GRID_MAJOR = 8;

/** view grid: true = major line every 8 pixels, a number = every N, false or absent = no grid. */
const gridOption = (grid: unknown): number => {
  if (grid === undefined || grid === false) {
    return 0;
  }
  return grid === true ? DEFAULT_GRID_MAJOR : wholeNumber("view: grid", grid);
};

/** Neighbour frames for view onion skinning, nearest first, clamped to the sprite's frames. */
const onionGhosts = (
  frame: number,
  frameCount: number,
  onion: unknown,
  picture: (f: number) => R.Canvas
): OnionGhosts => {
  const [before, after] = Array.isArray(onion)
    ? [onion[0], onion[1]]
    : [onion, onion];
  const reach = (label: string, v: unknown, sign: number): number[] => {
    const count = wholeNumber(`view: onion ${label}`, v, 0);
    const out: number[] = [];
    for (let d = 1; d <= count; d += 1) {
      const f = frame + sign * d;
      if (f < 0 || f >= frameCount) {
        break;
      }
      out.push(f);
    }
    return out;
  };
  return {
    after: reach("after", after, 1).map(picture),
    before: reach("before", before, -1).map(picture),
  };
};

const checkMap = (palette: R.Palette | undefined, rows: string[]) => {
  const keys = new Set(Object.keys(palette ?? {}));
  for (const [j, row] of rows.entries()) {
    for (const ch of row) {
      if (ch === "." || ch === " " || keys.has(ch)) {
        continue;
      }
      throw new Error(
        `map: row ${j} uses key ${JSON.stringify(ch)}, which is not in the palette (keys: ${[...keys].join("") || "none"}). Use "." or space to skip a pixel.`
      );
    }
  }
};

const imageHandle = (run: Run, picture: R.Canvas): ImageHandle => {
  run.loaded.push(picture);
  return {
    colors: (max) => R.colors(picture, max),
    components: (options) => components(picture, options),
    downscale: (factor) => imageHandle(run, R.downscale(picture, factor)),
    height: picture.height,
    image: run.loaded.length - 1,
    read: (o) => readPixels(picture, o),
    sampleStroke: (input, o) => sampleStroke(picture, input, o),
    smartRead: (o) => smartRead(picture, o),
    width: picture.width,
  };
};

const loadedImage = (run: Run, ref: { image: number }): R.Canvas => {
  if (!Number.isInteger(ref?.image) || !run.loaded[ref.image]) {
    throw new Error("Expected an image from this program.");
  }
  return run.loaded[ref.image];
};

const signature = (d: SpriteDraft) =>
  JSON.stringify([
    d.name,
    d.width,
    d.height,
    d.frames(),
    d.colorMode,
    d.layers(),
  ]);
const openRegion = (
  run: Run,
  draft: SpriteDraft,
  layer: string,
  frame: number,
  box: R.Rect,
  initial?: RegionState
) => {
  const canvas = (data: Uint8Array) => ({
    data,
    height: draft.height,
    width: draft.width,
  });
  const ro = (f = frame, path = layer) => canvas(draft.readable(path, f));
  return createRegion(
    {
      anchor: (name) => anchor(draft, name),
      composite: (area, pixels, f = frame) => {
        inside(ro(f), area);
        const patch = pixels
          ? { layer, pixels, x: area[0], y: area[1] }
          : undefined;
        return R.crop(draft.flatten(f, patch), area);
      },
      frame,
      image: (picture) => imageHandle(run, picture),
      inspect: (frames, o) =>
        run.saveView(
          draft.name,
          renderSpriteView(frames, {
            background: o.background,
            grid: gridOption(o.grid),
            origin: o.rect ? [o.rect[0], o.rect[1]] : [0, 0],
            rulers: o.rulers === true,
            scale: o.scale,
          })
        ),
      layer,
      picture: (ref) => loadedImage(run, ref),
      read: ro,
      reserve: (bytes) => {
        if (bytes > run.regionBytesLeft) {
          throw new Error(
            "region: this program exceeds the region memory limit. Use smaller regions or split the work."
          );
        }
        run.regionBytesLeft -= bytes;
      },
      save: (name, area, snapshot) =>
        run.drafts.save(name, {
          ...snapshot,
          box: area,
          frame,
          layer,
          signature: signature(draft),
          sprite: draft.id,
        }),
      spaces: run.spaces,
      sprite: draft.id,
      write: () => canvas(draft.writable(layer, frame)),
    },
    box,
    initial
  );
};

const choicesFor = (run: Run, d: SpriteDraft) =>
  variantsFor(d, {
    cache: run.drafts,
    list: run.variants,
    open: (layer, f, box, initial) =>
      openRegion(run, d, layer, f, box, initial),
    saveView: (rendered) => run.saveView(d.name, rendered),
    signature: () => signature(d),
  });
const nativeRegion = (
  cv: R.Canvas,
  bits: Uint8Array,
  [x, y, w, h]: R.Rect,
  area: R.Rect
): RegionState => {
  const mask = new Uint8Array(area[2] * area[3]);
  for (let j = 0; j < h; j += 1) {
    mask.set(
      bits.subarray(j * w, (j + 1) * w),
      (y - area[1] + j) * area[2] + x - area[0]
    );
  }
  const base = R.crop(cv, area);
  return { base, edit: base, mask };
};

const celHandle = (
  run: Run,
  draft: SpriteDraft,
  layer: string,
  frame: number
): CelHandle => {
  draft.readable(layer, frame);
  const canvas = (data: Uint8Array): R.Canvas => ({
    data,
    height: draft.height,
    width: draft.width,
  });
  const cv = () => canvas(draft.writable(layer, frame));
  const ro = (f = frame, path = layer) => canvas(draft.readable(path, f));
  const draw = (method: string, fn: (c: R.Canvas) => number): number => {
    const c = cv();
    const n = fn(c);
    if (c.clipped) {
      noteClip(
        run,
        `${method} on ${JSON.stringify(layer)}@${frame}`,
        c.clipped,
        draft
      );
    }
    return n;
  };
  return {
    bounds: () => draft.bounds(layer, frame),
    clear: (r) => R.clear(cv(), r === undefined ? undefined : rectOf(draft, r)),
    copy: (from, o) => {
      if (from?.image !== undefined) {
        const picture = run.loaded[from.image];
        const rect = o?.rect;
        if (!picture || rect === "selection") {
          throw new Error(
            "copy: pass an image handle from image(path) (or { image: img.image }); rect is [x, y, w, h] in the image."
          );
        }
        return draw("copy", (c) => R.copy(c, picture, { ...o, rect }));
      }
      const src =
        from?.sprite === undefined ? draft : run.session.get(from.sprite);
      if (!src || typeof from?.layer !== "string") {
        throw new Error(
          "copy: pass a cel handle, { layer, frame } (add sprite: id for another sprite), or an image handle."
        );
      }
      const data = src.readable(from.layer, from.frame ?? 0);
      return draw("copy", (c) =>
        R.copy(
          c,
          { data, height: src.height, width: src.width },
          { ...o, rect: rectIn(src, o) }
        )
      );
    },
    dither: (r, colorA, colorB, o) =>
      draw("dither", (c) => R.dither(c, rectOf(draft, r), colorA, colorB, o)),
    ellipse: (r, color, o) =>
      draw("ellipse", (c) => R.ellipse(c, rectOf(draft, r), color, o)),
    fill: (x, y, color) => R.fill(cv(), x, y, color),
    frame,
    layer,
    line: (x0, y0, x1, y1, color) =>
      draw("line", (c) => R.line(c, x0, y0, x1, y1, color)),
    map: (palette, rows, o) => {
      const expanded = R.expandRows(rows);
      checkMap(palette, expanded);
      return draw("map", (c) => R.map(c, palette, expanded, o));
    },
    outline: (color, o) => {
      const [col, opts] =
        color && typeof color === "object" ? [undefined, color] : [color, o];
      return draw("outline", (c) =>
        R.outline(c, col, { ...opts, rect: rectIn(draft, opts) })
      );
    },
    px: (points) => draw("px", (c) => R.px(c, points)),
    read: (o) => readPixels(ro(), { ...o, rect: rectIn(draft, o) }),
    recolor: (mapping, o) =>
      R.recolor(cv(), mapping, { ...o, rect: rectIn(draft, o) }),
    rect: (r, color, o) =>
      draw("rect", (c) => R.rect(c, rectOf(draft, r), color, o)),
    region: (r, padding = 0) => {
      const box =
        r === "bounds" ? draft.bounds(layer, frame) : rectOf(draft, r);
      if (!box) {
        throw new Error("No artwork for region bounds.");
      }
      const area = padded(draft, inside(ro(), box), padding);
      const native =
        r === "selection"
          ? nativeRegion(ro(), draft.selectionMask(), box, area)
          : undefined;
      return openRegion(run, draft, layer, frame, area, native).handle;
    },
    shift: (dx, dy, o) =>
      draw("shift", (c) =>
        R.shift(c, dx, dy, { ...o, rect: rectIn(draft, o) })
      ),
    sprite: draft.id,
  };
};

const view = (
  run: Run,
  draft: SpriteDraft,
  o: ViewOptions = {}
): Promise<ViewResult> => {
  const n = draft.frames();
  const frames =
    o.frame === "all" ? Array.from({ length: n }, (_, f) => f) : [o.frame ?? 0];
  for (const f of frames) {
    if (!Number.isInteger(f) || f < 0 || f >= n) {
      throw new Error(
        `view: frame ${f} does not exist; the sprite has ${n} frame(s) (0-${n - 1}) or use "all".`
      );
    }
  }
  const r = o.rect === undefined ? null : rectOf(draft, o.rect);
  const picture = (f: number) =>
    r ? R.crop(draft.flatten(f), r) : draft.flatten(f);
  const ghosts =
    o.onion === undefined || o.frame === "all"
      ? undefined
      : onionGhosts(frames[0], n, o.onion, picture);
  const out = renderSpriteView(frames.map(picture), {
    background: o.background,
    critique: o.critique,
    ghosts,
    grid: gridOption(o.grid),
    origin: r ? [r[0], r[1]] : [0, 0],
    rulers: o.rulers === true,
    scale: o.scale,
  });
  return run.saveView(draft.name, out);
};

export const createRuntime = ({
  link,
  workspace,
  limits = {},
}: RuntimeOptions): {
  execute: (
    code: string,
    options?: { signal?: AbortSignal }
  ) => Promise<ExecuteResult>;
} => {
  const lim: Limits = { ...DEFAULT_LIMITS, ...limits };
  const drafts = regionCache(link, lim.draftBytes);
  const store = createSpriteStore({ draftBytes: lim.draftBytes, link });

  /** Writes <name>.png + <name>.json (the sheet) and/or <name>.gif, only after every part encoded. */
  const exportSprite = async (
    draft: SpriteDraft,
    nameOrPath: unknown,
    o: ExportOptions = {}
  ): Promise<ExportResult> => {
    if (typeof nameOrPath !== "string" || !nameOrPath) {
      throw new Error(
        'export: pass a name such as "slime" or an absolute path.'
      );
    }
    const { sheet = true, gif = false, json = "default" } = o;
    if (json !== "default" && json !== "aseprite") {
      throw new Error(
        `export: json must be "default" or "aseprite", got ${JSON.stringify(json)}.`
      );
    }
    const aseprite =
      json === "aseprite"
        ? {
            layers: draft.layerInfo(),
            slices: draft.slices('export({ json: "aseprite" })'),
            title: draft.name,
            version: draft.asepriteVersion,
          }
        : undefined;
    const base = nameOrPath.slice(
      0,
      nameOrPath.length - nodePath.extname(nameOrPath).length
    );
    const pathFor = (ext: string) => workspace.resolvePath(`${base}${ext}`);
    const [jsonPath, pngPath, gifPath] = await Promise.all([
      sheet ? pathFor(".json") : null,
      sheet ? pathFor(".png") : null,
      gif ? pathFor(".gif") : null,
    ]);
    await draft.commit("program");
    const frames = Array.from({ length: draft.frames() }, (_, f) =>
      draft.flatten(f)
    );
    const built = buildSpriteExport({
      aseprite,
      columns: o.columns,
      durations: draft.durations,
      frames,
      gif,
      scale: o.scale,
      sheet,
      sheetImageName: pngPath ? nodePath.basename(pngPath) : undefined,
      tag: o.tag,
      tags: draft.tags,
    });
    const files: [string, Buffer | string][] = [];
    const out: ExportResult = {
      frames: built.frames,
      height: built.height,
      width: built.width,
    };
    if (pngPath && jsonPath && built.sheetPng && built.sheetJson) {
      out.sheet = pngPath;
      out.json = jsonPath;
      files.push([pngPath, built.sheetPng], [jsonPath, built.sheetJson]);
    }
    if (gifPath && built.gif) {
      out.gif = gifPath;
      files.push([gifPath, built.gif]);
    }
    await Promise.all(files.map(([abs, body]) => writeFile(abs, body)));
    return out;
  };

  const spriteHandle = (run: Run, draft: SpriteDraft): SpriteHandle => {
    const { id, name, width, height, colorMode } = draft;
    // Handles copy width, height and colorMode once, so a change to them needs a new handle.
    const renew = (): SpriteHandle => {
      const fresh = spriteHandle(run, draft);
      run.handles.set(draft.id, fresh);
      return fresh;
    };
    return {
      ...motion(draft, lim.draftBytes),
      ...choicesFor(run, draft).methods,
      ...inspection(draft, {
        get: (spriteId) => run.session.get(spriteId),
        loaded: run.loaded,
        save: (render) => run.saveView(draft.name, render),
        spaces: run.spaces,
        variants: run.variants,
      }),
      analyze: (o = {}) =>
        analyze(
          draft,
          o,
          (l, f, box) => celHandle(run, draft, l, f).region(box),
          (out) => run.saveView(draft.name, out)
        ),
      cel: (layer, frame = 0) => celHandle(run, draft, layer, frame),
      cels: (layer) => {
        draft.readable(layer, 0);
        return Array.from({ length: draft.frames() }, (_, f) =>
          celHandle(run, draft, layer, f)
        );
      },
      changes: () => draft.changes(),
      colorMode,
      commit: (label = "checkpoint") => draft.commit(String(label)),
      export: (nameOrPath, o) => exportSprite(draft, nameOrPath, o),
      frame: (index, o) => {
        draft.frame(index, o ?? {});
      },
      frames: () => draft.frames(),
      height,
      id,
      layer: (layerName, o) => {
        draft.layer(layerName, o ?? {});
      },
      layers: () => draft.layers(),
      lint: (o) =>
        lint(
          {
            cel: (layer, frame) => draft.readable(layer, frame),
            durations: draft.durations,
            height: draft.height,
            layers: draft.layers({ groups: false }),
            tags: draft.tags,
            width: draft.width,
          },
          o
        ),
      name,
      palette: () => draft.palette(),
      probe: (p, f) => probe(draft, p, f),
      quantize: (colors, o) =>
        draft.quantize(
          Array.isArray(colors) ? colors : Object.values(colors ?? {}),
          o
        ),
      redo: (n) => draft.redo(n),
      resize: (w, h, o) => {
        for (const [layer, frame, pixels] of draft.resize(w, h, o ?? {})) {
          noteClip(
            run,
            `resize on ${JSON.stringify(layer)}@${frame}`,
            pixels,
            draft
          );
        }
        return renew();
      },
      save: async (path) => {
        const abs =
          path === undefined ? undefined : await workspace.resolvePath(path);
        return draft.save(abs);
      },
      selection: () => draft.selection,
      setColorMode: async (mode, o) => {
        await draft.setColorMode(mode, o ?? {});
        return renew();
      },
      setFrames: (count, o = {}) => {
        draft.setFrames(count, o.duration);
      },
      setPalette: (colors, o) => {
        if (Array.isArray(colors)) {
          return draft.setPalette({ colors, remap: o?.remap });
        }
        if (colors && typeof colors === "object" && "from" in colors) {
          return draft.setPalette(colors);
        }
        throw new Error(
          'setPalette: pass an array of colours (edit s.palette(), or Object.values(await palette("name"))) or { from: "art", max }.'
        );
      },
      slice: (sliceName, o) => {
        draft.slice(sliceName, o ?? {});
      },
      slices: () => draft.slices(),
      tag: (tagName, from, to, o) => {
        draft.tag(tagName, from, to, o ?? {});
      },
      undo: (n) => draft.undo(n),
      view: (o) => view(run, draft, o),
      width,
    };
  };

  const libs = (): string => {
    if (workspace.libDir === null) {
      throw new Error("lib: saved libraries are turned off in this daemon.");
    }
    return workspace.libDir;
  };

  const globals = (run: Run) => ({
    async draft(name?: string, options?: { remove?: boolean }) {
      if (name === undefined) {
        return drafts.list();
      }
      if (options?.remove) {
        return drafts.remove(name);
      }
      const saved = drafts.load(name);
      const d = await run.session.open({ id: saved.sprite });
      if (drafts.load(name) !== saved || signature(d) !== saved.signature) {
        throw new Error(
          "Draft sprite or structure changed. Read a new region."
        );
      }
      if ("regions" in saved) {
        return choicesFor(run, d).restoreVariant(saved);
      }
      return openRegion(run, d, saved.layer, saved.frame, saved.box, saved)
        .handle;
    },
    help: (topic?: unknown) => help(topic),
    async image(path: unknown): Promise<ImageHandle> {
      const abs = await workspace.resolvePath(path, ".png");
      try {
        return imageHandle(run, decodePng(await readFile(abs)));
      } catch (error) {
        throw new Error(`image('${abs}'): ${messageOf(error)}`, {
          cause: error,
        });
      }
    },
    lib(name?: unknown, code?: unknown): Promise<unknown> {
      if (name === undefined) {
        return listLibs(libs());
      }
      return code === undefined
        ? readLib(libs(), name)
        : saveLib(libs(), name, code);
    },
    palette: (name: string, colors?: Record<string, string>) =>
      colors === undefined
        ? workspace.loadPalette(name)
        : workspace.savePalette(name, colors),
    async part(name?: string, ref?: { image: number }) {
      if (name === undefined) {
        return workspace.listParts();
      }
      if (ref === undefined) {
        return imageHandle(run, decodePng(await workspace.loadPart(name)));
      }
      const cv = loadedImage(run, ref);
      await workspace.savePart(name, encodePng(cv.width, cv.height, cv.data));
      return name;
    },
    ramp: (base: string, keys: string, o?: { hueShift?: number }) =>
      ramp(base, keys, o),
    sketch: (source: unknown) =>
      sketchHandle(source, workspace, {
        get: (id) => run.session.get(id),
        image: (canvas) => imageHandle(run, canvas),
        reserve: (bytes) => {
          if (bytes > run.regionBytesLeft) {
            throw new Error(
              "sketch: pixel budget exceeded. Import fewer layers."
            );
          }
          run.regionBytesLeft -= bytes;
        },
      }),
    async sprite(o: SpriteOptions = {}): Promise<SpriteHandle> {
      const openPath =
        o.open === undefined ? undefined : await workspace.resolvePath(o.open);
      const draft = await run.session.open({
        colorMode: o.colorMode,
        id: o.id,
        name: o.name,
        new: o.new,
        openPath,
      });
      const existing = run.handles.get(draft.id);
      // undo, redo or a mode change can leave a handle's copied size or mode behind the draft.
      const current =
        existing?.width === draft.width &&
        existing.height === draft.height &&
        existing.colorMode === draft.colorMode;
      if (existing && current) {
        return existing;
      }
      const handle = spriteHandle(run, draft);
      run.handles.set(draft.id, handle);
      return handle;
    },
    sprites: (): Promise<SpriteSummary[]> => store.list(),
    use(name?: unknown): void {
      if (typeof name !== "string" || !run.libraries.has(name)) {
        throw new Error(
          `use(${JSON.stringify(name)}): write use("name") as its own top-level statement with a string literal; a library saved by this program is usable from the next one.`
        );
      }
    },
  });

  const execute = async (
    code: string,
    options?: { signal?: AbortSignal }
  ): Promise<ExecuteResult> => {
    const t0 = Date.now();
    const run: Run = {
      clips: new Map(),
      drafts,
      handles: new Map(),
      images: [],
      libraries: new Set(),
      loaded: [],
      regionBytesLeft: lim.draftBytes,
      saveView: async (name, out) => {
        const path = await workspace.saveView(name, out.png);
        run.images.push(path);
        return { height: out.height, path, width: out.width };
      },
      session: store.openSession(),
      spaces: [],
      variants: [],
    };
    const done = <E extends object>(e: E) => ({ ...e, ms: Date.now() - t0 });
    let prepared: Prepared;
    try {
      prepared = await prepare(workspace.libDir, code);
    } catch (error) {
      return done({
        commit: [],
        error: { kind: "LibraryError", message: messageOf(error) },
        images: [],
        ok: false as const,
      });
    }
    run.libraries = new Set(prepared.libraries);
    let r: Runtime.Result;
    try {
      const runtime = Runtime.make({
        globals: () => globals(run),
        limits: {
          maxOutputBytes: lim.maxOutputBytes,
          timeoutMs: lim.timeoutMs,
        },
        translate: { functions: "drop" },
      });
      r = await runtime.execute(prepared.code, { signal: options?.signal });
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      r = {
        error: {
          kind: aborted ? "Aborted" : "ExecutionFailure",
          message: aborted
            ? `Execution aborted${error.cause ? `: ${messageOf(error.cause)}` : "."}`
            : messageOf(error),
        },
        metadata: null,
        ok: false,
      };
    }
    const logs = r.logs?.length ? { logs: r.logs } : {};
    const discarded = (): { discarded?: DiscardedSprite[] } => {
      const list = run.session.discarded();
      return list.length ? { discarded: list } : {};
    };
    if (!r.ok) {
      return done({
        commit: [...run.session.commits],
        error: mapError(prepared, r.error),
        ok: false as const,
        ...discarded(),
        images: run.images,
        ...logs,
      });
    }
    if (options?.signal?.aborted) {
      return done({
        commit: [...run.session.commits],
        error: { kind: "Aborted", message: "Execution aborted." },
        ok: false as const,
        ...discarded(),
        images: run.images,
        ...logs,
      });
    }
    try {
      await run.session.commitAll();
    } catch (error) {
      return done({
        commit: [...run.session.commits],
        error: { kind: "CommitFailed", message: messageOf(error) },
        ok: false as const,
        ...discarded(),
        images: run.images,
        ...logs,
      });
    }
    const clipped = [...run.clips].map(
      ([call, { pixels, size }]) =>
        `${call} dropped ${pixels} pixel${pixels === 1 ? "" : "s"} outside the ${size} canvas`
    );
    const all = [...(r.warnings ?? []), ...clipped];
    const warnings = all.length ? { warnings: all } : {};
    return done({
      commit: [...run.session.commits],
      images: run.images,
      ok: true as const,
      value: r.value,
      ...logs,
      ...warnings,
    });
  };

  return { execute };
};
