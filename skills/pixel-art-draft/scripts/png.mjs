import { readFileSync, statSync } from "node:fs";
// Minimal PNG support for small, non-interlaced references. Uses native CRC and zlib.
import { crc32, deflateSync, inflateSync } from "node:zlib";

const magic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const chunk = (name, data = Buffer.alloc(0)) => {
  const b = Buffer.alloc(data.length + 12);
  b.writeUInt32BE(data.length);
  b.write(name, 4);
  b.set(data, 8);
  b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
  return b;
};

export const png = (w, h, pixels) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w);
  header.writeUInt32BE(h, 4);
  header.set([8, 6], 8);
  const stride = 4 * w + 1;
  const rows = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    rows.set(pixels.subarray(4 * w * y, 4 * w * (y + 1)), y * stride + 1);
  }
  return Buffer.concat([
    magic,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 5 })),
    chunk("IEND"),
  ]);
};

const paeth = (a, b, c) => {
  const x = Math.abs(b - c);
  const y = Math.abs(a - c);
  const z = Math.abs(a + b - 2 * c);
  if (x <= y && x <= z) {
    return a;
  }
  return y <= z ? b : c;
};

const chunks = (file) => {
  if (statSync(file).size > 32 * 1024 * 1024) {
    throw new Error("Reference PNG exceeds 32 MiB");
  }
  const b = readFileSync(file);
  if (!b.subarray(0, 8).equals(magic)) {
    throw new Error("Expected a PNG reference");
  }
  let alpha;
  let end = false;
  let head;
  let pal;
  const compressed = [];
  for (let i = 8; i + 12 <= b.length;) {
    const n = b.readUInt32BE(i);
    const name = b.toString("ascii", i + 4, i + 8);
    if (
      i + n + 12 > b.length ||
      crc32(b.subarray(i + 4, i + n + 8)) !== b.readUInt32BE(i + n + 8)
    ) {
      throw new Error("Corrupt PNG chunk");
    }
    const d = b.subarray(i + 8, i + n + 8);
    if (name === "IHDR") {
      head = d;
    }
    if (name === "PLTE") {
      pal = d;
    }
    if (name === "tRNS") {
      alpha = d;
    }
    if (name === "IDAT") {
      compressed.push(d);
    }
    if (name === "IEND") {
      end = true;
      break;
    }
    i += n + 12;
  }
  if (!end || head?.length !== 13 || !compressed.length) {
    throw new Error("Incomplete reference PNG");
  }
  return { alpha, compressed, head, pal };
};
const format = (head, w, h) => {
  if (head.readUInt32BE(0) !== w || head.readUInt32BE(4) !== h) {
    throw new Error(`Reference PNG must be ${w}x${h} at native size`);
  }
  const depth = head.readUInt8(8);
  const type = head.readUInt8(9);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (
    !channels ||
    head[10] ||
    head[11] ||
    head[12] ||
    !(depth === 8 || (channels === 1 && [1, 2, 4].includes(depth)))
  ) {
    throw new Error(
      "Use a non-interlaced 8-bit RGB, RGBA, grayscale or indexed PNG"
    );
  }
  return { channels, depth, type };
};
const unfilter = (filter, row, last, step) => {
  if (filter > 4) {
    throw new Error("Unknown PNG filter");
  }
  if (!filter) {
    return;
  }
  for (let i = 0; i < row.length; i += 1) {
    const left = row[i - step] ?? 0;
    const above = last[i];
    if (filter === 1) {
      row[i] += left;
    } else if (filter === 2) {
      row[i] += above;
    } else if (filter === 3) {
      row[i] += Math.floor((left + above) / 2);
    } else {
      row[i] += paeth(left, above, last[i - step] ?? 0);
    }
  }
};
export const reference = (file, w, h) => {
  const { alpha, compressed, head, pal } = chunks(file);
  const { channels, depth, type } = format(head, w, h);
  const step = Math.ceil((depth * channels) / 8);
  const n = Math.ceil((w * depth * channels) / 8);
  const expected = h * (n + 1);
  const raw = inflateSync(Buffer.concat(compressed), {
    maxOutputLength: expected,
  });
  if (raw.length !== expected) {
    throw new Error("Bad reference row length");
  }
  const out = Buffer.alloc(w * h * 4);
  const mask = 2 ** depth - 1;
  let p = 0;
  let last = Buffer.alloc(n);
  for (let y = 0; y < h; y += 1) {
    const filter = raw[p];
    p += 1;
    const row = raw.subarray(p, p + n);
    p += n;
    unfilter(filter, row, last, step);
    for (let x = 0; x < w; x += 1) {
      const i = x * channels;
      const pos = 4 * (y * w + x);
      if (type === 3 || type === 0) {
        const packed = row[Math.floor((x * depth) / 8)];
        const shift = 8 - depth - ((x * depth) % 8);
        const k = Math.floor(packed / 2 ** shift) % (mask + 1);
        if (type === 3) {
          if (!pal || 3 * k + 2 >= pal.length) {
            throw new Error("Missing PNG palette entry");
          }
          out.set(
            [pal[3 * k], pal[3 * k + 1], pal[3 * k + 2], alpha?.[k] ?? 255],
            pos
          );
        } else {
          const g = (k * 255) / mask;
          out.set([g, g, g, alpha?.readUInt16BE(0) === k ? 0 : 255], pos);
        }
      } else if (type === 4) {
        out.set([row[i], row[i], row[i], row[i + 1]], pos);
      } else {
        const transparent =
          type === 2 &&
          alpha &&
          [0, 1, 2].every((k) => alpha.readUInt16BE(k * 2) === row[i + k]);
        const opacity = transparent ? 0 : 255;
        out.set(
          [row[i], row[i + 1], row[i + 2], type === 6 ? row[i + 3] : opacity],
          pos
        );
      }
    }
    last = row;
  }
  return out;
};
