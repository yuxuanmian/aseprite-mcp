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

const setupArt = `
const s=await sprite({new:[20,20]})
const c=s.cel("Layer 1"),r=c.region([0,0,20,20])
`;
test("Bezier strokes, filled paths, stamping and symmetry preserve pixels outside the mask", async (t) => {
  const { run, rejects } = await setup(t);
  const res = await run(`${setupArt}
 r.path([["M",2,5],["Q",4,1,7,5],["C",7,6,6,8,5,8],["L",2,8],["Z"]],{color:"#123",fill:"#abc"})
 const colors=[r.pick(2,5),r.pick(4,6),r.pick(7,5)]
 r.select({rect:[0,0,10,10]})
 r.mirror({axis:"x"})
 const outside=r.diff().outside
 r.deselect()
 r.mirror({axis:"x"})
 const single=r.select({rect:[2,5,1,1]})
 const dot=r.extract({trim:true})
 r.deselect()
 const n=r.stamp(dot,{path:[["M",1,15],["L",9,15]],spacing:2})
 return [colors,outside,r.pick(17,5),single,n,r.pick(9,15)]
 `);
  assert.deepEqual(res.value, [
    ["#112233", "#aabbcc", "#112233"],
    0,
    "#112233",
    1,
    5,
    "#112233",
  ]);
  await rejects(
    `${setupArt}r.path([["M",0,0]],{width:3,color:"#fff"})`,
    /rect/u
  );
});
test("contour offsets stretch a column, pivot transforms stay bounded and reversible at right angles", async (t) => {
  const { run, rejects } = await setup(t);
  const res = await run(`${setupArt}
 r.map({k:"#abc"},["kkk","kkk","kkk"],{x:3,y:4})
 const edge=r.contour({side:"bottom",simplify:1})
 r.adjustContour({side:"bottom",offsets:[[3,0],[4,2],[5,0]]})
 const tip=r.pick(4,8)
 r.apply()
 r.transform({pivot:[4,5],rotate:90})
 const left=r.pick(1,5)
 r.transform({pivot:[4,5],rotate:-90})
 const same=r.diff().pixels
 r.transform({pivot:[4,5],rotate:23})
 return [edge,tip,left,same,r.extract().colors()]
 `);
  assert.deepEqual(res.value, [
    [
      [
        [3, 6],
        [5, 6],
      ],
    ],
    "#aabbcc",
    "#aabbcc",
    0,
    ["#aabbcc"],
  ]);
  await rejects(
    `${setupArt}r.px([[0,0,"#fff"]]);r.transform({translate:[-2,0]})`,
    /leave/u
  );
});
test("ramp projection, seeded texture, shading and border bands preserve alpha", async (t) => {
  const { run } = await setup(t);
  const res = await run(`${setupArt}
 r.path([["M",1,1],["L",8,1],["L",8,8],["L",1,8],["Z"]],{color:"#8888",fill:true})
 const groups=r.paletteGroups()
 r.remapRamp({from:["#888","#fff"],to:["#246","#ace"]})
 const mapped=r.pick(3,3)
 r.shade({light:[0,-1],colors:["#111","#eee"]})
 const top=r.pick(1,1)
 r.innerOutline(["#111","#999"])
 r.rim(["#ffa"],[0,-1])
 const edge=[r.pick(1,1),r.pick(2,2),r.pick(3,3)]
 const o={colors:["#f00","#0f0"],seed:17}
 const first=r.texture(o)
 return [groups[0].hue,mapped,top,edge,first>0,r.texture(o),r.bounds()]
 `);
  assert.deepEqual(res.value, [
    null,
    "#22446688",
    "#eeeeee88",
    ["#ffffaa88", "#99999988", "#eeeeee88"],
    true,
    0,
    [1, 1, 8, 8],
  ]);
});

test("variants and named drafts isolate edits, respect masks, detect conflicts and expire on reconnect", async (t) => {
  const { run, rejects, link } = await setup(t);
  let generation = 1;
  Object.assign(link, { connectionId: () => generation });
  await run(`${setupArt}c.px([[5,5,"#f00"]])`);
  const a =
    await run(`const r=(await sprite()).cel("Layer 1").region("bounds",4)
 r.select({rect:[3,3,5,5]})
 const v=r.variants(2)
 v.forEach((a,i)=>{a.shift(i+1,0); a.draft("方案"+i)})
 const info=await r.compare(v,{scale:2,composite:true})
 return [r.diff().pixels,info.width,info.diffs.map(d=>d.pixels)]
 `);
  assert.deepEqual(a.commit, []);
  assert.deepEqual(a.value, [0, 58, [2, 2]]);
  const b = await run(
    'const r=await draft("方案1");return [await draft(),r.px([[0,0,"#fff"]]),r.apply()]'
  );
  assert.deepEqual(b.value, [["方案0", "方案1"], 0, 2]);
  await run(
    'const s=await sprite(); await s.undo(); s.cel("Layer 1").px([[5,5,"#0ff"]])'
  );
  await rejects('return (await draft("方案0")).apply()', /conflicting/u);
  await run('await draft("方案1",{remove:true})');
  const list = await run("return await draft()");
  assert.deepEqual(list.value, ["方案0"]);
  generation += 1;
  await rejects('return await draft("方案0")', /expired/u);
});

