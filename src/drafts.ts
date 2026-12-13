import type { Link } from "./link.ts";
import type { Canvas, Rect } from "./raster.ts";

export interface RegionState {
  base: Canvas;
  edit: Canvas;
  mask: Uint8Array | null;
}
export interface SavedRegion extends RegionState {
  sprite: number;
  layer: string;
  frame: number;
  box: Rect;
  signature: string;
}

const lifetime = 30 * 60 * 1000;
const namePattern = /^[\p{L}\p{N}_.-]{1,60}$/u;
const size = (r: SavedRegion) =>
  r.base.data.byteLength * 2 + (r.mask?.length ?? 0);

// Never retain closures or Sprite Sessions in the cache. Sprite IDs are connection-local.
export const regionCache = (link: Link, maxBytes: number) => {
  const items = new Map<string, { snapshot: SavedRegion; expires: number }>();
  let connection = link.connectionId?.();
  const prune = () => {
    const current = link.connectionId?.();
    if (current !== connection) {
      items.clear();
      connection = current;
    }
    for (const [name, item] of items) {
      if (item.expires <= Date.now()) {
        items.delete(name);
      }
    }
  };
  return {
    list: () => {
      prune();
      return [...items.keys()];
    },
    load: (name: string) => {
      prune();
      const entry = items.get(name);
      if (!entry) {
        throw new Error(`Unknown or expired draft: ${name}`);
      }
      return entry.snapshot;
    },
    remove: (name: string) => items.delete(name),
    save: (name: string, snapshot: SavedRegion) => {
      prune();
      if (typeof name !== "string" || !namePattern.test(name)) {
        throw new Error(
          "Use a draft name of 1-60 letters, digits, dots, dashes or underscores."
        );
      }
      const prev = items.get(name);
      if (prev && prev.snapshot.sprite !== snapshot.sprite) {
        throw new Error("Draft name already used by another sprite.");
      }
      let bytes = size(snapshot);
      for (const [key, item] of items) {
        if (key !== name) {
          bytes += size(item.snapshot);
        }
      }
      if (bytes > maxBytes || (!prev && items.size >= 64)) {
        throw new Error("Draft cache full. Remove an old draft.");
      }
      items.set(name, {
        expires: Date.now() + lifetime,
        snapshot: structuredClone(snapshot),
      });
      return name;
    },
  };
};
export type RegionCache = ReturnType<typeof regionCache>;
