#!/usr/bin/env node
// Static, pixel-aligned pose sketches. No runtime dependencies beyond Node.
import { readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { png, reference } from "./png.mjs";

const check = (ok, msg) => {
  if (!ok) {
    throw new Error(msg);
  }
};
const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const xy = (p) =>
  Array.isArray(p) && p.length === 2 && p.every((v) => int(v, -4096, 4096));
const own = (obj, k) => Object.hasOwn(obj, k);
const label = (doc, k) => (own(doc.points, k) ? doc.points[k] : null);
const point = (doc, p) => {
  if (xy(p)) {
    return p;
  }
  const tuple = Array.isArray(p) ? p : [];
  const [key, dx, dy] = typeof p === "string" ? [p, 0, 0] : tuple;
  const base = label(doc, key);
  check(
    typeof key === "string" &&
      xy(base) &&
      xy([dx, dy]) &&
      (typeof p === "string" || p.length === 3),
    `Invalid point or unknown joint ${JSON.stringify(p)}`
  );
  return [base[0] + dx, base[1] + dy];
};
const color = (doc, k) => {
  let hex = own(doc.palette ?? {}, k) ? doc.palette[k] : k;
  check(
    typeof hex === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(hex),
    `Bad color ${k}`
  );
  if (hex.length === 4) {
    hex = `#${hex.slice(1).replaceAll(/./gu, (digit) => digit.repeat(2))}`;
  }
  return [...Buffer.from(hex.slice(1), "hex"), 255];
};
const background = (doc, dir) => {
  const [w, h] = doc.size;
  const data = Buffer.alloc(w * h * 4);
  if (doc.background !== "transparent") {
    data.fill(Buffer.from(color(doc, doc.background ?? "#f4f1e8")));
  }
  if (doc.reference) {
    const { file, opacity = 0.35 } = doc.reference;
    check(
      typeof file === "string" &&
        file.toLowerCase().endsWith(".png") &&
        Number.isFinite(opacity) &&
        opacity >= 0 &&
        opacity <= 1,
      "Invalid reference file or opacity"
    );
    const ref = reference(path.resolve(dir, file), w, h);
    for (let i = 0; i < data.length; i += 4) {
      const a = (opacity * ref[i + 3]) / 255;
      const b = ((1 - a) * data[i + 3]) / 255;
      if (a) {
        for (let k = 0; k < 3; k += 1) {
          data[i + k] = Math.round(
            (a * ref[i + k] + b * data[i + k]) / (a + b)
          );
        }
        data[i + 3] = Math.round(255 * (a + b));
      }
    }
  }
  return data;
};
const raster = (doc, dir) => {
  const [w, h] = doc.size;
  const data = background(doc, dir);
  let budget = 25_000_000;
  let ink;
  const spend = (n) => {
    budget -= n;
    check(budget >= 0, "Sketch too complex. Reduce points or shapes.");
  };
  const put = (x, y) => {
    if (x >= 0 && y >= 0 && x < w && y < h) {
      data.set(ink, 4 * (y * w + x));
    }
  };
  const oval = ([cx, cy], rx, ry) => {
    check(
      int(rx, 0, 2048) && int(ry, 0, 2048),
      "Expected integer radii 0..2048"
    );
    spend((2 * rx + 1) * (2 * ry + 1));
    for (let y = -ry; y <= ry; y += 1) {
      const dx = Math.floor((rx + 0.5) * Math.sqrt(1 - (y / (ry + 0.5)) ** 2));
      for (let x = -dx; x <= dx; x += 1) {
        put(cx + x, cy + y);
      }
    }
  };
  // Connected round dabs. Even widths straddle the half pixel down and right.
  const line = ([x, y], [u, v], d) => {
    check(int(d, 1, 128), "Expected width 1..128");
    const steps = Math.max(1, Math.abs(x - u), Math.abs(y - v));
    const r = d / 2;
    const start = 1 - Math.ceil(r);
    const delta = d % 2 ? 0 : 0.5;
    spend((steps + 1) * d * d);
    for (let i = 0; i <= steps; i += 1) {
      const a = Math.round(x + ((u - x) * i) / steps);
      const b = Math.round(y + ((v - y) * i) / steps);
      if (d === 1) {
        put(a, b);
        continue;
      }
      for (let j = start; j <= r; j += 1) {
        for (let k = start; k <= r; k += 1) {
          if ((j - delta) ** 2 + (k - delta) ** 2 <= r * r) {
            put(a + k, b + j);
          }
        }
      }
    }
  };
  const quad = (a, c, b, d) => {
    const n = Math.max(
      1,
      Math.ceil(
        Math.hypot(c[0] - a[0], c[1] - a[1]) +
          Math.hypot(b[0] - c[0], b[1] - c[1])
      )
    );
    let prev = a;
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const u = 1 - t;
      const p = a.map((v, k) =>
        Math.round(u * u * v + 2 * u * t * c[k] + t * t * b[k])
      );
      if (p[0] !== prev[0] || p[1] !== prev[1] || n === 1) {
        line(prev, p, d);
      }
      prev = p;
    }
  };
  const polygon = (points) => {
    const ys = points.map((p) => p[1]);
    const hi = Math.min(h - 1, Math.max(...ys));
    for (let y = Math.max(0, Math.min(...ys)); y <= hi; y += 1) {
      const hits = [];
      spend(points.length);
      for (let i = 0; i < points.length; i += 1) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        if (y1 > y !== y2 > y) {
          hits.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      hits.sort((a, b) => a - b);
      for (let k = 0; k + 1 < hits.length; k += 2) {
        const lo = Math.max(0, Math.ceil(hits[k]));
        const right = Math.min(w - 1, Math.floor(hits[k + 1]));
        spend(Math.max(0, right - lo + 1));
        for (let x = lo; x <= right; x += 1) {
          put(x, y);
        }
      }
    }
    for (let i = 0; i < points.length; i += 1) {
      line(points[i], points[(i + 1) % points.length], 1);
    }
  };
  const drawShape = (shape) => {
    check(Array.isArray(shape) && shape.length <= 1026, "Malformed shape");
    const [op, key, ...args] = shape;
    ink = color(doc, key);
    const pt = (p) => point(doc, p);
    if (op === "oval" && args.length === 3) {
      oval(pt(args[0]), args[1], args[2]);
    } else if (op === "poly" && args.length >= 3) {
      polygon(args.map(pt));
    } else if (op === "q" && args.length === 4) {
      quad(pt(args[1]), pt(args[2]), pt(args[3]), args[0]);
    } else if (op === "line" && args.length >= 3) {
      const pts = args.slice(1).map(pt);
      for (let j = 1; j < pts.length; j += 1) {
        line(pts[j - 1], pts[j], args[0]);
      }
    } else {
      throw new Error(`Unknown shape or wrong argument count: ${op}`);
    }
  };
  check(
    Array.isArray(doc.layers) && doc.layers.length > 0,
    "Expected a nonempty layers array"
  );
  const names = new Set();
  for (const layer of doc.layers) {
    const { name, draw } = layer;
    check(
      typeof name === "string" &&
        name &&
        !names.has(name) &&
        Array.isArray(draw),
      `Missing or duplicate layer ${name}`
    );
    names.add(name);
    for (const [i, shape] of draw.entries()) {
      try {
        drawShape(shape);
      } catch (error) {
        throw new Error(`${name}[${i}]: ${error.message}`, { cause: error });
      }
    }
  }
  return data;
};
const preview = (buffers, w, h, scale) => {
  const gap = 4 * scale;
  const width = (w * scale + gap) * buffers.length - gap;
  const height = h * scale;
  check(
    width * height <= 24_000_000,
    "Preview too large. Use a smaller --scale."
  );
  const out = Buffer.alloc(width * height * 4, Buffer.from([42, 51, 61, 255]));
  for (const [i, buf] of buffers.entries()) {
    const origin = i * (w * scale + gap);
    for (let y = 0; y < height; y += 1) {
      let off = (y * width + origin) * 4;
      const base = Math.floor(y / scale) * w;
      for (let x = 0; x < w; x += 1) {
        const rgba = buf.readUInt32LE((base + x) * 4);
        for (let j = 0; j < scale; j += 1) {
          out.writeUInt32LE(rgba, off);
          off += 4;
        }
      }
    }
  }
  return { bytes: png(width, height, out), height, width };
};
const J = JSON.stringify;
const formatted = (doc) => {
  const parts = Object.entries(doc).map(([key, v]) => {
    let text = J(v);
    if (key === "points") {
      const fields = Object.entries(v).map(
        ([name, p]) => `    ${J(name)}: ${J(p)}`
      );
      text = `{\n${fields.join(",\n")}\n  }`;
    }
    if (key === "layers") {
      const list = v.map(({ draw, ...rest }) => {
        const lines = draw.map((s) => `      ${J(s)}`).join(",\n");
        return `    ${J(rest).slice(0, -1)}, "draw":[\n${lines}\n    ]}`;
      });
      text = `[\n${list.join(",\n")}\n  ]`;
    }
    return `  ${J(key)}: ${text}`;
  });
  return `{\n${parts.join(",\n")}\n}\n`;
};
const openDraft = (file, example) => {
  check(file.toLowerCase().endsWith(".json"), "Expected a .json draft");
  const source = example
    ? new URL("../assets/staff.json", import.meta.url)
    : file;
  const doc = JSON.parse(readFileSync(source, "utf-8").replace(/^\uFEFF/u, ""));
  check(
    xy(doc.size) && doc.size.every((x) => int(x, 1, 2048)),
    "Use size [width,height] in 1..2048"
  );
  check(
    doc.points && typeof doc.points === "object" && !Array.isArray(doc.points),
    "Expected a points object"
  );
  for (const [k, v] of Object.entries(doc.points)) {
    check(k && xy(v), `Invalid joint ${k}`);
  }
  return doc;
};
const free = (file) =>
  !existsSync(file) && !lstatSync(file, { throwIfNoEntry: false });

const nextBase = (base, json) => {
  const start = base.match(/^(?<stem>.*)-v(?<version>\d+)$/u);
  const stem = start ? start.groups.stem : base;
  const n = start ? Number(start.groups.version) + 1 : 2;
  for (let i = 0; i < 10_000; i += 1) {
    const dest = `${stem}-v${n + i}`;
    if (free(`${dest}.png`) && (!json || free(`${dest}.json`))) {
      return dest;
    }
  }
  throw new Error("Choose another file name");
};

const main = () => {
  const start = performance.now();
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      example: { type: "boolean" },
      help: { type: "boolean" },
      scale: { default: "3", type: "string" },
      set: { default: [], multiple: true, type: "string" },
    },
  });
  if (v.help || !positionals.length) {
    console.log(
      "node render.mjs [--example] pose.json [--scale 3]\nnode render.mjs pose.json --set tip=163,45\nnode render.mjs pose.json pose-v2.json [--scale 3]"
    );
    return;
  }
  const scale = Number(v.scale);
  check(int(scale, 1, 12), "Scale must be an integer in 1..12");
  check(
    positionals.length <= 2 &&
      (positionals.length === 1 || (!v.example && !v.set.length)) &&
      !(v.example && v.set.length),
    "Choose one mode: example, point edit, render or two-draft comparison"
  );
  const files = positionals.map((f) => path.resolve(f));
  if (v.example) {
    check(
      free(files[0]),
      "Example path already exists. Pick a fresh JSON name."
    );
  }
  const docs = files.map((file) => openDraft(file, v.example));
  const [doc] = docs;
  const [w, h] = doc.size;
  check(
    docs.every((d) => d.size[0] === w && d.size[1] === h),
    "Both drafts must share the same native size"
  );
  const changes = [];
  for (const spec of v.set) {
    const m = /^(?<key>[^=]+)=(?<x>-?\d+),(?<y>-?\d+)$/u.exec(spec)?.groups;
    check(
      m && own(doc.points, m.key),
      "Expected an existing joint, e.g. --set tip=163,45"
    );
    const p = [Number(m.x), Number(m.y)];
    check(xy(p), "Invalid coordinates");
    changes.push([m.key, doc.points[m.key], p]);
    doc.points[m.key] = p;
  }
  const art = preview(
    docs.map((d, i) => raster(d, path.dirname(files[i]))),
    w,
    h,
    scale
  );
  let base = files[0].slice(0, -5);
  if (v.set.length) {
    base = nextBase(base, true);
    files[0] = `${base}.json`;
  }
  if (files.length === 2) {
    base += `-vs-${path.basename(files[1]).slice(0, -5)}`;
  }
  if (!free(`${base}.png`)) {
    base = nextBase(base, false);
  }
  if (v.example || v.set.length) {
    writeFileSync(files[0], formatted(doc), { flag: "wx" });
  }
  writeFileSync(`${base}.png`, art.bytes, { flag: "wx" });
  console.log(
    J({
      changes,
      drafts: files,
      ms: Math.round(performance.now() - start),
      png: `${base}.png`,
      preview: [art.width, art.height],
      size: [w, h],
    })
  );
};
try {
  main();
} catch (error) {
  console.error(`pixel-art-draft: ${error.message}`);
  process.exitCode = 1;
}
