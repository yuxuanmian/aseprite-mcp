#!/usr/bin/env node
// Static, pixel-aligned pose sketches. No runtime dependencies beyond Node.
import { readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { png, reference } from "./png.mjs";
import { check, color, compileSketch, int, own, xy } from "./sketch.mjs";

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
      const list = v.map((layer) => {
        if (Array.isArray(layer)) {
          return `    ${J(layer)}`;
        }
        const { draw, ...rest } = layer;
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
  const changes = [];
  for (const spec of v.set) {
    const m = /^(?<key>[^=]+)=(?<x>-?\d+),(?<y>-?\d+)$/u.exec(spec)?.groups;
    check(
      m && own(doc.points ?? {}, m.key),
      "Expected an existing joint, e.g. --set tip=163,45"
    );
    const p = [Number(m.x), Number(m.y)];
    check(xy(p), "Invalid coordinates");
    changes.push([m.key, doc.points[m.key], p]);
    doc.points[m.key] = p;
  }
  const sketches = docs.map(compileSketch);
  const [w, h] = sketches[0].size;
  check(
    sketches.every((s) => s.size[0] === w && s.size[1] === h),
    "Both drafts must share the same native size"
  );
  const art = preview(
    sketches.map((s, i) =>
      s.preview(background(docs[i], path.dirname(files[i])))
    ),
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
