import { wholeNumber } from "./check.ts";
import type { RegionCache, RegionState, SavedVariant } from "./drafts.ts";
import { inside } from "./mask.ts";
import * as R from "./raster.ts";
import { difference } from "./region-check.ts";
import type { createRegion } from "./region.ts";
import { renderSpriteView } from "./render.ts";
import type { SpriteDraft } from "./session.ts";

type Entry = ReturnType<typeof createRegion>;
export interface Variant {
  sprite: number;
  frame: number;
  prepare: () => ReturnType<Entry["plan"]>[];
}
interface Context {
  list: Variant[];
  open: (
    layer: string,
    frame: number,
    box: R.Rect,
    initial?: RegionState
  ) => Entry;
  cache: RegionCache;
  signature: () => string;
  saveView: (
    out: ReturnType<typeof renderSpriteView>
  ) => Promise<{ path: string; width: number; height: number }>;
}
interface Preview {
  rect?: R.Rect;
  scale?: number;
  background?: string;
}

export const variantsFor = (d: SpriteDraft, ctx: Context) => {
  const build = (
    layers: string[],
    frame: number,
    box: R.Rect,
    initial?: SavedVariant
  ) => {
    const signature = ctx.signature();
    const available = new Set(d.layers({ groups: false }));
    if (
      !Array.isArray(layers) ||
      !layers.length ||
      layers.some((p) => !available.has(p)) ||
      new Set(layers).size !== layers.length
    ) {
      throw new Error("variants: use distinct full pixel layer paths.");
    }
    const validate = () => {
      if (ctx.signature() !== signature) {
        throw new Error("Variant structure changed. Create new variants.");
      }
      if (layers.some((p) => d.linked(p, frame))) {
        throw new Error("Unlink target cels before editing variants.");
      }
    };
    validate();
    const regions = new Map(
      layers.map((p, i) => [
        p,
        ctx.open(p, frame, box, initial?.regions[i].state),
      ])
    );
    // No writes until every layer passes the same checks as an individual Region.
    const prepare = () => {
      validate();
      return [...regions.values()].map((entry) => entry.plan());
    };
    const variantId = ctx.list.push({ frame, prepare, sprite: d.id }) - 1;
    return {
      apply: () => prepare().reduce((n, plan) => n + plan.apply(), 0),
      draft: (name: string) => {
        validate();
        return ctx.cache.save(name, {
          box,
          frame,
          regions: [...regions].map(([layer, r]) => ({
            layer,
            state: r.state(),
          })),
          signature,
          sprite: d.id,
        });
      },
      region: (layer: string) => {
        const entry = regions.get(layer);
        if (!entry) {
          throw new Error("Layer not in this variant.");
        }
        return entry.methods;
      },
      variantId,
    };
  };
  const variants = (
    layers: string[],
    n: number,
    o: { frame?: number; rect?: R.Rect } = {}
  ) => {
    const frame = wholeNumber("frame", o.frame ?? 0, 0);
    if (wholeNumber("variants", n) > 12 || frame >= d.frames()) {
      throw new Error("Use 1..12 variants and an existing frame.");
    }
    const box = inside(
      { data: new Uint8Array(), height: d.height, width: d.width },
      o.rect ?? [0, 0, d.width, d.height]
    );
    return Array.from({ length: n }, () => build(layers, frame, box));
  };
  const compare = async (refs: { variantId: number }[], o: Preview = {}) => {
    if (!Array.isArray(refs) || !refs.length || refs.length > 12) {
      throw new Error("compare: use 1..12 layer variants.");
    }
    const choices = refs.map(
      (ref) => ctx.list[wholeNumber("variantId", ref?.variantId, 0)]
    );
    const frame = choices[0]?.frame;
    if (choices.some((v) => !v || v.sprite !== d.id || v.frame !== frame)) {
      throw new Error(
        "compare: use variants of this sprite and the same frame."
      );
    }
    const base = d.flatten(frame);
    const rect = inside(base, o.rect ?? [0, 0, d.width, d.height]);
    if (rect[2] * rect[3] * (choices.length + 1) > 16_000_000) {
      throw new Error("compare: crop the preview or reduce the variant count.");
    }
    const before = R.crop(base, rect);
    const panels = choices.map((v) => {
      const patches = v
        .prepare()
        .filter((p) => p.count)
        .map((p) => p.patch);
      return R.crop(d.flatten(frame, patches), rect);
    });
    const view = await ctx.saveView(
      renderSpriteView([before, ...panels], {
        background: o.background,
        scale: o.scale,
      })
    );
    return { ...view, diffs: panels.map((cv) => difference(before, cv, null)) };
  };
  const restoreVariant = (saved: SavedVariant) =>
    build(
      saved.regions.map((r) => r.layer),
      saved.frame,
      saved.box,
      saved
    );
  return { methods: { compare, variants }, restoreVariant };
};
