import { formatHex, parseHex } from "./color.ts";

export type Band = [color: string, weight: number];
interface Paint {
  color?: string;
  bands?: Band[];
}
export interface Brush extends Paint {
  widths: number[];
  sections?: (Paint & { at: number })[];
  segments?: (Paint & { from: number; to: number })[];
}

const colors = ({ bands, color }: Paint) => {
  if (bands === undefined) {
    return [{ end: 1, rgba: parseHex(color) }];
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

  return stops.map(({ end, rgba }) => ({ end: end / sum, rgba }));
};
type Stops = ReturnType<typeof colors>;
const pick = (a: Stops, fraction: number, b = a, t = 0) => {
  for (let i = 0; i < a.length - 1; i += 1) {
    const edge = a[i].end + (b[i].end - a[i].end) * t;
    // Normalizing sampled weights can shift an exact pixel boundary by a few ulps.
    if (fraction < edge && (fraction === 0 || edge - fraction > 1e-12)) {
      return a[i].rgba;
    }
  }
  return a.at(-1)?.rgba ?? a[0].rgba;
};
const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
// Return the last stop at or before the projected position on the centreline.
const locate = (stops: { at: number }[], at: number) => {
  let lo = -1;
  let hi = stops.length;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    if (stops[mid].at <= at) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
};
const across = (o: Brush) => {
  const { sections } = o;
  if (sections === undefined) {
    const solid = colors(o);
    return (_at: number, f: number) => pick(solid, f);
  }
  if (
    o.color !== undefined ||
    o.bands !== undefined ||
    !Array.isArray(sections) ||
    sections.length < 2 ||
    sections.length > 64 ||
    sections[0]?.at !== 0 ||
    sections.at(-1)?.at !== 1
  ) {
    throw new Error(
      "stroke: use 2..64 sections from 0 to 1 instead of color or bands."
    );
  }
  const sorted = sections.map((s, i) => {
    if (!unit(s?.at) || (i && s.at <= sections[i - 1].at)) {
      throw new Error("stroke: section positions must increase.");
    }
    const stops = colors(s);
    return {
      at: s.at,
      order: stops.map((x) => formatHex(x.rgba)).join(","),
      stops,
    };
  });
  return (at: number, f: number) => {
    const i = locate(sorted, at);
    const a = sorted[i];
    const b = sorted[i + 1];
    if (!b) {
      return pick(a.stops, f);
    }
    const t = (at - a.at) / (b.at - a.at);
    // Interpolate boundaries only. Never invent a color between two palette entries.
    if (a.order === b.order) {
      return pick(a.stops, f, b.stops, t);
    }
    return pick(t < 0.5 ? a.stops : b.stops, f);
  };
};
export const strokeColors = (o: Brush) => {
  const base = across(o);
  if (o.segments === undefined) {
    return base;
  }
  const list = o.segments;
  if (!Array.isArray(list) || list.length > 64) {
    throw new Error("stroke: use up to 64 segments.");
  }
  const sorted = list.map((s, i) => {
    if (
      !unit(s?.from) ||
      !unit(s?.to) ||
      s.from >= s.to ||
      (i && s.from < list[i - 1].to)
    ) {
      throw new Error(
        "stroke: segments must be ordered, non-overlapping intervals in [0,1]."
      );
    }
    return { at: s.from, stops: colors(s), to: s.to };
  });
  return (at: number, f: number) => {
    const segment = sorted[locate(sorted, at)];
    if (segment && (at < segment.to || segment.to === 1)) {
      return pick(segment.stops, f);
    }
    return base(at, f);
  };
};
