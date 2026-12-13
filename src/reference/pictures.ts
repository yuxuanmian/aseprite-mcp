// Bound simultaneous decoders and respect cancellation between frames.
/* oxlint-disable no-await-in-loop */
import sharp from "sharp";

import { inside } from "../mask.ts";
import { blank, colors } from "../raster.ts";
import type { Canvas, Rect } from "../raster.ts";
import { drawText } from "../render.ts";
import { readPixels } from "../spatial.ts";
import { decode, bitmap } from "./bitmap.ts";
import type { Frame } from "./bitmap.ts";
import { checkStamp, integer, tx } from "./index.ts";
import type { Hit, Query } from "./index.ts";
import { load, render } from "./media.ts";
import { hash } from "./storage.ts";
import type { Catalog } from "./storage.ts";

export interface View extends Query {
  preview?: boolean;
  rect?: Rect;
  rects?: Rect[];
  scale?: number;
  pixels?: boolean;
  layer?: number | string;
  sheet?: string;
  number?: number;
}
const raw = (cv: Canvas) =>
  sharp(cv.data, { raw: { channels: 4, height: cv.height, width: cv.width } });
const ground = "#273449";
const cacheSize = ({ db }: Catalog) =>
  Number(
    db.prepare("SELECT coalesce(sum(length(png)),0) n FROM cache.views").get()
      ?.n
  );
