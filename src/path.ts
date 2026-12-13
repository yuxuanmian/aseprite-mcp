import { wholeNumber } from "./check.ts";
import { parseHex } from "./color.ts";
import { replacePixels } from "./geometry.ts";
import { clone, inside, point, polygonMask } from "./mask.ts";
import type { XY } from "./mask.ts";
import type { Canvas } from "./raster.ts";

export type Command =
  | ["M" | "L", number, number]
  | ["Q", number, number, number, number]
  | ["C", number, number, number, number, number, number]
  | ["Z"];
interface Stroke {
  color: string;
  width?: number;
  pixelPerfect?: boolean;
  fill?: string | boolean;
}
const sample = (points: XY[], t: number, continuous: boolean): XY => {
  const work = [...points];
  for (let n = work.length - 1; n > 0; n -= 1) {
    for (let i = 0; i < n; i += 1) {
      work[i] = [
        work[i][0] * (1 - t) + work[i + 1][0] * t,
        work[i][1] * (1 - t) + work[i + 1][1] * t,
      ];
    }
  }
  return continuous
    ? work[0]
    : [Math.round(work[0][0]), Math.round(work[0][1])];
};
const append = (out: XY[], p: XY, smooth: boolean) => {
  const b = out.at(-1);
  if (b && p[0] === b[0] && p[1] === b[1]) {
    return;
  }
  const a = out.at(-2);
  if (
    smooth &&
    a &&
    b &&
    Math.abs(a[0] - p[0]) === 1 &&
    Math.abs(a[1] - p[1]) === 1 &&
    (a[0] === b[0] || a[1] === b[1]) &&
    (p[0] === b[0] || p[1] === b[1])
  ) {
    out.pop();
  }
  out.push(p);
};
export const trace = (
  cv: Canvas,
  commands: Command[],
  smooth = true,
  continuous = false
) => {
  if (
    !Array.isArray(commands) ||
    !commands.length ||
    commands.length > 1024 ||
    commands[0][0] !== "M"
  ) {
    throw new Error("path: start with M, at most 1024 commands.");
  }
  const paths: XY[][] = [];
  let run: XY[] = [];
  let budget = 200_000;
  for (const cmd of commands) {
    const [op] = cmd;
    if (
      !Array.isArray(cmd) ||
      !Object.hasOwn({ C: 7, L: 3, M: 3, Q: 5, Z: 1 }, op) ||
      cmd.length !== { C: 7, L: 3, M: 3, Q: 5, Z: 1 }[op]
    ) {
      throw new Error("Malformed path command.");
    }
    if (op === "M") {
      const p: XY = [cmd[1], cmd[2]];
      point(cv, p);
      run = [p];
      paths.push(run);
      continue;
    }
    const pts = [run.at(-1) as XY];
    for (let j = 1; j < cmd.length; j += 2) {
      const p: XY = [Number(cmd[j]), Number(cmd[j + 1])];
      point(cv, p);
      pts.push(p);
    }
    if (op === "Z") {
      pts.push(run[0]);
    }
    let max = 0;
    for (let j = 1; j < pts.length; j += 1) {
      max = Math.max(
        max,
        Math.abs(pts[j][0] - pts[j - 1][0]),
        Math.abs(pts[j][1] - pts[j - 1][1])
      );
    }
    const steps = max * (pts.length - 1);
    budget -= steps;
    if (budget < 0) {
      throw new Error("Path is too long.");
    }
    for (let j = 1; j <= steps; j += 1) {
      append(
        run,
        sample(pts, j / steps, continuous),
        !continuous && smooth && pts.length > 2
      );
    }
  }
  return paths;
};
export const path = (cv: Canvas, commands: Command[], o: Stroke) => {
  const stroke = parseHex(o.color);
  const pen = wholeNumber("width", o.width ?? 1);
  const pad = Math.floor((pen - 1) / 2);
  const runs = trace(cv, commands, o.pixelPerfect !== false);
  const length = runs.reduce((n, p) => n + p.length, 0);
  if (pen > 64 || length * pen * pen > 8_000_000) {
    throw new Error("Use shorter strokes or a width of 1..64.");
  }
  const out = clone(cv);
  if (o.fill) {
    const fill = parseHex(typeof o.fill === "string" ? o.fill : o.color);
    const mask = new Uint8Array(cv.width * cv.height);
    if (length * cv.height > 32_000_000) {
      throw new Error("Filled path is too large.");
    }
    for (const run of runs) {
      polygonMask(cv, run, mask, 200_000);
    }
    for (let p = 0; p < mask.length; p += 1) {
      if (mask[p]) {
        out.data.set(fill, 4 * p);
      }
    }
  }
  for (const run of runs) {
    for (const [x, y] of run) {
      inside(cv, [x - pad, y - pad, pen, pen]);
      for (let j = y - pad; j < y - pad + pen; j += 1) {
        for (let i = x - pad; i < x - pad + pen; i += 1) {
          out.data.set(stroke, 4 * (j * cv.width + i));
        }
      }
    }
  }
  return replacePixels(cv, out);
};

export const stamp = (
  cv: Canvas,
  part: Canvas,
  o: { points?: XY[]; path?: Command[]; spacing?: number; offset?: XY }
) => {
  const spacing = wholeNumber(
    "spacing",
    o.spacing ?? Math.max(part.width, part.height)
  );
  if (!!o.points === !!o.path) {
    throw new Error("stamp: supply points or a path.");
  }
  const points =
    o.points ??
    trace(cv, o.path as Command[]).flatMap((run) =>
      run.filter((_, i) => i % spacing === 0)
    );
  if (
    !Array.isArray(points) ||
    points.length * part.width * part.height > 16_000_000
  ) {
    throw new Error("Too many stamp pixels.");
  }
  const [u, v] = o.offset ?? [0, 0];
  const out = clone(cv);
  for (const [x, y] of points) {
    inside(cv, [x + u, y + v, part.width, part.height]);
    for (let p = 0; p < part.width * part.height; p += 1) {
      if (!part.data[p * 4 + 3]) {
        continue;
      }
      const dest =
        (y + v + Math.floor(p / part.width)) * cv.width +
        x +
        u +
        (p % part.width);
      out.data.set(part.data.subarray(p * 4, p * 4 + 4), dest * 4);
    }
  }
  return replacePixels(cv, out);
};
