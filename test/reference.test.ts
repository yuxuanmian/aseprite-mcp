import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";

import sharp from "sharp";

import { reference } from "../src/reference/service.ts";
import { makeAse, makePacked } from "./fixtures/ref-media.ts";

const setup = async (t: TestContext) => {
  const root = await mkdtemp(path.join(tmpdir(), "art-library-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const source = path.join(root, "art");
  const config = path.join(root, "config.json");
  const storage = path.join(root, "db");
  await mkdir(source);
  const defaults = { config, source, storage };
  const run = async (op: string, options: Record<string, unknown> = {}) => {
    const { value } = await reference(defaults, { op, options });
    const serialized = JSON.stringify(value);
    return JSON.parse(serialized);
  };
  const png = async (name: string, color: string) => {
    const data = await sharp({
      create: { background: color, channels: 4, height: 12, width: 16 },
    })
      .png()
      .toBuffer();
    await writeFile(path.join(source, name), data);
    return data;
  };
  return { config, defaults, png, root, run, source };
};
test("offline partial scans resume, deduplicate sources and group similar images without losing them", async (t) => {
  const { run, png, source } = await setup(t);
  const data = await png("a.png", "#abc");
  await writeFile(path.join(source, "b.png"), data);
  await png("c.png", "#abd");
  await sharp(data).jpeg().toFile(path.join(source, "d.jpg"));
  const first = await run("scan", { limit: 1 });
  assert.equal(first.complete, false);
  const page = await run("find");
  assert.equal(page.complete, false);
  assert.equal(page.total, 1);
  const rest = await run("scan");
  assert.equal(rest.visited, 4);
  const all = await run("find", { representative: false });
  assert.equal(all.complete, true);
  assert.equal(all.total, 3);
  assert.equal(all.items[0].sources.length, 2);
  assert.equal(all.items[0].id, page.items[0].id);
  const reduced = await run("find");
  assert.ok(reduced.grouped > 0);
  const repeat = await run("scan");
  assert.ok(
    repeat.changes.every((c: { status: string }) => c.status === "unchanged")
  );
  await unlink(path.join(source, "a.png"));
  await run("scan");
  const latest = await run("find", { id: page.items[0].id });
  assert.equal(latest.items[0].path, "b.png");
  assert.deepEqual(await readFile(path.join(source, "b.png")), data);
});
test("offline configuration rejects traversal, source symlinks, and storage inside a mounted source", async (t) => {
  const { run, png, source, root, config } = await setup(t);
  await png("sample.png", "#abc");
  await assert.rejects(run("scan", { scope: "../outside" }), /traversal/u);
  await assert.rejects(run("scan", { scope: "C:/foo" }), /traversal/u);
  await symlink(root, path.join(source, "external"), "junction");
  await assert.rejects(run("scan", { scope: "external" }), /outside/u);
  const r = await run("scan");
  assert.equal(r.visited, 1);
  await writeFile(config, JSON.stringify({ storage: path.join(source, "db") }));
  await assert.rejects(run("overview"), /outside source/u);
});

test("numbered sheets, two crops, exact pixels, todo and clearCache survive separate calls", async (t) => {
  const { defaults, run, png } = await setup(t);
  await png("berry.png", "#ff8800");
  await png("fern.png", "#55bb33");
  await run("scan");
  const page = await run("todo");
  assert.equal(page.total, 2);
  const ids = [page.items[1].id, page.items[0].id];
  const q = {
    op: "find",
    options: {
      ids,
      pixels: true,
      preview: true,
      rects: [
        [4, 5, 3, 2],
        [0, 0, 3, 2],
      ],
      scale: 6,
    },
  };
  const { images, value } = await reference(defaults, q);
  const serialized = JSON.stringify(value);
  const sheet = JSON.parse(serialized);
  assert.equal(images.length, 2);
  const one = await sharp(images[0]).metadata();
  assert.equal(one.width, 368);
  assert.deepEqual(sheet.details[0].rect, [4, 5, 3, 2]);
  assert.deepEqual(sheet.details[0].map, {
    palette: { a: "#55bb33" },
    rows: ["aaa", "aaa"],
  });
  const again = await run("inspect", {
    number: 2,
    pixels: true,
    preview: false,
    rect: [1, 1, 1, 1],
    sheet: sheet.sheet,
  });
  assert.equal(again.items[0].id, ids[1]);
  assert.equal(again.details[0].colors[0], "#ff8800");
  const seen = await run("todo");
  assert.equal(seen.total, 0);
  const overview = await run("overview");
  assert.ok(overview.cacheBytes > 0);
  const clear = await run("clearCache");
  assert.equal(clear.cacheBytes, 0);
  const rebuilt = await reference(defaults, q);
  assert.deepEqual(rebuilt.images, images);
  await assert.rejects(
    run("inspect", { number: 7, sheet: sheet.sheet }),
    /sheet/u
  );
  await assert.rejects(
    run("inspect", { id: ids[0], rect: [15, 10, 6, 3] }),
    /inside/u
  );
});
test("public indexes, private preferences, corrections and lessons survive edits and retain provenance", async (t) => {
  const { defaults, run, png, config, source, root } = await setup(t);
  const extra = path.join(root, "extra");
  await mkdir(extra);
  const data = await png("leaf.png", "#30ee70");
  await writeFile(
    path.join(extra, "cat.jpg"),
    await sharp(data).jpeg().toBuffer()
  );
  await writeFile(
    config,
    JSON.stringify({
      libraries: { common: { medium: "sprite", origin: "original", source } },
      projects: {
        empty: { libraries: ["common"] },
        garden: {
          cacheMiB: 0,
          sources: {
            more: { medium: "photo", origin: "agent", source: extra },
          },
        },
      },
    })
  );
  await run("scan");
  const project = "garden";
  await run("scan", { library: "more", project });
  const p = await run("find", { project, representative: false });
  assert.equal(p.total, 2);
  const [{ id }, { id: cat }] = p.items;
  const opts = {
    project,
    updates: [
      {
        by: "auto",
        id,
        level: "asset",
        tags: { reference_for: "shape", subject: ["leaf", "plant"] },
      },
      {
        by: "agent",
        id,
        layer: "image",
        level: "layer",
        tags: { part: "tip" },
      },
      {
        by: "agent",
        id,
        level: "region",
        rect: [2, 1, 4, 3],
        tags: { tone: "lime" },
      },
      {
        by: "user",
        id,
        level: "region",
        note: "swatch",
        rect: [2, 1, 4, 3],
        tags: { tone: "green" },
      },
      {
        by: "agent",
        id,
        level: "region",
        rect: [2, 1, 4, 3],
        tags: { tone: "blue" },
      },
      { id: cat, tags: { reference_for: "pose", subject: "cat" } },
    ],
  };
  await run("tag", opts);
  const query = {
    project,
    subject: "leaf",
    tags: { reference_for: "shape", tone: "green" },
  };
  const matches = await run("find", query);
  assert.equal(matches.total, 1);
  assert.deepEqual(matches.items[0].tags.part, ["tip"]);
  const other = await run("find", { ...query, project: "empty" });
  assert.equal(other.total, 0);
  const preferred = await run("find", {
    prefer: [cat],
    project,
    representative: false,
  });
  assert.equal(preferred.items[0].id, cat);
  const photo = await run("find", { medium: "photo", project, subject: "cat" });
  assert.equal(photo.total, 1);
  const excluded = await run("find", { project, style: true });
  assert.equal(excluded.total, 1);
  const lesson = {
    ids: [id],
    subject: "plant",
    text: "Use green.",
    when: "icon",
  };
  await assert.rejects(
    run("learn", { lesson: { ...lesson, ids: [cat] }, project }),
    /Unconfirmed/u
  );
  const saved = await run("learn", { lesson, project });
  await run("learn", {
    lesson: { by: "user", key: saved.key, text: "Dark green." },
    project,
  });
  await assert.rejects(
    run("learn", { lesson: { key: saved.key, retired: true }, project }),
    /priority/u
  );
  const current = await run("lessons", { id, project });
  assert.equal(current.items[0].text, "Dark green.");
  await run("learn", {
    lesson: { by: "user", key: saved.key, retired: true },
    project,
  });
  const removed = await run("lessons", { project });
  assert.deepEqual(removed.items, []);
  await reference(defaults, {
    op: "find",
    options: { preview: true },
    project,
  });
  const status = await run("overview", { project });
  assert.equal(status.cacheBytes, 0);
  await run("clearCache", { project });
  await png("leaf.png", "#206644");
  await run("scan");
  const latest = await run("find", query);
  assert.equal(latest.items[0].id, id);
  assert.ok(
    latest.items[0].annotations.some((r: { recheck: boolean }) => r.recheck)
  );
  const exported = await run("export", { limit: 16, project });
  assert.equal(exported.annotations.length, 8);
  assert.equal(exported.lessons.length, 3);
  await assert.rejects(
    run("tag", {
      project,
      updates: [
        { id, tags: { tone: "red" } },
        { id: "absent", tags: { tone: "yellow" } },
      ],
    }),
    /missing/u
  );
  const check = await run("export", { project });
  assert.equal(check.annotations.length, 8);
});

test("offline linked Aseprite cels and external packed atlas crops preserve offsets, direction and negative scale", async (t) => {
  const { source, run, config } = await setup(t);
  await writeFile(
    config,
    JSON.stringify({
      libraries: {
        limited: {
          files: [
            "TextAsset/bead.pxls.bytes",
            "Texture2D/bead.pxls.bytes.texture_0.png",
            "sprite.aseprite",
          ],
          source,
        },
      },
    })
  );
  await mkdir(path.join(source, "TextAsset"));
  await mkdir(path.join(source, "Texture2D"));
  await writeFile(path.join(source, "sprite.aseprite"), makeAse());
  await writeFile(
    path.join(source, "TextAsset", "bead.pxls.bytes"),
    makePacked()
  );
  const atlas = path.join(source, "Texture2D", "bead.pxls.bytes.texture_0.png");
  await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]), {
    raw: { channels: 4, height: 1, width: 2 },
  })
    .png()
    .toFile(atlas);
  const page = await run("scan", { limit: 1 });
  assert.equal(page.complete, false);
  await run("scan", { scope: "TextAsset" });
  const rest = await run("scan", { limit: 2 });
  assert.equal(rest.complete, true);
  const sprites = await run("find", { representative: false });
  assert.equal(sprites.total, 3);
  const [packed, a, b] = sprites.items;
  const req = {
    id: packed.id,
    layer: "tip",
    op: "inspect",
    pixels: true,
    rect: [4, 4, 2, 1],
  };
  const sample = await run("inspect", req);
  const meta = sample.details[0].info;
  assert.equal(meta.action, "run");
  assert.equal(meta.direction, 2);
  assert.equal(meta.ticks, 6);
  assert.deepEqual(meta.layers[0].scale, [-1, 1]);
  assert.deepEqual(meta.layers[0].rect, [0, 0, 2, 1]);
  assert.deepEqual(sample.details[0].map, {
    palette: { a: "#0000ff", b: "#ff0000" },
    rows: ["ab"],
  });
  const frames = await run("inspect", {
    ids: [a.id, b.id],
    layer: "rim",
    pixels: true,
    rect: [0, 1, 4, 1],
  });
  assert.deepEqual(
    frames.details.map((d: { map: { rows: string[] } }) => d.map.rows[0]),
    [".a", "..a"]
  );
  await run("tag", {
    updates: [{ id: a.id, level: "action", tags: { kind: "decoration" } }],
  });
  const same = await run("find", {
    representative: false,
    tags: { kind: "decoration" },
  });
  assert.equal(same.total, 2);
  await writeFile(
    atlas,
    await sharp({
      create: { background: "#fea", channels: 4, height: 1, width: 2 },
    })
      .png()
      .toBuffer()
  );
  const updated = await run("scan", { scope: "TextAsset/bead.pxls.bytes" });
  assert.equal(updated.changes[0].status, "indexed");
  const next = await run("inspect", req);
  assert.equal(next.details[0].colors[0], "#ffeeaa");
});

