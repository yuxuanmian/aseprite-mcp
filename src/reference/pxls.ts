// Keep file and layer reads sequential to bound peak memory.
/* oxlint-disable no-await-in-loop, no-bitwise */
import path from "node:path";

import type { Rect } from "../raster.ts";
import type { Frame, Layer, Media } from "./bitmap.ts";
import { decode, size } from "./bitmap.ts";
import type { Source } from "./storage.ts";

const cursor = (data: Buffer) => {
  let pos = 0;
  const take = (length: number) => {
    if (pos + length > data.length) {
      throw new Error("Truncated PXLS section.");
    }
    const out = data.subarray(pos, pos + length);
    pos += length;
    return out;
  };
  const u32 = () => take(4).readUInt32BE();
  const u16 = () => take(2).readUInt16BE();
  const str = () => take(u16()).toString("utf-8");
  const double = () => {
    const n = take(8).readDoubleBE();
    if (!Number.isFinite(n)) {
      throw new TypeError("Invalid PXLS transform.");
    }
    return n;
  };
  return {
    block: () => take(u32()),
    byte: () => take(1)[0],
    double,
    i16: () => take(2).readInt16BE(),
    remaining: () => data.length - pos,
    str,
    take,
    u16,
    u32,
  };
};
type AtlasEntry = Pick<Layer, "atlas" | "rect" | "pixels">;
const texture = async (io: Source, file: string, n: number) => {
  const dir = path.posix.dirname(file);
  const name = `${path.posix.basename(file)}.texture_${n}.png`;
  const local = path.posix.join(dir, name);
  if (io.allows(local)) {
    try {
      await io.stamp(local);
      return local;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
  const sibling = path.posix.join(path.posix.dirname(dir), "Texture2D", name);
  await io.stamp(sibling);
  return sibling;
};
const atlases = async (bytes: Buffer, file: string, io: Source) => {
  const pack = cursor(bytes);
  const regions = new Map<string, AtlasEntry>();
  const dependencies: string[] = [];
  const count = pack.u32();
  if (count > 64) {
    throw new Error("Too many PXLS atlases.");
  }
  for (let n = 0; n < count; n += 1) {
    const kind = pack.byte() - 22;
    const external = pack.byte() & 1;
    const margin = pack.byte();
    const total = pack.u32();
    if (total > 250_000) {
      throw new Error("Too many atlas regions.");
    }
    const entries = [];
    for (let i = 0; i < total; i += 1) {
      const id = pack.take(12).toString("hex");
      const rect: Rect = [
        pack.u32() + margin,
        pack.u32() + margin,
        pack.u32() - margin * 2,
        pack.u32() - margin * 2,
      ];
      entries.push({ id, rect });
    }
    let image: Buffer | undefined;
    let source = "";
    if (external) {
      size(pack.u32(), pack.u32());
      if (kind !== 0) {
        continue;
      }
      source = await texture(io, file, n);
      dependencies.push(source);
    } else {
      image = pack.block();
    }
    if (kind !== 0) {
      continue;
    }
    const buffer = { image, source };
    for (const { id, rect } of entries) {
      regions.set(id, {
        atlas: n,
        pixels: async () => {
          buffer.image ??= await io.read(buffer.source);
          return decode(buffer.image, rect);
        },
        rect,
      });
    }
  }
  return { dependencies, regions };
};
// oxlint-disable-next-line complexity -- decode ordered, versioned chunks in a single pass
export const pxls = async (
  bytes: Buffer,
  file: string,
  io: Source
): Promise<Media> => {
  const reader = cursor(bytes);
  if (reader.take(8).toString("hex") !== "7741a8ff50584c53") {
    throw new Error("Invalid PXLS header.");
  }
  const blocks = new Map<string, Buffer>();
  while (reader.remaining() >= 18) {
    blocks.set(reader.take(14).toString("ascii"), reader.block());
  }
  const pack = blocks.get("%PACK_SECTION%");
  const poses = blocks.get("%POSE_SECTION%");
  if (!pack || !poses) {
    throw new Error("Missing PXLS pack or poses.");
  }
  const { regions, dependencies } = await atlases(pack, file, io);
  const p = cursor(poses);
  const frames: Frame[] = [];
  const count = p.u32();
  let budget = 250_000;
  for (let i = 0; i < count; i += 1) {
    const header = cursor(p.block());
    header.byte();
    const flip = header.byte();
    header.byte();
    const action = header.str();
    const width = header.u16();
    const height = header.u16();
    size(width, height);
    for (let aim = p.byte(); aim; aim = p.byte()) {
      const seq = cursor(p.block());
      seq.take(9);
      const shift = [seq.i16(), seq.i16()];
      const loop = seq.i16();
      const total = p.u16();
      for (let frame = 0; frame < total; frame += 1) {
        const info = cursor(p.block());
        info.byte();
        const ticks = info.i16();
        const name = info.str();
        const layers: Layer[] = [];
        const length = p.i16();
        if (length < 0 || length > 4096 || frames.length >= 50_000) {
          throw new Error("Unsupported PXLS sequence size.");
        }
        for (let j = 0; j < length; j += 1) {
          budget -= 1;
          if (budget < 0) {
            throw new Error("Too many PXLS layers.");
          }
          const entry = regions.get(p.take(12).toString("hex"));
          const flags = p.byte();
          const title = p.str();
          const alpha = p.i16();
          if (flags & 8) {
            p.u32();
            continue;
          }
          const dx = p.i16() / 10;
          const dy = p.i16() / 10;
          const scale: [number, number] = [p.double(), p.double()];
          const rotation = p.double();
          p.take(8);
          const rect = entry?.rect ?? [0, 0, 0, 0];
          const x = width / 2 + dx + (rotation ? 0 : (rect[2] % 2) / 2);
          const y = height / 2 + dy + (rotation ? 0 : (rect[3] % 2) / 2);
          layers.push({
            ...entry,
            flags,
            name: title,
            opacity: Math.min(
              255,
              Math.round((Math.abs(alpha) * 255) / 10_000)
            ),
            rect,
            rotation,
            scale,
            visible: alpha > 0,
            x,
            y,
          });
        }
        frames.push({
          action,
          direction: aim - 10,
          flip,
          frame,
          height,
          layers,
          loop,
          name,
          shift,
          ticks,
          width,
        });
      }
    }
  }
  return { dependencies, frames };
};