test("named pivots and independent poses survive a commit and keep stationary layers intact", async (t) => {
  const { run } = await setup(t);
  await run(`${setupArt}
 c.px([[11,10,"#fff"]])
 s.layer("edge")
 s.cel("edge").px([[12,10,"#f00"]])
 s.layer("face")
 s.cel("face").px([[4,5,"#aaa"]])
 s.anchor("肩",[10,10])
 s.setFrames(5)`);
  const res = await run(`const s=await sprite()
 const layers=["Layer 1","edge"]
 const change=s.tween({layers,pivot:"肩",easing:"easeInOut",keyframes:[{frame:0},{frame:2,rotate:90},{frame:4}]})
 const report=s.motionCheck({loop:true,fixed:["face"],joints:[layers]})
 return [s.anchor("肩"),s.cel("edge",2).bounds(),s.cel("edge",4).bounds(),report.total,change.cels>0]
 `);
  assert.deepEqual(res.value, [
    [10, 10],
    [10, 12, 1, 1],
    [12, 10, 1, 1],
    0,
    true,
  ]);
  const group = await run(`const s=await sprite()
 s.transformGroup(["Layer 1","edge"],{pivot:"肩",rotate:-90})
 s.cel("edge",4).px([[19,18,"#0ff"]])
 s.cel("face",2).shift(6,0)
 s.cel("edge",2).shift(5,0)
 const report=s.motionCheck({loop:true,maxPixelDelta:0,fixed:["face"],joints:[["Layer 1","edge"]]})
 return [s.cel("edge").bounds(),s.cel("Layer 1").bounds(),Array.from(new Set(report.issues.map(a=>a.check))).sort()]`);
  assert.deepEqual(group.value, [
    [10, 8, 1, 1],
    [10, 9, 1, 1],
    ["detached", "fixed", "jump", "loop", "new-colors", "pixel-count"],
  ]);
});
test("failed multi-layer movement is atomic even when caught and linked targets are refused", async (t) => {
  const { run, rejects, link } = await setup(t);
  const start = await run(`${setupArt}c.px([[2,2,"#fff"]])
 s.layer("other")
 s.cel("other").px([[19,0,"#fff"]])
 s.setFrames(2);return s.id`);
  const out = await run(`const s=await sprite()
 try{s.transformGroup(["Layer 1","other"],{translate:[1,0]})}catch(e){return s.cel("Layer 1").bounds()}`);
  assert.deepEqual(out.value, [2, 2, 1, 1]);
  assert.deepEqual(out.commit, []);
  const st = link.sprite(start.value as number).state;
  st.links.set("Layer 1@0", 0);
  st.links.set("Layer 1@1", 0);
  await rejects(
    'const s=await sprite();s.variants(["Layer 1","other"],2)',
    /Unlink/u
  );
  await rejects(
    'const s=await sprite();s.tween({layers:["Layer 1"],keyframes:[{frame:0},{frame:1,dx:2}]})',
    /linked/u
  );
});

test("native selection clips edits and retains holes with padding", async (t) => {
  const { run, link, rejects } = await setup(t);
  const first = await run(`${setupArt}return s.id`);
  const st = link.sprite(first.value as number).state;
  st.selection = [4, 4, 3, 2];
  st.selectionMask = Uint8Array.of(1, 0, 1, 0, 1, 0);
  const result = await run(`
 const s=await sprite()
 const r=s.cel("Layer 1").region("selection",1)
 r.map({a:"#aaa"},Array(4).fill("aaaaa"))
 return [r.apply(),r.mask().components().total,r.read().rows]
 `);
  assert.deepEqual(result.value, [3, 3, ["", ".a.a", "..a", ""]]);
  st.selectionMask = Uint8Array.of(1, 2);
  link.sprite(first.value as number).state.selectionMask = st.selectionMask;
  await rejects("await sprite()", /Malformed selection/u);
  link.sprite(first.value as number).state.selectionMask = undefined;
  link.setExtension("0.4.0");
  await rejects(
    'const s=await sprite(); s.cel("Layer 1").region("selection")',
    /0\.5\.0/u
  );
});

