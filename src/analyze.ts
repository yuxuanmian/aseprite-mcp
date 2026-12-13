import { wholeNumber } from "./check.ts";
import { components, inside } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";
import type { RegionHandle } from "./region.ts";
import { renderSpriteView } from "./render.ts";
import type { Rendered } from "./render.ts";
import type { SpriteDraft } from "./session.ts";
import { anchorAt, padded } from "./spatial.ts";

interface Analysis {
  frame?: number;
  preview?: boolean;
  background?: string;
  scale?: number;
  colors?: boolean;
  components?: boolean;
  layers?: string[] | boolean;
}
export const layersOf = (d: SpriteDraft) => {
  const layers = d.layerInfo();
  const hidden = layers.filter((l) => !l.visible && l.group);
  return layers
    .filter((l) => !l.group)
    .map((l) => ({
      ...l,
      shown:
        l.visible &&
        l.opacity > 0 &&
        !hidden.some((h) => l.path.startsWith(`${h.path}/`)),
    }));
};
const canvas = (d: SpriteDraft, path: string, f: number): R.Canvas => ({
  data: d.readable(path, f),
  height: d.height,
  width: d.width,
});
const stats = (
  cv: R.Canvas,
  rect: R.Rect,
  coverage: Uint8Array,
  opaque: boolean
) => {
  const [x, y, w, h] = rect;
  let cx = 0;
  let cy = 0;
  let pixels = 0;
  let covered = 0;
  for (let j = y; j < y + h; j += 1) {
    for (let i = x; i < x + w; i += 1) {
      const at = j * cv.width + i;
      const alpha = cv.data[at * 4 + 3];
      if (alpha) {
        covered += coverage[at];
        if (opaque && alpha === 255) {
          coverage[at] = 1;
        }
        pixels += 1;
        cx += i;
        cy += j;
      }
    }
  }
  return {
    centroid: pixels ? [cx / pixels, cy / pixels] : null,
    covered,
    pixels,
  };
};
export const probe = (d: SpriteDraft, p: XY | R.Rect, frame = 0) => {
  if (wholeNumber("frame", frame, 0) >= d.frames()) {
    throw new Error("Frame outside sprite.");
  }
  const coverage = new Uint8Array(d.width * d.height);
  const flat = d.flatten(frame);
  const single = p.length === 2;
  const rect = inside(flat, single ? [...p, 1, 1] : p);
  const color = (cv: R.Canvas) =>
    single
      ? R.keyHex(R.keyAt(cv.data, 4 * (p[1] * cv.width + p[0])))
      : undefined;
  const layers = layersOf(d)
    .toReversed()
    .flatMap(({ path, shown, opacity, blend }) => {
      const cv = canvas(d, path, frame);
      const { pixels, covered } = stats(
        cv,
        rect,
        coverage,
        shown && opacity === 255 && blend === "normal"
      );
      return pixels
        ? [
            {
              blend,
              color: color(cv),
              colors: single ? undefined : R.colors(R.crop(cv, rect), 8),
              covered,
              opacity,
              path,
              pixels,
              shown,
            },
          ]
        : [];
    });
  return { composite: color(flat), layers, rect };
};
export const analyze = async (
  d: SpriteDraft,
  o: Analysis,
  region: (path: string, frame: number, box: R.Rect) => RegionHandle,
  save: (
    out: Rendered
  ) => Promise<{ path: string; width: number; height: number }>
) => {
  const f = wholeNumber("frame", o.frame ?? 0, 0);
  if (f >= d.frames()) {
    throw new Error("Frame outside sprite.");
  }
  const filter = o.layers;
  const coverage = new Uint8Array(d.width * d.height);
  const layers = layersOf(d)
    .toReversed()
    .map(({ path, shown, opacity, blend }) => {
      const box = d.bounds(path, f);
      const cv = canvas(d, path, f);
      const counts = box
        ? stats(
            cv,
            box,
            coverage,
            shown && opacity === 255 && blend === "normal"
          )
        : { centroid: null, covered: 0, pixels: 0 };
      return {
        bounds: box,
        center: box ? anchorAt(box) : null,
        path,
        shown,
        ...counts,
        colors: o.colors ? R.colors(cv, 12) : undefined,
        components: o.components ? components(cv, { limit: 8 }) : undefined,
      };
    })
    .toReversed()
    .filter((l) => !Array.isArray(filter) || filter.includes(l.path))
    .map((l, i) => ({ ...l, id: i + 1 }));
  const marks = layers.flatMap((l) =>
    l.bounds && l.shown ? [{ box: l.bounds, id: l.id }] : []
  );
  const view = o.preview
    ? await save(
        renderSpriteView([d.flatten(f)], {
          background: o.background,
          marks,
          scale: o.scale,
        })
      )
    : undefined;
  return {
    frame: f,
    layers,
    region: (id: number, padding = 0) => {
      const item = layers[wholeNumber("region id", id) - 1];
      if (!item?.bounds) {
        throw new Error("Unknown or empty layer.");
      }
      return region(item.path, f, padded(d, item.bounds, padding));
    },
    view,
  };
};
