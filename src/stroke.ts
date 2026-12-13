import { parseHex } from "./color.ts";
import { replacePixels } from "./geometry.ts";
import { clone } from "./mask.ts";
import type { XY } from "./mask.ts";
import { trace } from "./path.ts";
import type { Command } from "./path.ts";
import type { Canvas } from "./raster.ts";

interface Brush {
  widths: number[];
  color?: string;
  bands?: [color: string, weight: number][];
}

const colors = ({ bands, color }: Brush) => {
  if (bands === undefined) {
    const solid = parseHex(color);
    return () => solid;
  }
  if (
    color !== undefined ||
    !Array.isArray(bands) ||
    !bands.length ||
    bands.length > 32
  ) {
    throw new Error("stroke: supply a color or 1..32 bands.");
  }
  let sum = 0;
  const stops = bands.map((band) => {
    if (
      !Array.isArray(band) ||
      band.length !== 2 ||
      !Number.isFinite(band[1]) ||
      band[1] <= 0 ||
      !Number.isFinite(sum + band[1])
    ) {
      throw new Error("stroke: expected [color, positive weight] bands.");
    }
    sum += band[1];
    return { end: sum, rgba: parseHex(band[0]) };
  });
  return (fraction: number) => {
    for (const stop of stops) {
      if (fraction * sum < stop.end || stop.end === sum) {
        return stop.rgba;
      }
    }
    throw new Error("stroke: invalid band position.");
  };
};
const widthAt = (widths: number[], fraction: number) => {
  const t = Math.min(1, fraction) * (widths.length - 1);
  const i = Math.floor(t);
  return widths[i] + ((widths[i + 1] ?? widths[i]) - widths[i]) * (t - i);
};

const segments = (cv: Canvas, input: Command[] | XY[]) => {
  if (!Array.isArray(input) || input.length < 2 || input.length > 1024) {
    throw new Error("stroke: use 2..1024 points or path commands.");
  }
  const commands: Command[] =
    typeof input[0][0] === "number"
      ? (input as XY[]).map((p, i) => [i ? "L" : "M", ...p])
      : (input as Command[]);
  const runs = trace(cv, commands, false, true);
  const [pts] = runs;
  if (runs.length !== 1 || pts.length < 2) {
    throw new Error("stroke: use one continuous nonempty path.");
  }
  let length = 0;
  const lines = pts.slice(1).map(([u, v], i) => {
    const [x, y] = pts[i];
    const dx = u - x;
    const dy = v - y;
    const size = Math.hypot(dx, dy);
    const offset = length;
    length += size;
    return { dx, dy, offset, size, x, y };
  });
  return { length, lines };
};

// Compare distances to the continuous centreline, not the last dab painted.
// Round joins share the nearest section's signed distance, keeping narrow bends filled.
export const stroke = (cv: Canvas, input: Command[] | XY[], o: Brush) => {
  const { widths } = o;
  if (
    !Array.isArray(widths) ||
    !widths.length ||
    widths.length > 1024 ||
    widths.some((w) => !Number.isFinite(w) || w < 1 || w > 64)
  ) {
    throw new Error("stroke: use 1..1024 widths in [1,64].");
  }
  const ink = colors(o);
  const { lines, length } = segments(cv, input);
  const radius = Math.max(...widths) / 2;
  if (lines.length * (2 * radius + 3) ** 2 > 16_000_000) {
    throw new Error("stroke: use a shorter or narrower path.");
  }
  const best = new Float64Array(cv.width * cv.height).fill(Infinity);
  const out = clone(cv);
  for (const { x, y, dx, dy, size, offset } of lines) {
    const left = Math.max(0, Math.ceil(x + Math.min(0, dx) - radius));
    const top = Math.max(0, Math.ceil(y + Math.min(0, dy) - radius));
    const right = Math.min(cv.width - 1, x + Math.max(0, dx) + radius);
    const bottom = Math.min(cv.height - 1, y + Math.max(0, dy) + radius);
    for (let j = top; j <= bottom; j += 1) {
      for (let i = left; i <= right; i += 1) {
        const u = i - x;
        const v = j - y;
        const t = Math.max(0, Math.min(1, (u * dx + v * dy) / (size * size)));
        const distance = Math.hypot(u - t * dx, v - t * dy);
        const index = j * cv.width + i;
        if (distance >= best[index]) {
          continue;
        }
        best[index] = distance;
        const width = widthAt(widths, (offset + t * size) / length);
        const side = dx * v - dy * u;
        // Half-open edges give even widths exactly N pixels on horizontal/vertical runs.
        if (distance > width / 2 || (distance === width / 2 && side >= 0)) {
          out.data.set(cv.data.subarray(4 * index, 4 * index + 4), 4 * index);
          continue;
        }
        const signed = side === 0 ? 0 : Math.sign(side) * distance;
        out.data.set(ink(0.5 + signed / width), 4 * index);
      }
    }
  }
  return replacePixels(cv, out);
};
