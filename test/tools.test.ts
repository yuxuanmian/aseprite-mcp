import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { decodePng } from "../src/codecs.ts";
import { createWorkspace } from "../src/files.ts";
import { createRuntime } from "../src/program.ts";
import { createFakeLink } from "./fake-link.ts";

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
  const { execute } = createRuntime({ link, workspace });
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

test("analysis IDs, probing and selected pixel relationships use sprite coordinates", async (t) => {
  const { run } = await setup(t);
  const result = await run(`
 const s=await sprite({new:[32,28]})
 s.cel("Layer 1").rect([5,4,3,3],"#faf",{fill:true})
 s.layer("scarf")
 s.cel("scarf").px([[12,6,"#fff"]])
 const a=await s.analyze({preview:true,scale:3,colors:true,components:true})
 const r=a.region(1,3),b=s.cel("scarf").region("bounds",12)
 const near=r.nearestPoint(b)
 b.align(r,"center")
 return [a.layers[0].centroid,a.layers[1].components.total,r.center(),r.toGlobal(r.at("right")),r.toLocal([6,5]),near.distance,r.overlap(b),s.probe([12,6]).composite,s.probe([5,4,3,3]).layers[0].pixels]
 `);
  assert.deepEqual(result.value, [
    [6, 5],
    1,
    [4, 4],
    [7, 5],
    [4, 4],
    5,
    { bounds: [6, 5, 1, 1], pixels: 1 },
    "#ffffff",
    9,
  ]);
  assert.equal(decodePng(await readFile(result.images[0])).width, 96);
});
test("smartRead splits a 160-color area and limits reads to changed pixels", async (t) => {
  const { run } = await setup(t);
  const result = await run(`
 const s=await sprite({new:[20,10]})
 const r=s.cel("Layer 1").region([0,0,20,10])
 r.px(Array.from({length:160},(_,i)=>[i%20,Math.floor(i/20),"#"+i.toString(16).padStart(2,"0")+"88ff"]))
 const first=r.smartRead({limit:1})
 const next=r.smartRead({offset:first.next})
 r.apply()
 r.clear([1,1,1,1])
 const rect=r.smartRead({focus:"changes",padding:1}).rect
 return [first.next,next.next,rect,r.putTile(first.tiles[0]),r.diff().pixels]
 `);
  assert.deepEqual(result.value, [1, null, [0, 0, 3, 3], 1, 0]);
});