test("coverage accounts for opaque normal layers outside the filter, ignoring hidden layers", async (t) => {
  const { run } = await setup(t);
  const res = await run(`${setupArt}
 c.rect([1,1,4,4],"#aaa",{fill:true})
 s.layer("coat");s.cel("coat").map({a:"#fff",b:"#fff8"},["ab"],{x:1,y:1})
 s.layer("hidden",{visible:false});s.cel("hidden").rect([1,1,4,4],"#fff",{fill:true})
 const a=await s.analyze({layers:["Layer 1"]})
 const p=s.probe([1,1,4,4])
 return [a.layers[0].covered,p.layers.map(l=>l.covered),p.layers[0].shown,p.layers[2].colors]`);
  assert.deepEqual(res.value, [1, [0, 0, 1], false, ["#aaaaaa"]]);
});
test("artist changes above the alphabet limit remain readable as tiles", async (t) => {
  const { run, link } = await setup(t);
  const start = await run(`${setupArt}return s.id`);
  link.artist(start.value as number, "Layer 1", 0, (bytes) => {
    for (let n = 0; n < 200; n += 1) {
      bytes.set([n, 100, 90, 255], n * 4);
    }
  });
  const res = await run(`
 const s=await sprite()
 const [edit]=await s.changes()
 const tiles=s.cel(edit.layer,edit.frame).region(edit.rect).smartRead({focus:"all"})
 return [!!edit.rowError,edit.rows.length,tiles.tiles.length,await s.changes()]`);
  assert.deepEqual(res.value, [true, 0, 4, []]);
});

test("stroke interpolates by path length with exact band ratios and even widths", async (t) => {
  const { run, rejects } = await setup(t);
  const res = await run(`${setupArt}
 r.stroke([[2,8],[3,8],[16,8]],{widths:[2,4,6],bands:[["#abc",1],["#123",3]]})
 const column=x=>Array.from({length:20},(_,y)=>r.pick(x,y)).filter(c=>c!=="#00000000")
 return [column(2).length,column(9),column(16).length]`);
  assert.deepEqual(res.value, [
    2,
    ["#aabbcc", "#112233", "#112233", "#112233"],
    6,
  ]);
  await rejects(
    `${setupArt}r.stroke([[0,0],[3,3]],{widths:[0,1],color:"#123"})`,
    /widths/u
  );
  await rejects(
    `${setupArt}r.stroke([[0,0],[3,3]],{widths:[2],bands:[["#123",-2]]})`,
    /weight/u
  );
});
test("stroke bends stay joined, clip to the mask and preserve holes and the original palette", async (t) => {
  const { run } = await setup(t);
  const res = await run(`${setupArt}
 r.stroke([["M",0,2],["Q",8,2,8,9],["L",15,9],["C",17,9,17,12,17,17]],{widths:[2,5,3],color:"#fff"})
 const total=r.components().total
 r.clear()
 r.select({rect:[0,0,12,18]});r.select({rect:[4,2,1,1]},"subtract")
 r.stroke([[0,2],[9,2],[9,10],[18,10]],{widths:[5,3],color:"#123"})
 return [total,r.pick(4,2),r.pick(9,2),r.pick(12,10),r.diff().outside,r.components().total]`);
  assert.deepEqual(res.value, [1, "#00000000", "#112233", "#00000000", 0, 1]);
});
test("two-point fit converts sprite anchors to local points and lands on both targets", async (t) => {
  const { run, rejects } = await setup(t);
  const res = await run(`${setupArt}
 s.anchor("肩",[5,6]);s.anchor("腕",[12,13])
 const arm=c.region([3,3,15,15])
 arm.px([[2,3,"#f00"],[7,3,"#0f0"]])
 const pose=arm.fit({from:["肩",[7,3]],to:[[3,2],"腕"]})
 return [pose.scale,pose.translate,pose.pivot,arm.pick(3,2),arm.pick(9,10)]`);
  assert.deepEqual(res.value, [2, [1, -1], [2, 3], "#ff0000", "#00ff00"]);
  await rejects(
    `${setupArt}r.fit({from:[[1,2],[1,2]],to:[[2,2],[3,2]]})`,
    /distinct/u
  );
  await rejects(
    `${setupArt}r.fit({from:[[1,2],[2,2]],to:[[3,2],[3,2]]})`,
    /distinct/u
  );
  await rejects(
    `${setupArt}r.fit({from:[[1,1],[2,2]],to:[[0,0],[20,20]]})`,
    /inside/u
  );
  await rejects(
    `${setupArt}r.px([[15,4,"#fff"]]); r.fit({from:[[1,1],[2,1]],to:[[0,0],[3,0]]})`,
    /padding/u
  );
  await rejects(
    `${setupArt}r.px([[1,1,"#fff"]]);r.select({rect:[0,0,4,4]}); r.fit({from:[[1,1],[2,1]],to:[[5,5],[6,5]]})`,
    /mask/u
  );
});

