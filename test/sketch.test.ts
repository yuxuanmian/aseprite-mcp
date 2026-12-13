import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { compileSketch } from "../skills/pixel-art-draft/scripts/sketch.mjs";
import { decodePng } from "../src/codecs.ts";
import { createWorkspace } from "../src/files.ts";
import { createRuntime } from "../src/program.ts";
import { createFakeLink, pixel } from "./fake-link.ts";

const folder = path.resolve(import.meta.dirname, "../skills/pixel-art-draft");
const json = (name: string) =>
  readFile(path.join(folder, "assets", `${name}.json`), "utf-8").then((text) =>
    JSON.parse(text)
  );
const setup = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "aseprite-sketch-"));
  const link = createFakeLink();
  const workspace = createWorkspace({
    allowedDirs: [dir],
    autosaveDir: null,
    spritesDir: dir,
    viewsDir: dir,
  });
  const { execute } = createRuntime({ link, workspace });
  const run = async (code: string) => {
    const result = await execute(code);
    assert.ok(result.ok, JSON.stringify(result));
    return result;
  };
  const reject = async (code: string, pattern: RegExp) => {
    const result = await execute(code);
    assert.ok(!result.ok);
    assert.match(result.error.message, pattern);
    assert.equal(result.commit.length, 0);
  };
  const render = (...args: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(folder, "scripts/render.mjs"), ...args],
        { cwd: dir, encoding: "utf-8" }
      )
    );
  return { dir, link, reject, render, run };
};

test("compact line, linked joints, rotated oval and curve fill have native pixel geometry", () => {
  const s = compileSketch({
    draw: [
      ["line", "#123", [1, 5, 1], "a", "b", "c"],
      ["oval", "#fff/#111", [6, 15], 4, 1, 90],
      [
        "fill",
        "#abcdef",
        [12, 18],
        [
          [16, 6],
          [20, 18],
        ],
      ],
    ],
    points: { a: [4, 4], b: ["a", 8, 0], c: ["b", 7, 0] },
    size: [24, 24],
  });
  const [data] = s.paint(["sketch"]);
  assert.deepEqual(s.points.c, [19, 4]);
  assert.deepEqual(data, s.preview());
  const at = (x: number, y: number) => {
    const sample = pixel(data, 24, x, y);
    assert.ok(sample);
    return sample;
  };
  for (let i = 4; i <= 19; i += 1) {
    assert.equal(at(i, 4)[3], 255);
  }
  assert.equal(at(4, 6)[3], 0);
  assert.equal(at(12, 6)[3], 255);
  assert.deepEqual(at(6, 11), [255, 255, 255, 255]);
  assert.deepEqual(at(6, 10), [17, 17, 17, 255]);
  assert.equal(at(9, 15)[3], 0);
  assert.deepEqual(at(16, 15), [171, 205, 239, 255]);
  assert.equal(at(16, 11)[3], 0);
  assert.deepEqual(s.paths.sketch[2].op, "fill");
  assert.throws(
    () => compileSketch({ draw: [], points: { a: "b", b: "a" }, size: [9, 9] }),
    /Cyclic/u
  );
  assert.throws(
    () =>
      compileSketch({ draw: [["q", "#fff", 1, [0, 0], [3, 5]]], size: [9, 9] }),
    /control/u
  );
});

test("offline point edit saves a new file and changes only the connected layer", async () => {
  const { dir, render } = await setup();
  const initial = await json("seat");
  const src = JSON.stringify(initial);
  const file = path.join(dir, "seat.json");
  await writeFile(file, src);
  const a = render("seat.json", "--scale", "1");
  const b = render("seat.json", "--set", "elbow=75,62", "--scale", "1");
  assert.equal(await readFile(file, "utf-8"), src);
  assert.notEqual(a.png, b.png);
  const first = compileSketch(initial);
  const second = compileSketch(
    JSON.parse(await readFile(b.drafts[0], "utf-8"))
  );
  assert.deepEqual({ ...second.points }, { ...first.points, elbow: [75, 62] });
  const layers = first.paint(first.layers);
  for (const [i, bytes] of second.paint(second.layers).entries()) {
    assert.equal(bytes.equals(layers[i]), first.layers[i] !== "arm");
  }
  const expected = second.preview(
    Buffer.alloc(128 * 128 * 4, Buffer.from([255, 247, 230, 255]))
  );
  assert.deepEqual(
    Buffer.from(decodePng(await readFile(b.png)).data),
    expected
  );
  assert.deepEqual(
    render("seat.json", "seat-v2.json", "--scale", "1").preview,
    [260, 128]
  );
});

