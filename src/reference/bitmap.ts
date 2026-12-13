import sharp from "sharp";

import type { BlendMode } from "../blend.ts";
import type { Canvas, Rect } from "../raster.ts";

export interface Layer {
  name: string;
  rect: Rect;
  x: number;
  y: number;
  opacity: number;
  mode?: BlendMode;
  visible?: boolean;
  atlas?: number;
  rotation?: number;
  scale?: [number, number];
  flags?: number;
  pixels?: () => Promise<Canvas>;
}
export interface Frame {
  action: string;
  direction: number;
  frame: number;
  width: number;
  height: number;
  layers: Layer[];
  duration?: number;
  ticks?: number;
  name?: string;
  loop?: number;
  flip?: number;
  shift?: number[];
}
export interface Media {
  frames: Frame[];
  dependencies: string[];
  fingerprint?: string;
}
const limit = 64 * 1024 * 1024;
export const bitmap = (data: Buffer) =>
  sharp(data, { failOn: "error", limitInputPixels: limit });
export const decode = async (data: Buffer, rect?: Rect): Promise<Canvas> => {
  const img = bitmap(data);
  if (rect) {
    const [left, top, width, height] = rect;
    img.extract({ height, left, top, width });
  }
  const { data: rgba, info } = await img
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: rgba, height: info.height, width: info.width };
};
export const size = (w: number, h: number) => {
  if (!(w > 0 && h > 0 && w * h <= limit)) {
    throw new Error("Unsupported image dimensions.");
  }
};
