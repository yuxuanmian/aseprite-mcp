import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { decodePng } from "../src/codecs.ts";
import { createWorkspace } from "../src/files.ts";
import { createRuntime } from "../src/program.ts";
import { createFakeLink, pixel } from "./fake-link.ts";

const setup = async (t: TestContext) => {
  const dir = await mkdtemp(path.join(tmpdir(), "aseprite-mcp-region-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const workspace = createWorkspace({
    allowedDirs: [dir],
    autosaveDir: null,
    libDir: path.join(dir, "lib"),
    spritesDir: dir,
    viewsDir: path.join(dir, "views"),
  });
  const link = createFakeLink();
  // A fresh runtime per call ensures that saved helpers and artwork really survive.
  const execute = (code: string) =>
    createRuntime({ link, workspace }).execute(code);
  const run = async (code: string) => {
    const result = await execute(code);
    assert.ok(result.ok, JSON.stringify(result));
    return result;
  };
  const rejects = async (code: string, pattern: RegExp) => {
    const result = await execute(code);
    assert.ok(!result.ok);
    assert.match(result.error.message, pattern);
    assert.deepEqual(result.commit, []);
  };
  return { dir, link, rejects, run, workspace };
};

const grid = `
  const s = await sprite({new:[10,8]})
  const c = s.cel("Layer 1")
  const r = c.region([1,1,8,6])
  const p = {r:"#ff0000", b:"#0000ff", g:"#00ff00", a:"#fd0100", t:"#ffffff80"}
`;

test("components rank art, supply usable seeds and keep trimmed cutouts aligned", async (t) => {
  const { run, rejects } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["r...bbb","rr...bb","...t", ".......g"])
    const top=r.components({limit:1})
    const subset=r.extract().components({minPixels:2,rect:[0,0,4,4]})
    r.select({connected:top.items[0].seed})
    const b=r.bounds()
    const cut=r.extract({trim:true})
    r.deselect()
    r.clear()
    r.paste(cut,{x:2,y:3,flip:"h"})
    r.paste(cut,{x:7,y:0,rect:[0,0,1,1]})
    return [top,subset,b,cut.width,cut.height,r.pick(7,0),r.pick(0,0),r.read({palette:p}).rows]
  `);
  assert.deepEqual(result.value, [
    { items: [{ bounds: [4, 0, 3, 2], pixels: 5, seed: [4, 0] }], total: 4 },
    { items: [{ bounds: [0, 0, 2, 2], pixels: 3, seed: [0, 0] }], total: 1 },
    [4, 0, 3, 2],
    3,
    2,
    "#0000ff",
    "#00000000",
    [".......b", "", "", "..bbb", "..bb", ""],
  ]);
  await rejects(`${grid}r.extract({trim:true})`, /no visible pixels/u);
  await rejects(`${grid}r.components({limit:999})`, /limit/u);
});

test("independent palette crops keep usable keys and a high-colour inspection still returns its view", async (t) => {
  const { link, run } = await setup(t);
  const initial = await run("return (await sprite({new:[120,2]})).id");
  const id = initial.value as number;
  link.artist(id, "Layer 1", 0, (bytes) => {
    for (let i = 0; i < 120; i += 1) {
      bytes.set([i, 20, 30, 255], i * 4);
    }
  });
  const result = await run(`
    const r=(await sprite()).cel("Layer 1").region([0,0,120,2])
    const a=r.read({rect:[0,0,60,1]})
    const b=r.read({rect:[60,0,60,1]})
    const overview=await r.inspect({scale:1,rows:true})
    const patch=r.read({rect:[80,0,1,1]})
    r.patch({1:patch.rows[0]})
    return [a.rows[0].length,b.rows[0].length,!!overview.rowError,patch.rows[0]===b.rows[0][20],r.pick(0,1)]
  `);
  assert.deepEqual(result.value, [60, 60, true, true, "#50141e"]);
  assert.equal(result.images.length, 1);
});

test("selection distinguishes colour, flood fill, contiguous alpha and tolerance", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["rr..r", "rab", "...r..t"])
    return [
      r.select({wand:[0,0]}), r.select({wand:[0,0], tolerance:2}),
      r.select({colors:["#f00"]}), r.select({colors:["#f00"], tolerance:2}),
      r.select({opaque:true}), r.select({connected:[0,0]}),
      r.select({alpha:[1,254]}), r.select({connected:[7,5]}),
      r.select({alpha:[0,0]})
    ]
  `);
  // The red pixel at (3,2) touches the blue one diagonally, not edge to edge.
  assert.deepEqual(result.value, [3, 4, 5, 6, 8, 5, 1, 0, 40]);
  assert.deepEqual(result.commit, []);
});