const trim = (cat: Catalog) => {
  let excess = cacheSize(cat) - cat.budget;
  if (excess <= 0) {
    return;
  }
  const list = cat.db
    .prepare("SELECT id,length(png) n FROM cache.views ORDER BY used,rowid")
    .all();
  const remove = cat.db.prepare("DELETE FROM cache.views WHERE id=?");
  for (const v of list) {
    remove.run(v.id);
    excess -= Number(v.n);
    if (excess <= 0) {
      break;
    }
  }
};
export const setupViews = (cat: Catalog) => {
  cat.db
    .exec(`CREATE TABLE IF NOT EXISTS cache.views(id TEXT PRIMARY KEY,used INTEGER,png BLOB);
 CREATE TABLE IF NOT EXISTS sheets(token TEXT PRIMARY KEY,ids TEXT);
 CREATE TABLE IF NOT EXISTS viewed(id TEXT PRIMARY KEY,digest TEXT,at INTEGER);`);
  trim(cat);
  return cacheSize(cat);
};
export const clearCache = (cat: Catalog) => {
  cat.db.exec("DELETE FROM cache.views; VACUUM cache");
  return { cacheBytes: cacheSize(cat) };
};
const cached = async (
  cat: Catalog,
  key: string,
  make: () => Promise<Buffer>
) => {
  const { db } = cat;
  const old = db.prepare("SELECT png FROM cache.views WHERE id=?").get(key);
  if (old) {
    db.prepare("UPDATE cache.views SET used=? WHERE id=?").run(Date.now(), key);
    return Buffer.from(old.png as Uint8Array);
  }
  const data = await make();
  if (data.length <= cat.budget) {
    tx(db, () => {
      db.prepare("INSERT OR REPLACE INTO cache.views VALUES(?,?,?)").run(
        key,
        Date.now(),
        data
      );
      trim(cat);
    });
  }
  return data;
};
export const resolveNumber = (cat: Catalog, q: View) => {
  if (q.number === undefined && !q.sheet) {
    return q;
  }
  if (q.ids || q.id) {
    throw new Error("Choose an ID or a sheet number.");
  }
  const r = cat.db
    .prepare("SELECT ids FROM sheets WHERE token=?")
    .get(q.sheet ?? "");
  const id = r && JSON.parse(String(r.ids))[integer(q.number, 1, 16) - 1];
  if (!id) {
    throw new Error("Supply a valid sheet token and 1-based number from find.");
  }
  return { ...q, id };
};
export const frameReader = (cat: Catalog) => {
  let last: Awaited<ReturnType<typeof load>> | undefined;
  return async (hit: Hit) => {
    const lib = cat.libraries.find((x) => x.name === hit.library);
    if (!lib) {
      throw new Error("Missing library.");
    }
    if (last?.digest !== hit.digest) {
      last = await load(lib.io, hit.path);
    }
    if (last.digest !== hit.digest || !last.frames[hit.seq]) {
      throw new Error("Reference changed. Rescan its source.");
    }
    return last.frames[hit.seq];
  };
};
const thumbnail = async (
  cat: Catalog,
  h: Hit,
  frame: ReturnType<typeof frameReader>
) => {
  const lib = cat.libraries.find((l) => l.name === h.library);
  if (!lib) {
    throw new Error("Missing library.");
  }
  let src;
  if (["png", "jpeg"].includes(h.format)) {
    src = bitmap(await lib.io.read(h.path));
  } else {
    if (h.w * h.h > 16_777_216) {
      throw new Error("Use a smaller source frame.");
    }
    src = raw(await render(await frame(h)));
  }
  return src
    .resize(180, 180, {
      background: ground,
      fit: "contain",
      kernel: h.medium === "sprite" ? "nearest" : "lanczos3",
    })
    .flatten({ background: ground })
    .png()
    .toBuffer();
};
const grid = (
  images: Buffer[],
  width: number,
  height: number,
  cols: number
) => {
  const row = height + 22;
  const col = width + 4;
  const sheet = blank(cols * col, Math.ceil(images.length / cols) * row);
  const layers = images.map((input, i) => {
    const left = (i % cols) * col + 2;
    const top = Math.floor(i / cols) * row;
    drawText(sheet.data, sheet.width * 4, left + 5, top + 4, String(i + 1));
    return { input, left, top: top + 18 };
  });
  return raw(sheet).composite(layers).png().toBuffer();
};
const contactSheet = async (
  cat: Catalog,
  hits: Hit[],
  frame: ReturnType<typeof frameReader>,
  signal?: AbortSignal
) => {
  const pictures = [];
  for (const h of hits) {
    signal?.throwIfAborted();
    await checkStamp(cat, h);
    pictures.push(
      await cached(cat, hash("thumb1", h.digest, String(h.seq), h.medium), () =>
        thumbnail(cat, h, frame)
      )
    );
  }
  return grid(pictures, 180, 180, Math.min(4, hits.length));
};
export const layerIndex = (frame: Frame, layer?: number | string) => {
  if (layer === undefined) {
    return;
  }
  if (typeof layer === "number") {
    return integer(layer, 0, frame.layers.length - 1);
  }
  const indices = frame.layers.flatMap((l, i) => (l.name === layer ? [i] : []));
  if (indices.length !== 1) {
    throw new Error("Layer missing or ambiguous. Specify its 0-based index.");
  }
  return indices[0];
};
const detail = async (
  cat: Catalog,
  h: Hit,
  q: View,
  frame: ReturnType<typeof frameReader>
) => {
  const rect = inside(
    { data: new Uint8Array(), height: h.h, width: h.w },
    q.rect ?? [0, 0, h.w, h.h]
  );
  const [x, y, w, height] = rect;
  const f = await frame(h);
  const index = layerIndex(f, q.layer);
  const info = {
    ...f,
    layerCount: f.layers.length,
    layers: f.layers
      .slice(0, 64)
      .map(({ pixels: _pixels, ...l }, i) => ({ ...l, index: i })),
  };
  if (!q.rect && !q.pixels) {
    return { info };
  }
  if (w * height > 1024 * 1024 || (q.pixels && w * height > 512)) {
    throw new Error("Use a smaller crop (up to 512 pixels for a matrix).");
  }
  let cv;
  if (["jpeg", "png"].includes(h.format)) {
    const lib = cat.libraries.find((l) => l.name === h.library);
    if (!lib) {
      throw new Error("Missing library.");
    }
    cv = await decode(await lib.io.read(h.path), rect);
  } else {
    cv = await render(f, index, rect);
  }
  const map = q.pixels ? readPixels(cv, {}, [x, y]) : undefined;
  return { colors: colors(cv, 24), cv, info, map, rect };
};
const validateRects = (q: View, hits: Hit[]) => {
  const first = q.rects?.[0] ?? q.rect;
  if (
    q.rects &&
    (!Array.isArray(q.rects) ||
      q.rects.length !== Math.min(4, hits.length) ||
      q.rects.some((r) => r[2] !== first?.[2] || r[3] !== first?.[3]))
  ) {
    throw new Error("Provide equal-sized rects for the first 1..4 hits.");
  }
  return first;
};
export const pictures = async (
  cat: Catalog,
  hits: Hit[],
  q: View,
  signal?: AbortSignal
) => {
  const ids = hits.map((h) => h.id);
  const sheet = hash(JSON.stringify(ids)).slice(0, 16);
  const images: Buffer[] = [];
  const frame = frameReader(cat);
  const details: ({ id: string } & Omit<
    Awaited<ReturnType<typeof detail>>,
    "cv"
  >)[] = [];
  if (hits.length && q.preview) {
    images.push(await contactSheet(cat, hits, frame, signal));
  }
  const first = validateRects(q, hits);
  if (first || q.op === "inspect" || q.pixels) {
    const crops = [];
    const scale = integer(q.scale ?? 4, 1, 24);
    for (const [i, h] of hits.slice(0, 4).entries()) {
      const rect = q.rects?.[i] ?? q.rect;
      signal?.throwIfAborted();
      const { cv, ...summary } = await detail(cat, h, { ...q, rect }, frame);
      details.push({ id: h.id, ...summary });
      if (cv && q.preview !== false) {
        if (!rect || Math.max(cv.width, cv.height) * scale > 1024) {
          throw new Error(
            "Specify a rect and scale with sides up to 1024 for previews."
          );
        }
        const key = hash(
          "crop1",
          h.digest,
          String(h.seq),
          JSON.stringify([rect, q.layer, scale])
        );
        crops.push(
          await cached(cat, key, () =>
            raw(cv)
              .resize(cv.width * scale, cv.height * scale, {
                kernel: "nearest",
              })
              .flatten({ background: ground })
              .png()
              .toBuffer()
          )
        );
      }
    }
    if (crops.length && first) {
      images.push(
        await grid(
          crops,
          first[2] * scale,
          first[3] * scale,
          Math.min(2, crops.length)
        )
      );
    }
  }
  if (ids.length) {
    tx(cat.db, () => {
      cat.db
        .prepare("INSERT OR REPLACE INTO sheets VALUES(?,?)")
        .run(sheet, JSON.stringify(ids));
      const seen = cat.db.prepare(
        "INSERT OR REPLACE INTO viewed VALUES(?,?,?)"
      );
      for (const h of hits) {
        if (q.preview || details.some((x) => x.id === h.id)) {
          seen.run(h.id, h.digest, Date.now());
        }
      }
    });
  }
  return { details, images, sheet };
};