test("layer variants render the complete stack, persist together and undo in one step", async (t) => {
  const { run } = await setup(t);
  await run(`${setupArt}
 c.px([[1,1,"#fff"]])
 s.layer("glove")
 s.layer("hidden",{visible:false})
 s.layer("fixed");s.cel("fixed").px([[5,5,"#abc"]])`);
  const res = await run(`const s=await sprite()
 const [a,b]=s.variants(["glove","hidden","Layer 1"],2,{rect:[3,3,6,6]})
 a.region("glove").px([[1,1,"#f00"]])
 a.region("Layer 1").px([[1,1,"#0f0"],[2,2,"#888"]])
 a.region("hidden").px([[3,3,"#fff"]])
 b.region("Layer 1").px([[1,1,"#00f"]])
 const view=await s.compare([a,b],{scale:1})
 a.draft("pose")
 b.draft("other")
 return [view.diffs.map(v=>v.pixels),a.region("Layer 1").overlap(a.region("glove")).pixels,s.cel("glove").bounds()]`);
  assert.deepEqual(res.value, [[1, 1], 1, null]);
  assert.deepEqual(res.commit, []);
  const img = decodePng(await readFile(res.images[0]));
  assert.equal(img.width, 62);
  const rgb = (x: number, y: number) => {
    const i = 4 * (img.width * y + x);
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };
  assert.deepEqual(rgb(25, 4), [255, 0, 0]);
  assert.deepEqual(rgb(26, 5), [170, 187, 204]);
  assert.deepEqual(rgb(46, 4), [0, 0, 255]);
  const applied = await run(
    'const p=await draft("pose");return [p.apply(),p.apply()]'
  );
  assert.deepEqual(applied.value, [4, 0]);
  assert.equal(applied.commit.length, 1);
  assert.equal(applied.commit[0].cels, 3);
  const undo = await run(
    'const s=await sprite();await s.undo();return ["glove","Layer 1","hidden"].map(l=>s.cel(l).bounds())'
  );
  assert.deepEqual(undo.value, [null, [1, 1, 1, 1], null]);
});
test("stale layer variants preflight the entire set and keep unrelated new pixels in previews and writes", async (t) => {
  const { run, rejects } = await setup(t);
  await run(`${setupArt}s.layer("glove");s.setFrames(2)`);
  await run(`const s=await sprite()
 const [a]=s.variants(["Layer 1","glove"],1,{frame:1})
 for (const l of ["Layer 1","glove"]) a.region(l).px([[2,2,"#f00"]])
 a.draft("v")`);
  await run('const s=await sprite();s.cel("glove",1).px([[2,2,"#bbb"]])');
  const failed = await run(`const s=await sprite(); const a=await draft("v")
 try{a.apply()}catch(e){return [e.message.includes("conflicting"),s.cel("Layer 1",1).bounds()]}`);
  assert.deepEqual(failed.value, [true, null]);
  assert.deepEqual(failed.commit, []);
  await run(
    'const s=await sprite();await s.undo();s.cel("Layer 1",1).px([[6,6,"#fff"]])'
  );
  const next = await run(`const s=await sprite(); const a=await draft("v")
 const view=await s.compare([a],{rect:[1,1,8,8],scale:1})
 return [view.diffs[0].pixels,a.apply(),s.cel("Layer 1",1).bounds(),s.cel("Layer 1").bounds()]`);
  assert.deepEqual(next.value, [1, 2, [2, 2, 5, 5], null]);
  await rejects(
    'const s=await sprite();s.variants(["glove","glove"],1)',
    /distinct/u
  );
  await rejects(
    'const s=await sprite();const a=await draft("v");s.layer("extra");a.apply()',
    /structure/u
  );
  await rejects(
    'const s=await sprite();await s.compare([await draft("v"),...s.variants(["glove"],1)])',
    /same frame/u
  );
});

