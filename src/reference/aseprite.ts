// Binary chunk flags require bitwise operations. Parse in stream order.
/* oxlint-disable no-bitwise */
import { inflateSync } from "node:zlib";

import { BLEND_MODES } from "../blend.ts";
import { blank } from "../raster.ts";
import type { Canvas } from "../raster.ts";
import type { Frame, Layer, Media } from "./bitmap.ts";
import { size } from "./bitmap.ts";

const string = (b: Buffer, i: number) => {
  const n = b.readUInt16LE(i);
  if (i + 2 + n > b.length) {
    throw new Error("Truncated Aseprite name.");
  }
  return b.toString("utf-8", i + 2, i + 2 + n);
};
const pixels = (
  data: Buffer,
  compressed: boolean,
  w: number,
  h: number,
  depth: number,
  transparent: number,
  palette: number[]
) => {
  const length = w * h * depth;
  const buf = compressed
    ? inflateSync(data, { maxOutputLength: length })
    : data;
  if (buf.length !== length) {
    throw new Error("Invalid cel size.");
  }
  if (depth === 4) {
    return { data: buf, height: h, width: w };
  }
  const cv = blank(w, h);
  for (let i = 0; i < w * h; i += 1) {
    const v = buf[i * depth];
    if (depth === 2) {
      cv.data.set([v, v, v, buf[i * 2 + 1]], i * 4);
    } else if (v !== transparent) {
      const c = palette[v] ?? 0;
      cv.data.set(
        [c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255, c & 255],
        i * 4
      );
    }
  }
  return cv;
};
interface Cel {
  w: number;
  h: number;
  draw: (pal: number[]) => Canvas;
}
interface Group {
  name: string;
  visible: boolean;
  opacity: number;
}
// oxlint-disable-next-line complexity -- decode ordered, versioned chunks in a single pass
export const aseprite = (b: Buffer): Media => {
  if (b.readUInt16LE(4) !== 0xa5_e0) {
    throw new Error("Invalid Aseprite header.");
  }
  const count = b.readUInt16LE(6);
  const width = b.readUInt16LE(8);
  const height = b.readUInt16LE(10);
  const depth = b.readUInt16LE(12) / 8;
  if (![1, 2, 4].includes(depth) || count > 20_000) {
    throw new Error("Unsupported Aseprite image.");
  }
  size(width, height);
  let pos = 128;
  const frames: Frame[] = [];
  const layers: (Group & { background: boolean; blend: number })[] = [];
  const groups: Group[] = [];
  const tags: {
    from: number;
    to: number;
    action: string;
    direction: number;
  }[] = [];
  const cels = new Map<string, Cel>();
  let palette: number[] = [];
  let budget = 200_000;
  for (let frame = 0; frame < count; frame += 1) {
    const end = pos + b.readUInt32LE(pos);
    if (
      end > b.length ||
      end < pos + 16 ||
      b.readUInt16LE(pos + 4) !== 0xf1_fa
    ) {
      throw new Error("Invalid Aseprite frame.");
    }
    const duration = b.readUInt16LE(pos + 8);
    pos += 16;
    const stack: { order: number; layer: Layer }[] = [];
    const colors = { palette };
    while (pos < end) {
      const len = b.readUInt32LE(pos);
      const type = b.readUInt16LE(pos + 4);
      budget -= 1;
      if (len < 6 || pos + len > end || budget < 0) {
        throw new Error("Invalid Aseprite chunk.");
      }
      const c = b.subarray(pos + 6, pos + len);
      pos += len;
      if (type === 0x20_04) {
        const flags = c.readUInt16LE(0);
        const kind = c.readUInt16LE(2);
        const level = c.readUInt16LE(4);
        if (kind === 2 || level > groups.length) {
          throw new Error("Unsupported tilemap or invalid layer hierarchy.");
        }
        groups.length = level;
        const parent = groups.at(-1);
        const layer = {
          background: !!(flags & 8),
          blend: c.readUInt16LE(10),
          name: (parent ? parent.name + "/" : "") + string(c, 16),
          opacity: Math.round(
            ((b.readUInt32LE(14) & 1 ? c[12] : 255) *
              (parent?.opacity ?? 255)) /
              255
          ),
          visible: !!(flags & 1) && (parent?.visible ?? true),
        };
        layers.push(layer);
        if (kind === 1) {
          groups.push(layer);
        }
      } else if (type === 0x20_05) {
        const index = c.readUInt16LE(0);
        const kind = c.readUInt16LE(7);
        const l = layers[index];
        if (!l || kind > 2) {
          throw new Error("Unsupported Aseprite cel.");
        }
        let cel: Cel | undefined;
        if (kind === 1) {
          cel = cels.get(`${index}/${c.readUInt16LE(16)}`);
        } else {
          const w = c.readUInt16LE(16);
          const h = c.readUInt16LE(18);
          size(w, h);
          cel = {
            draw: (pal) =>
              pixels(
                c.subarray(20),
                kind === 2,
                w,
                h,
                depth,
                l.background ? -1 : b[28],
                pal
              ),
            h,
            w,
          };
        }
        if (!cel) {
          throw new Error("Missing linked cel.");
        }
        const resolved = cel;
        cels.set(`${index}/${frame}`, cel);
        const x = c.readInt16LE(2);
        const y = c.readInt16LE(4);
        stack.push({
          layer: {
            mode: BLEND_MODES[l.blend],
            name: l.name,
            opacity: Math.round((l.opacity * c[6]) / 255),
            pixels: () => Promise.resolve(resolved.draw(colors.palette)),
            rect: [x, y, cel.w, cel.h],
            visible: l.visible,
            x,
            y,
          },
          order: index + c.readInt16LE(9),
        });
      } else if (type === 0x20_18) {
        let j = 10;
        for (let n = 0; n < c.readUInt16LE(0); n += 1) {
          const action = string(c, j + 17);
          tags.push({
            action,
            direction: c[j + 4],
            from: c.readUInt16LE(j),
            to: c.readUInt16LE(j + 2),
          });
          j += 19 + c.readUInt16LE(j + 17);
        }
      } else if (type === 0x20_19) {
        const first = c.readUInt32LE(4);
        const last = c.readUInt32LE(8);
        if (last > 255) {
          throw new Error("Unsupported palette.");
        }
        palette = palette.map((color) => color);
        let j = 20;
        for (let k = first; k <= last; k += 1) {
          palette[k] = c.readUInt32BE(j + 2);
          j += 6 + (c.readUInt16LE(j) & 1 ? 2 + c.readUInt16LE(j + 6) : 0);
        }
        colors.palette = palette;
      }
    }
    frames.push({
      action: "",
      direction: 0,
      duration,
      frame,
      height,
      layers: stack.toSorted((a, z) => a.order - z.order).map((x) => x.layer),
      width,
    });
  }
  for (const f of frames) {
    const tag = tags.find((t) => t.from <= f.frame && f.frame <= t.to);
    if (tag) {
      f.action = tag.action;
      f.direction = tag.direction;
    }
  }
  return { dependencies: [], frames };
};
