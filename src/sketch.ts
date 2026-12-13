import { compileSketch } from "../skills/pixel-art-draft/scripts/sketch.mjs";
import type { Workspace } from "./files.ts";
import type { Canvas } from "./raster.ts";
import type { SpriteDraft } from "./session.ts";

interface Placement {
  layers: string[];
  frame?: number;
  prefix?: string;
  below?: string;
}
const targets = (draft: SpriteDraft, layers: string[], options: Placement) => {
  const { layers: wanted, frame = 0, prefix = "", below } = options ?? {};
  if (
    !Array.isArray(wanted) ||
    !wanted.length ||
    new Set(wanted).size !== wanted.length ||
    wanted.some((name) => !layers.includes(name))
  ) {
    throw new Error(
      "sketch: choose distinct art layers from p.layers. Guides are preview only."
    );
  }
  if (!Number.isInteger(frame) || frame < 0 || frame >= draft.frames()) {
    throw new Error("sketch: invalid frame.");
  }
  const existing = new Set(draft.layers());
  if (below !== undefined && (!existing.has(below) || below.includes("/"))) {
    throw new Error("sketch: below must name an existing top-level layer.");
  }
  if (typeof prefix !== "string") {
    throw new TypeError("sketch: expected a string prefix.");
  }
  // Selection order is immaterial. Insert from the back towards the front.
  const names = layers.filter((name) => wanted.includes(name));
  const dest = names.map((name) => prefix + name);
  for (const name of dest) {
    if (
      !name.trim() ||
      name.includes("/") ||
      name.includes("\0") ||
      existing.has(name)
    ) {
      throw new Error(
        `sketch: invalid or existing layer ${JSON.stringify(name)}. Use a fresh prefix.`
      );
    }
  }
  return { below, dest, frame, names };
};

// Only normalized geometry and explicit art layers cross into execute.
// Keep preview files and all filesystem access out of the shared renderer.
export const sketchHandle = async <T>(
  source: unknown,
  workspace: Workspace,
  host: {
    get: (id: number) => SpriteDraft | undefined;
    image: (canvas: Canvas) => T;
    reserve: (bytes: number) => void;
  }
) => {
  const input =
    typeof source === "string" ? await workspace.loadSketch(source) : source;
  const { size, points, layers, paths, palette, paint } = compileSketch(input);
  const [width, height] = size;
  const pixels = (names: string[]) => {
    host.reserve(names.length * width * height * 4);
    return paint(names);
  };
  return {
    apply: (id: number, options: Placement) => {
      const draft = host.get(id);
      if (!draft || draft.width !== width || draft.height !== height) {
        throw new Error("sketch: open a same-size Sprite and pass its id.");
      }
      const { below, dest, frame, names } = targets(draft, layers, options);
      // Finish every fallible raster operation before staging even the first layer.
      const buffers = pixels(names);
      for (const [i, name] of dest.entries()) {
        draft.layer(name, { below });
        draft.writable(name, frame).set(buffers[i]);
      }
      return dest;
    },
    image: (name: string) =>
      host.image({ data: pixels([name])[0], height, width }),
    layers,
    palette,
    paths,
    points,
    size,
  };
};