test("smoothContour removes row reversals without translating fill details or the opposite edge", async (t) => {
  const { run, rejects } = await setup(t);
  const out = await run(`${setupArt}
 const pal={k:"#111",a:"#abc",h:"#fff"}
 r.map(pal,Array(7).fill("kaahaaak"),{x:4,y:3})
 r.shiftRows([[0,0],[3,0],[4,1],[5,0],[6,1],[7,0],[8,1],[9,0]])
 const before=r.contour({side:"right"})
 const end=r.contour({side:"left"})
 r.apply()
 const test=r.variants(2)
 const zero=test[0].smoothContour({side:"right",strength:0})
 test[1].select({rect:[0,0,20,5]})
 test[1].smoothContour({side:"right"})
 r.smoothContour({side:"right",maxShift:1})
 return [before[0].map(p=>p[0]),r.contour({side:"right"})[0].map(p=>p[0]),JSON.stringify(end)===JSON.stringify(r.contour({side:"left"})),r.pick(8,4),r.pick(11,4),zero,test[1].diff().outside,test[1].pick(12,6)]`);
  assert.deepEqual(out.value, [
    [11, 12, 11, 12, 11, 12, 11],
    [11, 11, 11, 11, 11, 11, 11],
    true,
    "#ffffff",
    "#111111",
    0,
    0,
    "#111111",
  ]);
  await rejects(
    `${setupArt}r.smoothContour({side:"left",strength:2})`,
    /strength/u
  );
});
test("smoothing is bounded, respects masks, and keeps thin details, palette and monotone staircases", async (t) => {
  const { run } = await setup(t);
  const res = await run(`${setupArt}
 const k={x:"#abc"}
 r.map(k,["xxxxx","xxxxx","x.xxx","x.xxx","x.xxx","xxxxx","xxxxx"],{x:4,y:2})
 const untouched=r.smoothContour({side:"left"})
 r.clear()
 r.map(k,["xxxx","xxxxx","xxxxxx","xxxxxx","xxxxxxx"],{x:5,y:5})
 const diagonal=r.smoothContour({side:"right"})
 r.clear()
 r.map(k,["xx.xx","xx.xx","xxxxx","xxxxx","xxxxx","xxxxx"],{x:4,y:2})
 const q=r.variants(2)
 q[0].select({rect:[0,4,20,16]})
 const guarded=q[0].smoothContour({side:"top",maxShift:2,strength:1})
 q[1].smoothContour({side:"top",maxShift:2,strength:1})
 r.smoothContour({side:"top",maxShift:1,strength:1})
 const top=v=>v.contour({side:"top"})[0].map(p=>p[1])
 return [untouched,diagonal,guarded,top(r),top(q[1]),Object.values(r.read().palette)]`);
  assert.deepEqual(res.value, [
    0,
    0,
    0,
    [2, 2, 3, 2, 2],
    [2, 2, 2, 2, 2],
    ["#aabbcc"],
  ]);
});

test("compact rows share map, patch, masks, skips, transparent erasers and read palette semantics", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 const pal={a:"#abc",k:"#123",e:"#00000000","2":"#f00","*":"#0f0"}
 r.map(pal,[[2,"k",["a",6],"k"],[3,["a",4]],"....2*"],{x:1,y:2})
 r.read({rect:[0,2,15,3],palette:pal})
 r.select({rect:[2,2,10,6]})
 r.patch({2:[3,".",["e",2]," a"],3:[2,["k",4],"2*"],4:"a",5:[0,["a",15]]},{x:1,palette:{e:"#00000000"}})
 r.deselect()
 const rows=r.read({palette:pal,rect:[0,2,19,4]}).rows
 r.apply()
 return [rows,c.read({palette:pal,rect:[0,2,19,4]}).rows]`);
  const expected = ["...ka..aaak", "...kkkk2*", ".....2*", "..aaaaaaaaaa"];
  assert.deepEqual(a.value, [expected, expected]);
});
test("compact Cel rows flip on pixel boundaries, including Unicode keys", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 const p={"⭐":"#abc","🟠":"#0ff",b:"#000"}
 c.map(p,[[1,["🟠",3]],[0,"b⭐"]],{flip:"hv",x:1,y:1})
 return c.read({palette:p,rect:[0,1,6,2]}).rows`);
  assert.deepEqual(a.value, ["...⭐b", ".🟠🟠🟠"]);
});
test("malformed runs, overflow and bad keys cannot leave a partial row or patch", async (t) => {
  const { run, rejects } = await setup(t);
  const a = await run(`${setupArt}
 const p={a:"#abc"}
 const bad=[[1,["a",1e12]],[0,["a",0]],[0,["a",1.5]],[0,["aa",1]],[-1,"a"],[18,["a",3]],[0,"b"]]
 let errors=0
 for(const row of bad)try{r.patch({1:"aa",2:row},{palette:p})}catch(e){errors++}
 return [errors,r.diff().pixels]`);
  assert.deepEqual(a.value, [7, 0]);
  await rejects(`${setupArt} c.map({a:"#abc"},["a",[1,["a",1e20]]])`, /limit/u);
});