test("old JSON, file import, image copy and stroke use the shared native geometry", async () => {
  const { dir, run, link, render } = await setup();
  const old = render("--example", "staff.json", "--scale", "1");
  const staff = await json("staff");
  const metadata = await run(
    'const p=await sketch("staff");return [p.layers,p.points.tip]'
  );
  assert.deepEqual(metadata.value, [
    staff.layers.map((l: { name: string }) => l.name),
    staff.points.tip,
  ]);
  const native = compileSketch(staff).preview(
    Buffer.alloc(200 * 200 * 4, Buffer.from([241, 239, 229, 255]))
  );
  assert.deepEqual(
    Buffer.from(decodePng(await readFile(old.png)).data),
    native
  );
  const doc = await json("seat");
  doc.reference = { file: "missing.png", opacity: 1 };
  await writeFile(path.join(dir, "pose.json"), `\uFEFF${JSON.stringify(doc)}`);
  const result = await run(`
 const p=await sketch("pose.json")
 const s=await sprite({new:p.size})
 p.apply(s.id,{layers:["coat","leg"]})
 const c=s.cel("Layer 1")
 c.copy(p.image("face"))
 const a=p.paths.arm[1]
 const r=s.cel("coat").region([0,0,...p.size])
 r.stroke(a.path,{widths:a.widths,color:"#fd1"})
 r.apply()
 s.anchor("hand",p.points.hand)
 return [s.id,s.layers(),p.layers,p.points.hand,p.palette.s,s.anchor("hand")]`);
  const compiled = compileSketch(doc);
  assert.deepEqual(result.value, [
    1,
    ["Layer 1", "leg", "coat"],
    compiled.layers,
    [71, 38],
    "#ffbb86",
    [71, 38],
  ]);
  const get = (layer: string) => link.sprite(1).state.cels.get(`${layer}@0`);
  const face = get("Layer 1");
  assert.ok(face);
  assert.deepEqual(Buffer.from(face), compiled.paint(["face"])[0]);
  assert.deepEqual(pixel(get("coat"), 128, 48, 43), [255, 221, 17, 255]);
  assert.deepEqual(pixel(get("leg"), 128, 69, 114), [0, 0, 0, 0]);
  assert.equal(result.commit.length, 1);
});

test("selected layers insert in source order, preserving existing art and other frames through undo", async () => {
  const { run, link } = await setup();
  const doc = JSON.stringify(await json("seat"));
  await run(
    'const s=await sprite({new:[128,128]});s.layer("front");s.cel("front").px([[63,48,"#efa"]]);s.setFrames(2)'
  );
  const before = link.sprite(1).state;
  const result = await run(`
 const p=await sketch(${doc})
 const s=await sprite({id:1})
 const added=p.apply(s.id,{layers:["arm","face","leg"],prefix:"new-",frame:1,below:"front"})
 s.cel("new-face",1).px([[70,28,"#fff"]])
 return [added,s.layers()]`);
  const added = ["new-leg", "new-face", "new-arm"];
  assert.deepEqual(result.value, [added, ["Layer 1", ...added, "front"]]);
  const { state } = link.sprite(1);
  assert.deepEqual(state.cels.get("front@1"), before.cels.get("front@1"));
  assert.equal(state.cels.get("new-face@0"), undefined);
  assert.deepEqual(
    pixel(state.cels.get("new-face@1"), 128, 70, 28),
    [255, 255, 255, 255]
  );
  const arm = state.cels.get("new-arm@1");
  assert.ok(arm);
  assert.deepEqual(
    Buffer.from(arm),
    compileSketch(JSON.parse(doc)).paint(["arm"])[0]
  );
  assert.equal(result.commit.length, 1);
  await run("await (await sprite({id:1})).undo()");
  assert.deepEqual(link.sprite(1).state, before);
});

test("guides, collisions, bad paths, excessive work and thrown programs leave art alone", async () => {
  const { run, reject, dir, link } = await setup();
  const doc = await json("seat");
  await run('const s=await sprite({new:[128,128]});s.layer("arm")');
  const before = link.sprite(1).state;
  const start = `const s=await sprite({id:1});const p=await sketch(${JSON.stringify(doc)});`;
  await reject(`${start}p.apply(s.id,{layers:["coat","arm"]})`, /existing/u);
  await reject(`${start}p.apply(s.id,{layers:["floor"]})`, /Guides/u);
  await reject(`${start}p.image("floor")`, /guide/u);
  await reject(`${start}p.apply(s.id,{layers:["face"],frame:2})`, /frame/u);
  await reject(`${start}p.apply(s.id,{layers:["face","face"]})`, /distinct/u);
  await reject(
    `${start}p.apply(s.id,{layers:["leg"]});throw Error("discard")`,
    /discard/u
  );
  await reject(
    "const s=await sprite({id:1});const p=await sketch({size:[1,1],draw:[]});p.apply(s.id,{layers:p.layers})",
    /same-size/u
  );
  const heavy = {
    layers: [
      ["new", ["oval", "#abc", [0, 0], 3, 3]],
      ["huge", ["line", "#123", 128, [-4096, 0], [4096, 0]]],
    ],
    size: [128, 128],
  };
  const testCode = `const s=await sprite({id:1});const p=await sketch(${JSON.stringify(heavy)});try{p.apply(s.id,{layers:p.layers})}catch(e){return s.layers()}`;
  const partial = await run(testCode);
  assert.deepEqual(partial.value, ["Layer 1", "arm"]);
  await reject('await sketch("bad.png")', /json/u);
  await reject(
    `await sketch(${JSON.stringify(path.join(folder, "assets/staff.json"))})`,
    /outside/u
  );
  await symlink(folder, path.join(dir, "escape"), "junction");
  await reject(
    `await sketch(${JSON.stringify(path.join(dir, "escape/assets/staff.json"))})`,
    /outside/u
  );
  await writeFile(path.join(dir, "large.json"), " ".repeat(1024 * 1024 + 1));
  await reject('await sketch("large.json")', /1 MiB/u);
  assert.deepEqual(link.sprite(1).state, before);
});