test("a project file list limits browsing, arbitrary scopes and index visibility", async (t) => {
  const { run, png, source, config } = await setup(t);
  await png("visible.png", "#567");
  await png("private.png", "#446");
  await run("scan");
  await writeFile(
    config,
    JSON.stringify({
      projects: {
        limited: { sources: { default: { files: ["visible.png"], source } } },
      },
    })
  );
  const project = "limited";
  const before = await run("find", { project, representative: false });
  assert.equal(before.total, 0);
  await assert.rejects(
    run("scan", { project, scope: "private.png" }),
    /outside/u
  );
  const one = await run("scan", { project });
  assert.equal(one.visited, 1);
  const after = await run("find", { project });
  assert.equal(after.items[0].path, "visible.png");
});

test("changed sources invalidate cached previews and a small cache evicts old thumbnails", async (t) => {
  const { run, png, source, config } = await setup(t);
  await writeFile(config, JSON.stringify({ cacheMiB: 1 / 1024 }));
  await png("leaf.png", "#559911");
  await png("pearl.png", "#5566ff");
  await run("scan");
  const first = await run("find", {
    limit: 1,
    preview: true,
    representative: false,
  });
  const status = await run("overview");
  assert.ok(status.cacheBytes > 0 && status.cacheBytes <= 1024);
  const second = await run("find", {
    offset: 1,
    preview: true,
    representative: false,
  });
  assert.equal(second.total, 2);
  const budget = await run("overview");
  assert.ok(budget.cacheBytes <= 1024);
  await png("leaf.png", "#2255bb");
  await assert.rejects(
    run("find", { id: first.items[0].id, preview: true }),
    /changed/u
  );
  await run("scan");
  await writeFile(
    path.join(source, "restored.png"),
    await sharp({
      create: { background: "#559911", channels: 4, height: 12, width: 16 },
    })
      .png()
      .toBuffer()
  );
  await run("scan");
  const after = await run("find", { representative: false });
  assert.equal(after.total, 3);
  assert.equal(new Set(after.items.map((x: { id: string }) => x.id)).size, 3);
});
