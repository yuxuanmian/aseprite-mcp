type XY = [number, number];
type Segment =
  | ["M" | "L", number, number]
  | ["Q", number, number, number, number]
  | ["Z"];
type Shape = { color: string; outline?: string } & (
  | { op: "line" | "q" | "poly" | "fill"; path: Segment[]; widths: number[] }
  | { op: "oval"; center: XY; rx: number; ry: number; angle: number }
);
export function compileSketch(doc: unknown): {
  size: XY;
  points: Record<string, XY>;
  palette: Record<string, string>;
  layers: string[];
  paths: Record<string, Shape[]>;
  paint: (names: string[]) => Buffer[];
  preview: (base?: Buffer) => Buffer;
};