test("polygon edges, combinations, grow and shrink protect every masked-out pixel", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    const n=r.select({polygon:[[1,1],[5,1],[1,5]]})
    const a=r.select({rect:[1,1,2,2]},"subtract")
    const b=r.select({rect:[0,0,1,1]},"add")
    const d=r.select({rect:[0,0,8,2]},"intersect")
    const e=r.invert()
    r.select({rect:[3,3,1,1]})
    const f=r.grow()
    const g=r.shrink()
    const edited=r.recolor({"#00000000":"#00f"})
    r.px([[2,3,"#f00"]])
    r.patch({3:"rrr"},{x:2,palette:p})
    const diff=r.diff()
    return [n,a,b,d,e,f,g,edited,diff.outside,r.apply(),c.read({rect:[1,1,8,6],palette:p}).rows]
  `);
  assert.deepEqual(result.value, [
    15,
    11,
    12,
    4,
    44,
    5,
    1,
    1,
    0,
    1,
    ["", "", "", "...r", "", ""],
  ]);
});

test("an extracted part, mask and named helper work across programs and frames", async (t) => {
  const { run } = await setup(t);
  const first = await run(`${grid}
    s.setFrames(2)
    r.map(p,["rbr","..r"])
    r.select({colors:["#f00"]})
    await part("fabric",r.extract())
    await part("edge",r.mask())
    await lib("tint", 'function tint(region, color){region.recolor({"#ff0000":color})}')
    r.apply()
    return await part()
  `);
  assert.deepEqual(first.value, ["edge", "fabric"]);
  const second = await run(`
    use("tint")
    const s=await sprite()
    const r=s.cel("Layer 1",1).region([1,1,8,6])
    r.px([[1,0,"#0000ff"]])
    r.paste(await part("fabric"))
    r.select({mask:await part("edge")})
    tint(r,"#00ff00")
    const d=r.diff({frame:0})
    r.apply()
    return [d,r.read({palette:{b:"#00f",g:"#0f0"}}).rows]
  `);
  assert.deepEqual(second.value, [
    {
      added: 0,
      bounds: [0, 0, 3, 2],
      erased: 0,
      outside: 0,
      pixels: 3,
      recolored: 3,
    },
    ["gbg", "..g", "", "", "", ""],
  ]);
});

test("part storage rejects paths and symlinks and has no fallback when disabled", async (t) => {
  const { dir, workspace, rejects } = await setup(t);
  await rejects('return await part("../other")', /part:/u);
  await rejects(
    'return await part("x",{image:999})',
    /image from this program/u
  );
  await symlink(import.meta.filename, path.join(dir, "part-link.png"));
  await assert.rejects(workspace.loadPart("link"), /outside the allowed/u);
  await assert.rejects(
    workspace.savePart("link", Buffer.from("ignored")),
    /outside the allowed/u
  );
  assert.deepEqual(await workspace.listParts(), []);
  await assert.rejects(
    createWorkspace({ spritesDir: null }).listParts(),
    /sprites folder/u
  );
});

test("sparse patch uses the colours returned by local inspection and can erase selected pixels", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["rrb","b.r"],{x:2,y:1})
    r.apply()
    const v=await r.inspect({rect:[2,1,3,2],rows:true,scale:5,grid:true,rulers:true,palette:p})
    r.patch({1:"b.e",2:".r"},{x:2,palette:{e:"#00000000"}})
    return [v.rows,r.read({palette:p}).rows,r.diff()]
  `);
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.value, [
    ["rrb", "b.r"],
    ["", "..br", "..brr", "", "", ""],
    {
      added: 1,
      bounds: [2, 1, 3, 2],
      erased: 1,
      outside: 0,
      pixels: 3,
      recolored: 1,
    },
  ]);
});

