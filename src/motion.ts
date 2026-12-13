import { wholeNumber } from "./check.ts";
import { transform } from "./geometry.ts";
import type { Affine } from "./geometry.ts";
import { clone, point } from "./mask.ts";
import type { XY } from "./mask.ts";
import * as R from "./raster.ts";
import { difference } from "./region-check.ts";
import type { SpriteDraft } from "./session.ts";

const marker = "aseprite-mcp:anchor";
export const anchor = (
  d: SpriteDraft,
  name: string,
  p?: XY | null
): XY | null => {
  if (typeof name !== "string" || !name.length) {
    throw new Error("Use a nonempty anchor name.");
  }
  const key = `@anchor/${name}`;
  const existing = d.slices("anchor").find((item) => item.name === key);
  if (existing && existing.data !== marker) {
    throw new Error("The anchor name conflicts with an existing slice.");
  }
  if (p === null) {
    if (existing) {
      d.slice(key, { remove: true });
    }
    return null;
  }
  if (p !== undefined) {
    point({ data: new Uint8Array(), height: d.height, width: d.width }, p);
    d.slice(key, { bounds: [...p, 1, 1], data: marker });
    return p;
  }
  if (!existing) {
    throw new Error(`No anchor named ${name}`);
  }
  return [existing.bounds[0], existing.bounds[1]];
};
const pivotOf = (d: SpriteDraft, p?: XY | string) =>
  typeof p === "string" ? (anchor(d, p) ?? undefined) : p;
const frameOf = (d: SpriteDraft, frame: number) => {
  if (wholeNumber("frame", frame, 0) >= d.frames()) {
    throw new Error("Frame outside sprite. Create frames first.");
  }
  return frame;
};
const layersOf = (d: SpriteDraft, paths: string[]) => {
  const available = d.layers({ groups: false });
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.some((path) => !available.includes(path)) ||
    new Set(paths).size !== paths.length
  ) {
    throw new Error("Supply distinct pixel layer paths.");
  }
  return paths;
};
const cel = (d: SpriteDraft, path: string, frame: number): R.Canvas => ({
  data: d.readable(path, frame),
  height: d.height,
  width: d.width,
});
interface Pose {
  frame: number;
  transform: Affine;
}
const stage = (
  d: SpriteDraft,
  layers: string[],
  poses: Pose[],
  source: number,
  limit: number
) => {
  const bytes =
    d.width * d.height * 4 * layersOf(d, layers).length * poses.length;
  if (bytes > limit) {
    throw new Error("Too many motion pixels for one operation.");
  }
  frameOf(d, source);
  // Complete every validation and sampling pass before touching shared draft buffers.
  const changes = [];
  for (const layer of layers) {
    const base = cel(d, layer, source);
    for (const pose of poses) {
      const f = frameOf(d, pose.frame);
      if (d.linked(layer, f)) {
        throw new Error(
          "Motion would affect linked cels. Unlink target frames first."
        );
      }
      const cv = clone(base);
      transform(cv, pose.transform);
      const diff = difference(cel(d, layer, f), cv, null);
      if (diff.pixels) {
        changes.push({ data: cv.data, frame: f, layer, pixels: diff.pixels });
      }
    }
  }
  let pixels = 0;
  for (const item of changes) {
    d.writable(item.layer, item.frame).set(item.data);
    pixels += item.pixels;
  }
  return { cels: changes.length, pixels };
};
interface Group extends Omit<Affine, "pivot"> {
  frame?: number;
  pivot?: string | XY;
}
interface Key {
  frame: number;
  dx?: number;
  dy?: number;
  rotate?: number;
  scale?: number | XY;
}
interface Tween {
  layers: string[];
  keyframes: Key[];
  frames?: XY;
  source?: number;
  pivot?: XY | string;
  easing?: "linear" | "easeInOut";
}
const prepareKey = (d: SpriteDraft, k: Key) => {
  const [x, y] =
    typeof k.scale === "number" ? [k.scale, k.scale] : (k.scale ?? [1, 1]);
  const values = [k.dx ?? 0, k.dy ?? 0, k.rotate ?? 0, x, y];
  if (!values.every(Number.isFinite) || x <= 0 || y <= 0) {
    throw new Error("Invalid keyframe.");
  }
  return { frame: frameOf(d, k.frame), values };
};
const interpolate = (d: SpriteDraft, o: Tween): Pose[] => {
  if (
    !Array.isArray(o.keyframes) ||
    o.keyframes.length < 2 ||
    o.keyframes.length > d.frames()
  ) {
    throw new Error("Use two or more keyframes.");
  }
  const keys = o.keyframes.map((k) => prepareKey(d, k));
  if (keys.some((k, i) => i > 0 && keys[i - 1].frame >= k.frame)) {
    throw new Error("Keyframe numbers must increase.");
  }
  const first = keys[0].frame;
  const last = keys.at(-1)?.frame ?? first;
  const [a, b] = o.frames ?? [first, last];
  frameOf(d, a);
  frameOf(d, b);
  if (
    a < first ||
    b > last ||
    a > b ||
    !["linear", "easeInOut"].includes(o.easing ?? "linear")
  ) {
    throw new Error(
      "Choose a range within the keys and linear or easeInOut easing."
    );
  }
  const pivot = pivotOf(d, o.pivot);
  let i = 0;
  return Array.from({ length: b - a + 1 }, (_, j) => {
    const frame = a + j;
    while (keys[i + 1].frame < frame) {
      i += 1;
    }
    const start = keys[i];
    const end = keys[i + 1];
    const t = (frame - start.frame) / (end.frame - start.frame);
    const ratio = o.easing === "easeInOut" ? t * t * (3 - 2 * t) : t;
    const [dx, dy, rotate, x, y] = start.values.map(
      (v, k) => v + (end.values[k] - v) * ratio
    );
    return {
      frame,
      transform: {
        pivot,
        rotate,
        scale: [x, y],
        translate: [Math.round(dx), Math.round(dy)],
      },
    };
  });
};