test("composite reads include origin, owner and full stack with hidden groups, alpha and unapplied variants", async (t) => {
  const { run } = await setup(t);
  await run(`${setupArt}
 c.px([[8,5,"#f00"],[9,5,"#f00"]])
 s.layer("sleeve");s.cel("sleeve").px([[8,5,"#fff"],[9,5,"#fff8"]])
 s.layer("invisible",{group:true,visible:false});s.layer("cover",{parent:"invisible"})
 s.cel("invisible/cover").px([[8,5,"#0f0"]])`);
  const a = await run(`const s=await sprite()
 const o={trace:[[8,5],[9,5]],palette:{w:"#fff"},scale:3}
 const m=await s.readComposite([7,5,4,1],o)
 const [v]=s.variants(["sleeve"],1,{rect:[8,5,1,1]})
 v.region("sleeve").clear()
 const n=await s.readComposite([7,5,4,1],{variant:v,preview:false,palette:{r:"#f00"}})
 const again=await s.readComposite([7,5,4,1],{preview:false,palette:m.palette})
 return [m.rect,m.rows[0][1],m.owners,m.layers[1].path,m.trace[0].layers.map(l=>[l.path,l.shown,l.covered]),m.trace[1].layers[1].covered,m.trace[1].color===m.palette[m.rows[0][2]],n.rows[0][1],n.owners,m.rows[0]===again.rows[0]]`);
  assert.deepEqual(a.commit, []);
  assert.deepEqual(a.value, [
    [7, 5, 4, 1],
    "w",
    [[0, 2, 2, 0]],
    "sleeve",
    [
      ["invisible/cover", false, false],
      ["sleeve", true, false],
      ["Layer 1", true, true],
    ],
    false,
    true,
    "r",
    [[0, 1, 2, 0]],
    true,
  ]);
  assert.equal(a.images.length, 1);
  assert.equal(decodePng(await readFile(a.images[0])).width, 12);
});
test("overflow tiles round-trip RGBA and retain sprite origins, pagination and requested keys on reads", async (t) => {
  const { run } = await setup(t);
  const a = await run(`const s=await sprite({new:[48,30]})
 const c=s.cel("Layer 1"), rect=[3,5,32,16]
 const r=c.region(rect)
 r.px(Array.from({length:512},(_,i)=>[i%32,Math.floor(i/32),"#"+(i+4096).toString(16)+"77"+(i%2?"ff":"80")]))
 r.apply()
 const page=r.read({limit:1,palette:{K:"#10007780"}})
 const next=r.read({limit:1,offset:page.next})
 const composite=await s.readComposite(rect,{limit:1,preview:false})
 const img=r.extract()
 const im=img.read()
 s.layer("copy")
 const dst=s.cel("copy").region(rect)
 const all=r.read()
 all.tiles.forEach(tile=>dst.putTile(tile))
 dst.apply()
 const check=s.alignedDiff(c,{layer:"copy",rect})
 const cov=composite.tiles[0]
 const t=page.tiles[0]
 return [t.spriteRect,t.palette.K,page.next,next.tiles[0].rect,check.pixels,all.next,im.tiles.length,c.read({rect}).tiles[0].rect,cov.rect,cov.owners[0][0],r.read({rect:[1,1,2,2]}).tiles===undefined]`);
  assert.deepEqual(a.value, [
    [3, 5, 8, 8],
    "#10007780",
    1,
    [0, 8, 8, 8],
    0,
    null,
    8,
    [3, 5, 8, 8],
    [3, 5, 8, 8],
    1,
    true,
  ]);
});
test("contacts distinguish separation, diagonal, shared edge, overlap and empty on variants and masks", async (t) => {
  const { run, rejects } = await setup(t);
  const a = await run(`${setupArt}
 c.px([[3,5,"#abc"],[10,10,"#fff"]])
 for(const [name,x,y] of [["hand",4,6],["staff",3,6],["wrist",3,5],["cuff",6,9]]){
   s.layer(name);s.cel(name).px([[x,y,"#123"]])
 }
 s.layer("empty")
 const part=c.region([2,4,10,10]);part.select({rect:[0,0,3,3]})
 const hits=s.contacts(["hand","staff","wrist","cuff","empty"].map(l=>[part,l]))
 const [v]=s.variants(["hand"],1);v.region("hand").shift(-1,-1)
 return [hits.map(h=>[h.kind,h.distance,h.overlap]),hits[2].bounds,hits[3].from,hits[3].to,s.contacts([["Layer 1","hand"]],{variant:v})[0].kind]`);
  assert.deepEqual(a.value, [
    [
      ["diagonal", Math.SQRT2, 0],
      ["edge", 1, 0],
      ["overlap", 0, 1],
      ["separate", 5, 0],
      ["empty", null, 0],
    ],
    [3, 5, 1, 1],
    [3, 5],
    [6, 9],
    "overlap",
  ]);
  await rejects('const s=await sprite();s.contacts([["Layer 1"]])', /pairs/u);
});
test("aligned reference moves six pixels and tracks exact edits across layer, image, frame and cropped variant", async (t) => {
  const { run, rejects } = await setup(t);
  const a = await run(`${setupArt}
 c.map({k:"#abc"},["k.k","...","kkk"],{x:2,y:4})
 const rect=[2,4,3,3],ref=c.region(rect).extract()
 s.setFrames(2)
 const face=s.cel("Layer 1",1)
 face.shift(6,0)
 const o={rect,shift:[6,0],frame:1}
 const unchanged=s.alignedDiff({frame:0},o)
 const bySprite=s.alignedDiff(s,o)
 const byImage=s.alignedDiff(ref,{rect:[0,0,3,3],shift:[8,4],frame:1})
 face.px([[9,6,"#f00"]])
 const one=s.alignedDiff(c,{...o,layer:"Layer 1"})
 const [v]=s.variants(["Layer 1"],1,{frame:1})
 v.region("Layer 1").px([[8,4,"#00f"]])
 const two=s.alignedDiff(c,{...o,variant:v,limit:1})
 return [unchanged.pixels,bySprite.pixels,byImage.pixels,one.pixels,one.bounds,one.changes,two.pixels,two.next,two.changes[0].to]`);
  assert.deepEqual(a.value, [
    0,
    0,
    0,
    1,
    [9, 6, 1, 1],
    [{ after: "#ff0000", before: "#aabbcc", from: [3, 6], to: [9, 6] }],
    2,
    1,
    [8, 4],
  ]);
  await rejects(
    "const s=await sprite();s.alignedDiff({frame:0},{rect:[0,0,1,1],shift:[-1,0]})",
    /inside/u
  );
});

