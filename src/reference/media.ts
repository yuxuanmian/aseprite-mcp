import { blendInto } from "../blend.ts";
import { blank } from "../raster.ts";
import type { Rect } from "../raster.ts";
import { aseprite } from "./aseprite.ts";
// Keep file and layer reads sequential to bound peak memory.
/* oxlint-disable no-await-in-loop */
import { bitmap, decode, size } from "./bitmap.ts";
import type { Frame, Media } from "./bitmap.ts";
import { pxls } from "./pxls.ts";
import type { Source } from "./storage.ts";
import { hash } from "./storage.ts";

const photo = async (bytes: Buffer): Promise<Media> => {
  if (
    bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" &&
    bytes.readUInt16BE(0) !== 65_496
  ) {
    throw new Error("Expected PNG or JPEG signature.");
  }
  const { width, height } = await bitmap(bytes).metadata();
  size(width, height);
  const small = await bitmap(bytes)
    .resize(8, 8, { fit: "fill" })
    .flatten({ background: "#555" })
    .greyscale()
    .raw()
    .toBuffer();
  const avg = small.reduce((n, v) => n + v, 0) / 64;
  const fingerprint = [
    width,
    height,
    Math.round(avg / 32),
    small.map((x) => +(x >= avg)).join(""),
  ].join("/");
  return {
    dependencies: [],
    fingerprint,
    frames: [
      {
        action: "",
        direction: 0,
        frame: 0,
        height,
        layers: [
          {
            name: "image",
            opacity: 255,
            pixels: () => decode(bytes),
            rect: [0, 0, width, height],
            x: 0,
            y: 0,
          },
        ],
        width,
      },
    ],
  };
};
export const ext = (p: string) => {
  if (/\.pxls(?:\.bytes)?$/iu.test(p)) {
    return "pxls";
  }
  if (/\.ase(?:prite)?$/iu.test(p)) {
    return "aseprite";
  }
  if (/\.png$/iu.test(p)) {
    return "png";
  }
  return /\.jpe?g$/iu.test(p) ? "jpeg" : null;
};
export const load = async (io: Source, path: string) => {
  const bytes = await io.read(path);
  const format = ext(path);
  let media: Media;
  if (format === "aseprite") {
    media = aseprite(bytes);
  } else if (format === "pxls") {
    media = await pxls(bytes, path, io);
  } else {
    media = await photo(bytes);
  }
  if (!media.frames.length || media.frames.length > 50_000) {
    throw new Error("Expected 1..50000 frames.");
  }
  const deps = [];
  for (const file of media.dependencies) {
    deps.push(hash(await io.read(file)));
  }
  return { ...media, digest: hash(bytes, ...deps) };
};

// oxlint-disable-next-line complexity -- local inverse transform and clipping in the inner pixel loop
export const render = async (f: Frame, layer?: number, rect?: Rect) => {
  size(f.width, f.height);
  const [left, top, w, h] = rect ?? [0, 0, f.width, f.height];
  const out = blank(w, h);
  for (const [i, l] of f.layers.entries()) {
    if (layer === undefined ? l.visible === false || !l.opacity : layer !== i) {
      continue;
    }
    if (!l.pixels) {
      throw new Error("Missing layer or atlas data.");
    }
    const source = await l.pixels();
    const [sx, sy] = l.scale ?? [1, 1];
    const cos = Math.cos(l.rotation ?? 0);
    const sin = Math.sin(l.rotation ?? 0);
    if (!sx || !sy) {
      continue;
    }
    const buffer = blank(w, h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const u = x + left + 0.5 - l.x;
        const v = y + top + 0.5 - l.y;
        const a = Math.floor(
          (cos * u + sin * v) / sx + (l.scale ? source.width / 2 : 0)
        );
        const b = Math.floor(
          (-sin * u + cos * v) / sy + (l.scale ? source.height / 2 : 0)
        );
        if (a < 0 || b < 0 || a >= source.width || b >= source.height) {
          continue;
        }
        const p = (a + b * source.width) * 4;
        buffer.data.set(source.data.subarray(p, p + 4), 4 * (y * w + x));
      }
    }
    blendInto(
      out.data,
      buffer.data,
      layer === undefined ? (l.mode ?? "normal") : "normal",
      layer === undefined ? l.opacity : 255
    );
  }
  return out;
};