test("deformation pins anchors, preserves the palette and protects unselected artwork", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["r......g","b","b","t"],{x:0,y:1})
    r.apply()
    r.select({rect:[0,0,6,6]})
    r.deform({anchors:[{from:[0,1],to:[0,1]},{from:[0,4],to:[3,4]}]})
    const rows=r.read({palette:p}).rows
    return [rows[1][0],rows[4][3],rows[1][7],r.diff().outside,r.extract().colors(8)]
  `);
  const [pin, move, other, outside, colors] = result.value as [
    string,
    string,
    string,
    number,
    string[],
  ];
  assert.deepEqual([pin, move, other, outside], ["r", "t", "g", 0]);
  assert.ok(
    colors.every((color) => ["#ff0000", "#0000ff", "#ffffff80"].includes(color))
  );
});

test("deformation radius limits influence, and illegal moves do not commit", async (t) => {
  const { run, rejects } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["r....b"],{x:1,y:2})
    r.deform({anchors:[{from:[1,2],to:[2,2]}],radius:3})
    return r.read({palette:p}).rows[2]
  `);
  assert.equal(result.value, "..r...b");
  await rejects(
    `${grid}r.deform({anchors:[{from:[1,1],to:[3,1]},{from:[4,4],to:[3,1]}]})`,
    /unique/u
  );
  await rejects(
    `${grid}r.map(p,["r"]);r.select({opaque:true});r.shift(1,0)`,
    /leave the mask/u
  );
  await rejects(
    `${grid}r.map(p,["r"]);r.deform({anchors:[{from:[2,0],to:[1,0]}]})`,
    /leave the region/u
  );
  await rejects(`${grid}r.select({polygon:[[0,0],[10,0],[2,2]]})`, /inside/u);
  await rejects(
    `${grid}r.select({colors:["#0f0"],wand:[0,0]})`,
    /exactly one/u
  );
  await rejects(`${grid}r.repair({})`, /explicitly/u);
});

test("check and dry run are read only. Repair edits requested, unambiguous pixels only", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    r.map(p,["rrr..b.b","r.r","rrr",".....gg",".....gg","t"])
    const checks=["hole","gap","stray"]
    const before=r.check()
    const dry=r.repair({checks,dry:true})
    const rows=r.read({palette:p}).rows
    const fixed=r.repair({checks,at:[[1,1],[6,0]]})
    return [before.counts,dry.fixed,dry.fixable,rows[1],fixed.fixed,r.read({palette:p}).rows]
  `);
  assert.deepEqual(result.value, [
    { double: 1, gap: 1, hole: 1, "semi-alpha": 1, stray: 3 },
    0,
    5,
    "r.r",
    2,
    ["rrr..bbb", "rrr", "rrr", ".....gg", ".....gg", "t"],
  ]);
});

test("ambiguous fills, palette and mask checks, preview of a pending composite and diff overlay", async (t) => {
  const { run } = await setup(t);
  const result = await run(`${grid}
    s.layer("lining")
    s.cel("lining").px([[2,2,"#0f0"]])
    r.map(p,["rrr","b.b","ggg"])
    const holes=r.repair({checks:["hole"]})
    const checked=r.check({palette:["#f00","#00f"]})
    const composite=r.check({composite:true})
    r.select({rect:[0,0,3,1]})
    const v=await r.inspect({compare:true,diff:true,issues:true,mask:true,scale:1,composite:true})
    return [holes.fixable,checked.counts,composite.total,v.diff,v.issues.total,c.bounds()]
  `);
  assert.deepEqual(result.value, [
    0,
    { hole: 1, "off-palette": 3 },
    0,
    {
      added: 8,
      bounds: [0, 0, 3, 3],
      erased: 0,
      outside: 5,
      pixels: 8,
      recolored: 0,
    },
    0,
    null,
  ]);
  const img = decodePng(await readFile(result.images[0]));
  assert.equal(img.width, 8 * 5 + 4);
  assert.deepEqual(pixel(img.data, img.width, 18, 0), [61, 230, 174, 255]);
  assert.deepEqual(pixel(img.data, img.width, 18, 1), [180, 113, 255, 255]);
  assert.deepEqual(pixel(img.data, img.width, 10, 1), [0, 255, 0, 255]);
});