test("sampleStroke measures changing ordered bands on Regions and Images, then repaints editable sections", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 const palette={h:"#fee",s:"#5248"}
 r.map(palette,["hhhhh","ssshh","ssssh","sssss"],{x:3,y:4})
 const path=[[3,6],[4,6],[7,6]]
 const b=r.sampleStroke(path,{samples:3})
 const reverse=r.extract().sampleStroke([[7,6],[3,6]],{samples:2})
 const [v]=r.variants(1)
 v.clear()
 v.stroke([[2,10],[18,10]],b)
 const column=x=>[8,9,10,11].map(y=>v.pick(x,y))
 const before=[column(2),column(9),column(18)]
 b.sections[0].bands[0][0]="#ff0"
 v.stroke([[2,10],[18,10]],b)
 return [b.widths,b.sections.map(s=>[s.at,s.center,s.bands[0][1],s.clipped]),reverse.sections[0].bands,before,v.pick(2,8),r.pick(3,4)]
 `);
  const h = "#ffeeee";
  const s = "#55224488";
  assert.deepEqual(a.value, [
    [4, 4, 4],
    [
      [0, [3, 6], 0.25, false],
      [0.5, [5, 6], 0.25, false],
      [1, [7, 6], 0.75, false],
    ],
    [
      [s, 0.25],
      [h, 0.75],
    ],
    [
      [h, s, s, s],
      [h, s, s, s],
      [h, h, h, s],
    ],
    "#ffff00",
    h,
  ]);
});
test("sampleStroke measures width along a diagonal, respects masks, and flags cropped samples", async (t) => {
  const { run, rejects } = await setup(t);
  const a = await run(`${setupArt}
 r.stroke([[2,2],[16,16]],{widths:[4],color:"#f88"})
 const diag=r.sampleStroke([[4,4],[14,14]],{samples:2})
 r.clear()
 r.stroke([[1,10],[18,10]],{widths:[9,5],color:"#fff"})
 const path=[[1,10],[18,10]]
 const taper=r.sampleStroke(path,{samples:2})
 const cap=r.sampleStroke(path,{samples:2,radius:2})
 r.select({rect:[0,9,20,3]})
 const cut=r.sampleStroke(path,{samples:3})
 return [diag.widths[0],taper.widths,cap.sections[1].clipped,cap.widths,cut.widths]
 `);
  const [diagonal, ...rest] = a.value as [number, ...unknown[]];
  assert.ok(Math.abs(diagonal - 3 * Math.SQRT2) < 1e-8);
  assert.deepEqual(rest, [[9, 5], true, [4, 4], [3, 3, 3]]);
  await rejects(`${setupArt}r.sampleStroke([[2,2],[5,2]])`, /transparent/u);
  await rejects(
    `${setupArt}r.sampleStroke([[2,2],[5,2]],{samples:65})`,
    /samples/u
  );
});
test("stroke interpolates compatible stops, switches palettes at midpoints, and leaves no seams at cuffs", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 const path=[[2,8],[4,8],[18,8]]
 const sections=[{at:0,bands:[["#fff",1],["#444",3]]},{at:1,bands:[["#fff",3],["#444",1]]}]
 r.stroke(path,{widths:[4],sections})
 const light=x=>[6,7,8,9].filter(y=>r.pick(x,y)==="#ffffff").length
 const widths=[light(2),light(10),light(18)]
 r.stroke(path,{widths:[3,5,3],sections:[{at:0,color:"#112"},{at:1,color:"#366"}],segments:[
 {from:.25,to:.5,color:"#cfb"},{from:.5,to:.625,bands:[["#ff0",1],["#720",1]]},{from:.875,to:1,color:"#567"}]})
 return [widths,[5,6,9,10,11,12,15,16,18,19].map(x=>r.pick(x,8)),r.pick(10,7),r.components().total]`);
  assert.deepEqual(a.value, [
    [1, 2, 3],
    [
      "#111122",
      "#ccffbb",
      "#ccffbb",
      "#772200",
      "#772200",
      "#336666",
      "#336666",
      "#556677",
      "#556677",
      "#556677",
    ],
    "#ffff00",
    1,
  ]);
});
test("segmented strokes follow a bend and a Bezier path under a mask and reject malformed intervals atomically", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 let errors=0
 const input=[[2,3],[10,3],[10,11]]
 for (const segments of [[{from:.6,to:.8,color:"#fff"},{from:.7,to:1,color:"#fff"}],[{from:.5,to:.5,color:"#fff"}],[{from:0,to:2,color:"#fff"}],[{from:.2,to:.3,bands:[["#111",-1]]}]]){
   try{r.stroke(input,{widths:[3],color:"#fff",segments})}catch(e){errors++}
 }
 try{r.stroke(input,{widths:[4],sections:[{at:0,color:"#fff"},{at:0,color:"#333"},{at:1,color:"#123"}]})}catch(e){errors++}
 const unchanged=r.diff().pixels
 const brush={widths:[3,5,3],bands:[["#211",1],["#eee",2]],segments:[{from:.375,to:.625,color:"#0af"}]}
 r.stroke(input,brush)
 const straight=[[7,3],[8,3],[10,3],[10,4],[10,5]].map(([x,y])=>r.pick(x,y))
 r.clear()
 r.select({rect:[1,1,17,17]});r.select({rect:[9,8,1,1]},"subtract")
 const curve=[["M",1,16],["Q",9,0,17,16]]
 r.stroke(curve,brush)
 const sample=r.sampleStroke([["M",2,14],["Q",9,2,16,14]],{samples:2})
 return [errors,unchanged,straight,r.pick(9,8),r.pick(8,8),r.pick(10,8),r.components().total,r.diff().outside,sample.widths.length]
 `);
  assert.deepEqual(a.value, [
    5,
    0,
    ["#eeeeee", "#00aaff", "#00aaff", "#00aaff", "#eeeeee"],
    "#00000000",
    "#00aaff",
    "#00aaff",
    1,
    0,
    2,
  ]);
});

test("sampled single-pixel bands survive normalization on odd and even widths", async (t) => {
  const { run } = await setup(t);
  const a = await run(`const s=await sprite({new:[12,40]})
 const r=s.cel("Layer 1").region([0,0,12,40])
 const failures=[]
 for(let n=2;n<=32;n++){
  const y=20-Math.floor(n/2),path=[[2,20],[9,20]]
  r.clear()
  for(let i=0;i<n;i++) r.map({a:"#"+(i+4096).toString(16)+"aa"},["aaaaaaaa"],{x:2,y:y+i})
  const b=r.sampleStroke(path,{samples:2})
  const column=()=>Array.from({length:n},(_,i)=>r.pick(5,y+i)).join()
  const before=column()
  r.clear()
  r.stroke(path,b)
  if(before!==column())failures.push(n)
 }
 return failures`);
  assert.deepEqual(a.value, []);
});

test("unambiguous layer names in contacts and diff resolve the same nested variant as the composite", async (t) => {
  const { run } = await setup(t);
  const a = await run(`${setupArt}
 s.layer("arm",{group:true});s.layer("glove",{parent:"arm"})
 c.px([[3,3,"#aab"]])
 const [variant]=s.variants(["arm/glove"],1,{rect:[2,2,3,3]})
 variant.region("arm/glove").px([[1,1,"#aab"]])
 const d=s.alignedDiff(c,{rect:[0,0,8,8],layer:"glove",variant})
 const v=s.contacts([["glove","Layer 1"]],{variant})
 const preview=await c.region([2,2,3,3]).inspect({rows:true,composite:true})
 return [d.pixels,v[0].overlap,preview.rows[1]]`);
  assert.deepEqual(a.value, [0, 1, ".a"]);
});