interface MotionOptions {
  frames?: XY;
  layers?: string[];
  fixed?: string[];
  joints?: [string, string][];
  loop?: boolean;
  maxStep?: number;
  maxPixelDelta?: number;
  maxLoopPixels?: number;
}
const contact = (a: R.Canvas, b: R.Canvas) => {
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (!a.data[(y * a.width + x) * 4 + 3]) {
        continue;
      }
      for (
        let j = Math.max(0, y - 1);
        j <= Math.min(a.height - 1, y + 1);
        j += 1
      ) {
        for (
          let i = Math.max(0, x - 1);
          i <= Math.min(a.width - 1, x + 1);
          i += 1
        ) {
          if (b.data[(j * a.width + i) * 4 + 3]) {
            return true;
          }
        }
      }
    }
  }
  return false;
};
const measure = (cv: R.Canvas) => {
  let count = 0;
  let cx = 0;
  let cy = 0;
  const colors = new Set<number>();
  for (let i = 0; i < cv.data.length; i += 4) {
    const color = R.keyAt(cv.data, i);
    if (!color) {
      continue;
    }
    count += 1;
    colors.add(color);
    cx += (i / 4) % cv.width;
    cy += Math.floor(i / 4 / cv.width);
  }
  return { colors, count, x: cx / (count || 1), y: cy / (count || 1) };
};
type Report = (
  check: string,
  frame: number,
  layer: string,
  value: number
) => void;
const audit = (
  d: SpriteDraft,
  layer: string,
  [first, last]: XY,
  o: MotionOptions,
  report: Report
) => {
  const initial = cel(d, layer, first);
  const base = measure(initial);
  let prev = base;
  for (let f = first + 1; f <= last; f += 1) {
    const cv = cel(d, layer, f);
    const cur = measure(cv);
    const delta = Math.abs(cur.count - prev.count);
    const step = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const colors = cur.colors.difference(base.colors).size;
    if (colors) {
      report("new-colors", f, layer, colors);
    }
    if (delta > (o.maxPixelDelta ?? Math.max(2, prev.count * 0.2))) {
      report("pixel-count", f, layer, delta);
    }
    if (cur.count && prev.count && step > (o.maxStep ?? 4)) {
      report("jump", f, layer, step);
    }
    if (o.fixed?.includes(layer)) {
      const n = difference(initial, cv, null).pixels;
      if (n) {
        report("fixed", f, layer, n);
      }
    }
    prev = cur;
  }
  if (o.loop) {
    const n = difference(initial, cel(d, layer, last), null).pixels;
    if (n > (o.maxLoopPixels ?? 0)) {
      report("loop", last, layer, n);
    }
  }
};
const motionCheck = (d: SpriteDraft, o: MotionOptions) => {
  const [a, b] = o.frames ?? [0, d.frames() - 1];
  if (frameOf(d, a) > frameOf(d, b)) {
    throw new Error("Invalid frame range.");
  }
  for (const n of [o.maxStep, o.maxPixelDelta, o.maxLoopPixels]) {
    if (n !== undefined && (!Number.isFinite(n) || n < 0)) {
      throw new Error("Invalid motion threshold.");
    }
  }
  const paths = layersOf(d, [
    ...new Set([
      ...(o.layers ?? d.layers({ groups: false })),
      ...(o.fixed ?? []),
    ]),
  ]);
  const joints = o.joints ?? [];
  if (
    (joints.length + paths.length) * (b - a + 1) * d.width * d.height >
    64_000_000
  ) {
    throw new Error("Inspect fewer frames or layers.");
  }
  const issues: {
    check: string;
    frame: number;
    layer: string;
    value: number;
  }[] = [];
  let total = 0;
  const report: Report = (check, frame, layer, value) => {
    total += 1;
    if (issues.length < 100) {
      issues.push({ check, frame, layer, value });
    }
  };
  for (const layer of paths) {
    audit(d, layer, [a, b], o, report);
  }
  for (const joint of joints) {
    if (joint.length !== 2) {
      throw new Error("Supply pairs of layer paths.");
    }
    const [left, right] = layersOf(d, joint);
    for (let f = a; f <= b; f += 1) {
      if (!contact(cel(d, left, f), cel(d, right, f))) {
        report("detached", f, joint.join(" + "), 1);
      }
    }
  }
  return { issues, total };
};
export const motion = (d: SpriteDraft, limit: number) => ({
  anchor: (name: string, p?: XY | null) => anchor(d, name, p),
  motionCheck: (o: MotionOptions = {}) => motionCheck(d, o),
  transformGroup: (layers: string[], o: Group) => {
    const { frame = 0, pivot, ...rest } = o;
    const pose = { frame, transform: { ...rest, pivot: pivotOf(d, pivot) } };
    return stage(d, layers, [pose], frame, limit);
  },
  tween: (o: Tween) => {
    const poses = interpolate(d, o);
    return stage(d, o.layers, poses, o.source ?? poses[0].frame, limit);
  },
});
