// The execute tool description (API digest + rules) and the long-form help(topic) texts.

export const DESCRIPTION = `Draw in Aseprite with JavaScript. Pixels (top left origin) and frames start at 0.

Globals:
sprite(o?: { new?: [w, h]; colorMode?: "rgb"|"indexed"|"gray"; open?: path; id?: number; name?: string }): Promise<Sprite>  // no args = the active sprite
sprites(): Promise<{ id, name, width, height, frames, active }[]>
image(path): Promise<Image>  // PNG: read, smartRead, sampleStroke, colors, components
sketch(jsonOrPath): Promise<Sketch> // help("sketch")
draft(name?, {remove?}?): Promise<Region|Variant|string[]|boolean> // help("drafts")
part(name?, image?): Promise<Image|string|string[]>  // cutouts and masks
ramp(base: string, keys: string, o?: { hueShift?: number }): Record<string, string>  // OKLCH shades, dark to light, one per key
palette(name, colors?): Promise<Record<string, string>>  // load or save
lib(name?, code?): Promise<string[] | string>  // save, read or list helpers
use(name): void  // top-level only
help(topic?): string  // paint, space, drafts, motion, maps, region, masks, review, animation, layers, critique, lint, view, conflicts, files, export, lib, palette

Sprite { id, name, width, height, colorMode
  anchor(name, point?); transformGroup(layers,o); tween(o); motionCheck(o?) // help("motion")
  variants(layers,n,o?); compare(variants,o?) // help("drafts")
  analyze(o?): Promise<Analysis>; probe(pointOrRect, frame?)
  readComposite(rect,o?); contacts(pairs,o?); alignedDiff(ref,o) // help("space")
  layers(): string[]  // bottom to top; "group/child"
  frames(): number; selection(): Rect | null // region("selection") uses exact mask
  cel(layer, frame = 0): Cel; cels(layer): Cel[]  // one per frame
  layer(name, o?: { below?, parent?: group | null, group?: true, visible?, opacity? (0-255), blend?, rename?, remove?, recursive? }): void  // unknown name = new layer; see help("layers")
  setFrames(count, o?: { duration?: ms | ms[] }): void  // new frames copy the last frame
  frame(i, o: { insert?: n, remove?: true, moveTo?: j, duration?: ms }): void  // insert n empty frames before i
  tag(name, from, to, o?: { direction?: "forward"|"reverse"|"pingpong"|"pingpong_reverse" }): void
  slice(name, o?: { bounds?, center?, pivot?: [x, y], color?, data?, rename?, remove? }): void; slices(): Slice[]  // see help("export")
  lint(o?: { frame?, layer?, checks?, palette? }): { total, counts, issues }  // see help("lint")
  view(o?: { frame?: number | "all"; rect?; scale?; critique?; background?: "#080707"; grid?; rulers?; onion? }): Promise<{ path, width, height }>  // see help("view")
  resize(w, h, o?: { x?, y? }): Sprite  // canvas, bottom-centred. Use returned handle
  palette(): string[]; setPalette(colors | { from: "art", max? }, o?: { remap? }): Promise<string[]>  // see help("palette")
  setColorMode(mode, o?: { dither? }): Promise<Sprite>  // use the returned handle
  quantize(colors | Palette, o?: { layer?, dry? }): { pixels, cels, offColors, off }  // snap art to colors
  commit(label?): Promise<{ label, cels, pixels, merged, lost }>  // checkpoint now
  undo(n = 1): Promise<void>; redo(n = 1): Promise<void>
  changes(): Promise<{ layer, frame, rect, palette, rows, rowError? }[]>  // artist edits
  save(nameOrPath?): Promise<string>  // help("files")
  export(name, o?: { scale?, tag?, sheet? = true, gif?, columns?, json?: "aseprite" }): Promise<{ sheet?, json?, gif?, frames, width, height }> }  // sprite sheet PNG + JSON, GIF
Cel { layer, frame
  region(rect | "bounds", padding?): Region  // smartRead, patch, select, path, stroke, sampleStroke, fit, smoothContour, variants, inspect, apply. See help("region"), help("paint")
  map(palette, rows, o?: { x?, y?, flip?: "h"|"v"|"hv" }): number  // text or [offset,...parts]. See help("maps")
  px(points: [x, y, color][]): number; line(x0, y0, x1, y1, color): number
  rect(r, color, o?: { fill? }): number; ellipse(r, color, o?: { fill? }): number; fill(x, y, color): number
  outline(color?, o?: { mode?: "selective"|"outside"|"inside"; rect? }): number  // selective needs no colour
  shift(dx, dy, o?: { rect? }): number
  copy(from: Cel | Image | { layer, frame?, sprite? } | { image }, o?: { rect?, x?, y?, flip?, rotate?: 90|180|270, scale? }): number  // flip, then rotate clockwise, then scale
  dither(r, colorA, colorB, o?: { ratio?, gradient?: "h"|"v", pattern? }): number  // see help("maps")
  recolor(map: { "#from": "#to" }, o?: { rect? }): number; clear(r?): number
  bounds(): Rect | null  // [x, y, w, h] of the non-transparent pixels; null when empty
  read(o?: { rect?; palette?; offset?; limit? }): { palette, rows, tiles?, next? } } // help("maps")
Rect = [x, y, w, h] | "selection". Colours are "#rgb", "#rrggbb" or "#rrggbbaa". Drawing methods return pixels changed.

Rules:
- Edits go to a draft. When the program returns, each touched sprite commits as ONE undo step ("MCP: program").
- A throw or timeout commits nothing; the result lists what it discarded. await s.commit("label") is a checkpoint that survives a later throw.
- Use native methods instead of JS pixel loops.
- Return only what you need (counts, a few rows), never whole sprites or handles.
- view() returns a PNG path. critique: true shows colour, values, silhouette and 1x.
- Warnings report clipping. Move the art or s.resize().
- Commit entries report merged and lost. Concurrent artist edits win on overlapping pixels.

Example:
const r=(await sprite()).cel("cloth").region("bounds",6)
r.shiftRows([[0,0],[8,3]])
await r.inspect({compare:true})
return r.apply()`;

type HelpTopic =
  | "sketch"
  | "space"
  | "paint"
  | "drafts"
  | "motion"
  | "animation"
  | "conflicts"
  | "critique"
  | "export"
  | "files"
  | "layers"
  | "lib"
  | "lint"
  | "maps"
  | "masks"
  | "palette"
  | "region"
  | "review"
  | "view";

const TOPICS: Record<HelpTopic, string> = {
  animation: `Animation
- s.setFrames(n, { duration: 100 }) sets the frame count. New frames copy the last frame, so draw frame 0
  fully first, then change only what moves in later frames. duration is in milliseconds, one number or one per frame.
- for (const c of s.cels("body")) c.shift(0, c.frame % 2) moves one layer per frame; copy(), map() with x/y,
  and recolor() work the same way per cel.
- Put parts that move independently (head, arm, effect) on their own layer: s.layer("arm") creates it.
- s.tag("run", 0, 7, { direction: "pingpong" }) names a frame range. "pingpong_reverse" needs extension 0.4.0.
- s.frame(2, { insert: 1 }) puts one empty frame before frame 2; later frames, their cels and tags move up by one.
  s.frame(2, { remove: true }) deletes frame 2; s.frame(0, { moveTo: 3 }) moves frame 0 so it becomes frame 3;
  s.frame(1, { duration: 200 }) sets one frame's duration. With insert, duration applies to the new frames.
- Tags follow Aseprite's rules: a frame inserted right after a tag's last frame joins that tag, and a tag whose
  frames are all removed is deleted. moveTo is a remove then an insert, so a moved cel loses its links to other
  frames. Check s.tags and fix with s.tag().
- Check motion with s.view({ frame: "all" }): every frame side by side in one image.
- Linked cels (made in Aseprite with Link Cels) share one image: drawing on one draws on every frame linked to it,
  and clearing all its pixels clears every linked frame, as Aseprite's pencil and eraser do. Programs cannot link cels.
- The whole animation still commits as one undo step when the program returns.`,
  conflicts: `Drawing together with the artist
- Your program edits a private draft. At commit, every cel you wrote is compared with what Aseprite holds now.
- If the artist changed a cel you also changed, the two edits are merged: your pixels where only you changed
  them, the artist's elsewhere; where both changed the same pixel, the artist wins. The commit entry reports
  merged (cels) and lost (your pixels the artist overrode). The merge retries at most 3 times.
- If the artist drew on a frame your program removes (frame(i, { remove }), moveTo, or setFrames with fewer
  frames), the commit still removes it. With extension 0.4.0 it adds the artist's changed pixels there to lost;
  older extensions drop them without counting.
- If the artist removed or renamed a layer you write to, the commit fails with a message; call sprite() again.
- s.changes() lists what the artist drew since you last looked (layer, frame, rect, palette, rows).
  On palette overflow, rows is empty with rowError. Use a Region and smartRead({focus:"all"}).
  The first call on a sprite compares against the state your first sprite() call saw.
  undo, redo, setPalette and setColorMode re-read the sprite, so changes() then misses artist edits made
  before them. Call s.changes() first if you need those edits.
- "this part" or "here": the artist's selection is s.selection(); pass rect: "selection" to any method.
- undo/redo refuse to run while you have uncommitted edits; commit first. They act on whole undo steps,
  and each of your programs is one step.`,
  critique: `Critique
- s.view({ critique: true }) shows four panels: colour, grayscale values, silhouette and true size (1x).
  Values: the shapes must read in gray; if not, the shades are too close. Silhouette: the pose must read
  as a solid shape. True size: details smaller than a pixel cluster disappear.
- Zoom into a detail with rect: s.view({ rect: [8, 8, 16, 16] }).
- background: "#080707" draws the app's ground colour instead of the checkerboard, in the view and in the colour and
  gray critique panels. Use it to check that dark art still reads where it will be shown.
- Grid, rulers and onion skin: see help("view").
- Look once after the main shapes, then fix only the rows that are wrong (map with x/y). Do not view after
  every small change; each view is an image you must read.
- Style: light from the top-left. Avoid pure black outlines on coloured areas; outline() with the default
  selective mode derives a darker, cooler edge from each neighbour. Draw flat shapes first, then shading,
  then highlights, then outline.`,
  drafts: `Named drafts and variants
const r=(await sprite()).cel("hair").region("bounds",8)
const choices=r.variants(3)
choices.forEach((v,i)=>{v.shift(i+1,0);v.draft("hair-"+i)})
return await r.compare(choices,{composite:true,scale:3})
- variants(n) clones local edits and mask independently, 1..12. Use a normal JS loop to edit them.
  compare shows this Region first, then each choice. diffs compare each against the first panel.
  Use the same sprite, layer, frame and rectangle. Apply just one choice with choices[i].apply().
- r.draft(name) immediately caches a snapshot including mask and original pixels. No sprite write.
  Names: 1-60 letters, numbers, dot, dash, underscore. Reusing a name replaces it on the same sprite.
  In a later program: const choice=await draft("hair-1"); return choice.apply()
  await draft() lists names. await draft("hair-1",{remove:true}) forgets one.
- For multiple layers use the Sprite instead of a single Region:
  const s=await sprite()
  const [a,b]=s.variants(["arm","hand"],2) // 1..12 independent choices. Optional {frame:0,rect:[x,y,w,h]}
  a.region("arm").shift(1,0); a.region("hand").shift(1,0)
  b.region("hand").shift(0,-1)
  a.draft("pose-a"); b.draft("pose-b")
  return await s.compare([a,b],{scale:2})
  Use distinct full pixel layer paths and unlinked cels. Each region uses the same local rectangle
  (default full sprite). s.compare shows the current full composite then each variant in layer order.
  Optional rect crops the preview only. diffs count visible changes within that crop. Use the same frame.
  Pick one entire variant with a.apply() or later (await draft("pose-a")).apply(). Checks every layer
  before staging any changes. Normal program commit and undo rules apply. Keep the layer structure stable.
- Temporary daemon memory, shared by its callers. Up to 64 entries within the draft byte limit.
  Expires after 30 minutes or on reconnect/restart. Keep the sprite open. Structure changes may
  invalidate a draft. Overlapping edits conflict at apply. Use part() for permanent cutouts.`,
  export: `Export and reference images
- await s.export("slime", { scale: 4, gif: true }) writes slime.png (the sprite sheet), slime.json and slime.gif
  next to each other; a name such as "slime" or "slime.png" means the sprites folder. Pending edits are committed
  first. It returns { sheet, json, gif, frames, width, height }: absolute paths, the frame count and one frame's
  size in the output.
- Each frame is the visible layers composited in their blend mode at their opacity, scaled up by scale (whole number, nearest
  neighbour). The sheet puts frames left to right in one row; columns: 4 wraps it into a grid.
- tag: "idle" exports only that tag's frames. sheet: false skips the PNG and JSON.
- The JSON lists frames ({ x, y, w, h, duration } in ms), tags ({ name, from, to, direction }), size and scale.
- json: "aseprite" writes Aseprite's own json-array data instead, for game engines: frames ({ filename, frame,
  sourceSize, duration, ... }) and meta { frameTags, layers, slices, size, scale: "1" }. Slice bounds, center and
  pivot are multiplied by scale. Like Aseprite, frameTags keep sprite frame numbers even with tag. Needs extension 0.4.0.
  meta.version lacks the build suffix Aseprite adds ("1.3.18.6", not "1.3.18.6-x64").
- Slices: s.slice("button", { bounds: [0, 0, 16, 8], center: [3, 3, 10, 2], pivot: [8, 8], color: "#0080ff", data: "ui" })
  creates the slice or changes the given fields. center (the 9-patch middle) and pivot are relative to bounds; center
  must fit inside bounds. null clears center, pivot, color or data. rename: "new name"; remove: true deletes it.
  s.slices() lists them; center, pivot, color and data appear only when set. A slice has one key (frame 0):
  per-frame slice keys are not supported. Names are free text ("a|b, c" works); with duplicate names the first wins.
  Order is Aseprite's: a new slice comes first until the file is saved and reopened.
  resize() moves slices with the art. Needs extension 0.4.0.
- The GIF loops, keeps each frame's duration (rounded to 10 ms, at least 20 ms) and has one transparent colour:
  alpha below 128 becomes transparent. More than 255 colours is an error; use fewer colours or the sheet only.
- const ref = await image("ref.png") loads a PNG from the sprites folder or an absolute path (8-bit, not
  interlaced). ref.width, ref.height; ref.colors(16) lists its most common colours as hex, for a palette.
- ref.read({ rect, palette }) returns palette + rows like cel.read. ref.downscale(4) returns a new image at
  1/4 size, each 4x4 block becoming its most common colour: use it on art drawn at 4x or 6x.
- c.copy(ref, { rect: [0, 0, 16, 16], x: 8, y: 8 }) pastes the image, or a rect of it, into a cel ({ image: ref.image }
  also works). The same goes for cels: c.copy(otherCel) or c.copy({ layer: "body", frame: 2 }) copies another cel
  (add sprite: id for another open sprite).`,
  files: `Files
- sprite({ open: "/abs/path.aseprite" }) opens a file; sprite({ new: [32, 32] }) creates a sprite.
  sprite({ id }) or sprite({ name }) picks an open sprite; sprites() lists them.
- A bare name such as "slime" or "slime.png" means the sprites folder (default ~/Pictures/aseprite-mcp).
  Other paths must be absolute (or start with ~) and inside the folders the user allowed.
- await s.save("slime") saves a new sprite there; await s.save() saves to the sprite's own file again.
  Pending edits are committed first. save("slime.png") writes one PNG per frame; s.export() writes a
  sprite sheet, its JSON and a GIF (see help("export")).
- Lost or unsaved work: the daemon keeps automatic backup copies after each commit.
- Keep sprites small: 16x16 to 64x64 is typical pixel art.`,
  layers: `Layers, groups and blend modes
- s.layers() lists paths bottom to top; a group follows its children: ["body/leg", "body/arm", "body", "bg"].
- s.layer(name) takes a path: "arm" is a top-level layer, "body/arm" is inside body. It makes the layer when
  that path is new, even if "body/arm" exists. s.layer("body", { group: true }) makes a group;
  s.layer("body/arm") or s.layer("arm", { parent: "body" }) makes a layer on top inside it, and running the
  same call again finds that layer.
- Reads and drawing (s.cel, s.cels) also take a bare name for a layer inside a group when no top-level layer has
  it and exactly one layer does: s.cel("arm") is "body/arm". When several match, the call fails and lists the paths.
- Move a layer (or a whole group) into a group with { parent: "body" }, to the top level with { parent: null }, and
  under another layer with { below: "body/leg" }, which also moves it into that layer's group. The cels move with it.
  A layer already in that place stays put and nothing is staged.
- Groups have no cels: draw on the layers inside them. visible and rename work on a group; opacity does not,
  because Aseprite groups have none. In view() and export() each layer inside a group blends straight onto the
  layers below the group; a hidden group hides everything in it.
- s.layer("shade", { blend: "multiply", opacity: 160 }) sets how the layer mixes with the layers under it.
  Modes: normal, multiply, screen, overlay, darken, lighten, color_dodge, color_burn, hard_light, soft_light,
  difference, exclusion, hue, saturation, color, luminosity, addition, subtract, divide.
- Shading layer: paint one flat colour on a multiply layer to darken what is under it; screen or addition lightens.
  The base colours stay unchanged on their own layer, so you can change the shading later.
- view() and export() draw each mode with Aseprite's own formulas, so they show what Aseprite shows.
- { remove: true } removes a layer or an empty group. A group with layers inside needs
  { remove: true, recursive: true }, which removes everything in it; or move the layers out first.
- blend, groups, moves and frame(i, { insert, remove, moveTo }) need Aseprite extension 0.4.0.`,
  lib: `Saved helper code (lib / use)
- await lib("style", code) saves code as a library (a-z, 0-9, _ and -, at most 40 characters). The code is parsed
  first; a syntax error names the line and nothing is saved. lib("style") returns the source; lib() lists the names.
- A program starts with use("style") statements, one per library, at the top level with a string literal. Before the
  program runs, those libraries are put in front of it, so the functions and consts they declare are in scope.
  use(name) inside a function or with a variable fails. A library saved in this program is usable from the next one.
- A library may use("base") other libraries. Each library loads once, dependencies first; a cycle or a missing
  library fails before anything runs.
- Write libraries as function declarations and consts: function blob(c, x, y) { ... }. Pass cels in as arguments.
  A library cannot return at the top level. Do not declare a name in the program that a library already declares.
- Error lines point at the program, or name the library and its line: at paint (<library 'style'>:8:10).
- Libraries are files in ~/.config/aseprite-mcp/lib (ASEPRITE_MCP_LIB_DIR). Saving again replaces the file.`,
  lint: `Lint
- s.lint() checks every drawable layer and frame for common accidents and returns
  { total, counts, issues }: at most 50 issues, warnings first; total and counts (per check) are before the cap.
  Each issue is { check, severity, layer, frame, at: [x, y], count, message }; sprite-wide checks have layer,
  frame and at null.
- Narrow it: s.lint({ layer: "body", frame: 0, checks: ["stray", "semi-alpha"] }). layer is a path, or a bare
  name that one layer has ("arm" for "body/arm"); groups are skipped.
- Checks (default on unless noted):
  stray: a pixel with no other pixel among its 8 neighbours (a lone dot; diagonal lines are fine).
  semi-alpha: alpha between 0 and 255, one issue per colour; pixel art uses fully opaque or clear pixels.
  off-palette: colours not in palette (an object like map's or an array of colours), one issue per colour,
    most pixels first. Runs only when you pass palette.
  orphan (off by default): a colour used by exactly one pixel in the cel; often a misclick, sometimes a highlight.
  colors (info): more than maxColors (default 32) distinct colours on one cel.
  durations (info): every frame of an animation has the same duration.
  untagged (info): frames of an animation that are in no tag.
- Fix, then run lint again; return only the issues you need, not the whole result, when it is long.`,
  maps: `Pixel maps (map / read)
- A palette maps one-character keys to colours; each row string is one line of pixels, left to right.
  c.map({ k: "#1a1c2c", r: "#b13e53", w: "#f4f4f4" }, ["..kk..", ".krrk.", "krwrrk"], { x: 4, y: 2 })
- "." and space leave the pixel unchanged. Map a key to "#00000000" to erase. Rows may differ in length.
- c.map, r.map and r.patch also accept [xOffset,...parts] rows. Each part is a literal string or
  [key,count] with one character and a positive integer. [5,"k",["a",6],"k"] means ".....kaaaaaak".
  Offsets add to options.x before flipping. A compact row can span at most 4096 pixels.
  r.read({rect:[0,0,8,8]}); r.patch({3:[5,["a",6]],4:[4,"a.a"]}) reuses keys from that Region's read.
  Keys such as digits or "*" keep their literal meanings. A repeat of "." or space also skips pixels.
- flip: "h" mirrors each row, "v" reverses the row order, "hv" both. Use it for symmetric parts.
- Repeated parts: keep their rows in a const and map them at several x/y offsets (or flip them).
- read({ rect, palette }) returns the same format. Pass your palette so known colours keep their keys;
  new colours get fresh keys. Edit the rows in JS and map them back: read -> change -> map is lossless.
- When a Cel, Image or Region read runs out of keys (91 by default), use the returned tiles instead
  of the empty rows. Each tile has its own rect, palette and rows. See help("space") for pagination.
- Big generated art: compute the rows in the program instead of writing them out by hand.
- Palette: pick 4-16 colours first: a dark outline, 2-3 shades per material, 1 highlight.
  ramp("#b13e53", "rstu") gives hue-shifted shades, dark to light (cool shadows, warm lights).
  palette("hero", P) saves a palette by name; await palette("hero") loads it in a later program.
- Clipping: pixels that map, px, line, rect, ellipse, copy, shift or outline put outside the canvas are dropped. The
  result's warnings list each call once with its cel and count, for example
  map on "body"@0 dropped 12 pixels outside the 48x48 canvas. Move the art, or make room with resize.
- s.resize(64, 64) changes the canvas size, not the art's scale. Art moves by { x, y }; the default keeps it at the
  bottom centre, so a figure standing on a baseline stays on it. resize returns the handle with the new width and
  height; the old handle keeps the old numbers. Pixels outside a smaller canvas are dropped. It commits in the same
  single undo step as your other edits, and needs extension 0.2.0.
- c.bounds() is [x, y, w, h] of the non-transparent pixels, or null for an empty cel: use it to align or centre art.
- copy(from, { rect, x, y, flip, rotate, scale }): the rect is cut from the source first, then flipped, then rotated
  clockwise (90, 180 or 270), then scaled up by a whole number (nearest neighbour, no new colours). (x, y) is the
  top-left of the result; it defaults to the rect's top-left. Rotating by 90 or 270 swaps width and height, so a
  [0, 0, 4, 2] rect rotated 90 and scaled 2 covers 4x8 pixels. A falsy flip, rotate or scale is "not set", so
  { flip: mirrored && "h" } works.
- c.dither(rect, colorA, colorB, { ratio: 0.25 }) fills the rect with an ordered mix: ratio is the share of colorB
  (0 = all A, 1 = all B, default 0.5). gradient: "h" ramps A to B left to right, "v" top to bottom; the first column (or row)
  is all A and the last all B (pass ratio or gradient, not both). pattern: "bayer4" (default), "bayer2", "bayer8" (more steps) or "checker" (50/50 only).
  The pattern follows canvas x and y, so two dithered rects side by side tile without a seam. "#00000000" as a
  colour dithers to transparency. Returns pixels changed.`,
  masks: `Region masks and reusable parts
const r = (await sprite()).cel("trim").region([8,6,64,40])
r.select({wand:[10,20], tolerance:6})
r.select({rect:[0,0,64,4]}, "subtract")
await r.inspect({mask:true})
await part("cuff",r.extract({trim:true}))
await part("cuff-mask",r.mask())
- Coordinates are local. r.select(spec, mode) returns the selected pixel count. Modes: "replace" (default),
  "add", "subtract", "intersect". r.deselect() removes the mask, so all pixels are editable. r.invert()
  swaps selected and protected pixels. r.grow(n=1) and r.shrink(n=1) use four neighbours per step.
- Pass one selector per call. {rect:[x,y,w,h]}, {polygon:[[x,y],...]} (3-256 points, boundary included),
  {opaque:true} for all nontransparent pixels, {alpha:[min,max]} inclusive 0..255, {connected:[x,y]} for a
  four-connected nontransparent component. {colors:["#fff","#ddd"]} matches across the region, {wand:[x,y]}
  matches a four-connected area of the seed colour. Both accept tolerance 0..255 per RGBA channel.
- r.components({rect?,minPixels?,limit?}) and img.components(...) list connected artwork by descending size.
  Returns {total,items:[{bounds,seed,pixels}]}, default limit 32, max 256. Use seed with connected or bounds
  with paste's rect. r.bounds() returns the bounds of selected visible pixels, or null.
- Paint is clipped to the mask. Geometry moves only selected art and refuses visible pixels leaving the mask.
  Include movement space. Growing can pick up nearby artwork, so subtract protected shapes and inspect first.
- r.extract() returns an Image of selected artwork with transparent padding. {trim:true} removes padding.
  r.paste(img,{x?,y?,rect?,flip?}) skips transparency. r.mask() gives a full-size white-on-transparent Image.
  Reuse via r.select({mask:img}) on a same-size region. Mask and part images are snapshots.
- await part() lists names. await part("cuff") loads an Image. await part("cuff",img) immediately writes
  part-cuff.png in the allowed sprites folder, replacing any prior copy independently of apply/undo.
  Names use 1-60 lowercase letters, digits, underscores or hyphens. For reusable functions see help("lib").`,
  motion: `Linked motion across separate layers
s.anchor("shoulder",[14,12]) // sprite coordinates. Pass no point to read, null to remove.
s.transformGroup(["arm","sleeve"],{frame:0,pivot:"shoulder",rotate:-12})
s.setFrames(7)
s.tween({layers:["arm","sleeve"], pivot:"shoulder",easing:"easeInOut",
  keyframes:[{frame:0},{frame:3,dx:1,rotate:9},{frame:6}]})
return s.motionCheck({loop:true,fixed:["head"],joints:[["arm","sleeve"]]})
- Anchors persist as 1x1 @anchor/name slices and participate in slice exports and undo.
  transformGroup takes full pixel layer paths and Region transform options in sprite coordinates.
  A pivot may be a point or an anchor name. Default canvas center. Linked target cels are refused.
- tween overwrites the specified layers on existing frames from the first through last key inclusive.
  Each pose samples source (defaults to first output frame) once. Set frames:[first,last] to restrict
  output within keys. Each key has absolute frame, dx/dy/rotate (default 0), scale (1 or [sx,sy]).
  Linear or easeInOut interpolation. Only translation rounds to whole pixels before rasterization.
- motionCheck({frames,layers,fixed,joints,loop,maxLoopPixels,maxStep,maxPixelDelta}) reports up to
  100 suggestions. Defaults: all frames and pixel layers. Flags new colors since the first frame,
  centroid jumps over 4px, pixel-count changes over max(2,20%), movement in fixed layers and
  detached layer pairs (no 8-neighbor contact). loop checks first/last differences, maxLoopPixels=0.`,
  paint: `Region drawing in local coordinates
r.path([["M",2,5],["Q",8,1,12,6],["L",6,10],["Z"]],{color:"#233",fill:"#baa"})
- M moves, L lines, Q control + end, C two controls + end, Z closes. Place all points and the square
  brush inside the region. width defaults to 1. pixelPerfect:false keeps staircase corners on curves.
  fill:true uses the stroke color. Each filled subpath closes independently.
- r.stroke([[3,4],[9,8],[16,6]],{widths:[5,4,2],bands:[["#fec",3],["#954",1]]})
  Accepts a polyline or one M/L/Q/C/Z path. Widths (1..64) interpolate at equal fractions of arc length.
  Use color:"#abc" or up to 32 [color,positiveWeight] bands. On a rightward path they run top to bottom.
  Round joins, nearest segment at crossings. The brush clips to the Region and mask. Keep points inside.
- const brush=ref.sampleStroke([[5,9],[17,9]],{samples:5}) // Region or Image, polyline or path
  Use a centerline inside a single part on transparent surroundings. Mask out touching ink on Regions.
  Samples (2..64) are equally spaced by length. Each normal stops at transparency, mask, bounds or
  radius (1..32 px per side, default 32). Transparent centers throw. Check clipped for bounds/radius.
  Returns editable widths and sections:[{at,center,bands,clipped}]. Band weights are thickness shares.
  r.stroke(newPath,brush) interpolates boundaries for matching color sequences. A different sequence
  switches at the midpoint. Keep direction consistent. Small details and tight bends need review.
- r.stroke(newPath,{...brush,segments:[{from:0.7,to:0.85,bands:[["#ffd",2],["#941",1]]}]})
  Up to 64 ordered, disjoint intervals override color, bands or sections on the same stroke. Each takes
  a color or bands. Fractions of arc length include from and exclude to, except 1 includes the end cap.
  Gaps use the base paint. Check await r.inspect({compare:true}) before applying.
- r.fit({from:["shoulder",[10,8]],to:["shoulder",[12,9]]}) maps two distinct points onto two others.
  Use local integer points or existing sprite anchor names within the Region. Returns pivot, translate,
  rotate, scale and pixels. One nearest-neighbor pass. A move outside the Region or mask throws.
- r.stamp(image,{points:[[1,2],[6,2]]}) or {path:commands,spacing:4,offset:[0,0]} repeats a transparent
  cutout. Spacing counts traced pixels. r.mirror({axis:"x",at:7.5,from:"low"}) copies left to right,
  including transparency. Use y for rows, high for reverse. Destination pixels respect the mask.
- r.contour({side:"bottom",simplify:1}) returns runs of local points, split at empty columns. Other
  sides top, left, right. simplify is in pixels. r.adjustContour({side:"bottom",offsets:[[0,0],[8,2]]})
  stretches each column to its new edge. Use [y,dx] on left/right. Positive moves right or down.
- r.smoothContour({side:"right",strength:0.75,maxShift:1}) reduces reversals along an outer edge.
  strength 0..1, maxShift 0..8 pixels. Leaves monotone slopes and run endpoints, skips thin rows,
  reuses edge and fill colors. The mask limits writes. Inspect intentional spikes before apply().
- r.transform({pivot:[5,6],rotate:15,scale:[1,1.1],flip:"h",shear:[0,0],translate:[1,0]})
  flips, scales, shears, rotates clockwise in degrees around the pivot (default Region center), then
  translates. Nearest-neighbor sampling. Leave space and inspect details after scaling or rotating.
- r.paletteGroups({bins:12,limit:128}) groups common colors by hue, neutrals separately, dark to light.
  r.remapRamp({from:["#222","#ddd"],to:["#238","#fea"],tolerance:0.05,preserveLightness:false})
  projects nearby colors onto the source ramp in OKLab, then samples the target at the same position.
- r.shade({light:[-1,-1],steps:4,strength:0.16}) adds stepped lightness across visible bounds.
  Supply colors:[dark,...,light] to use a fixed ramp. r.innerOutline(["#234","#789"]) paints successive
  inner bands. r.rim(["#ffe"],[-1,-1]) lights edges facing a direction (sign per axis).
  r.texture({colors:["#abc"],density:0.2,seed:1}) scatters deterministic flecks. These color operations
  retain pixel alpha. Masks restrict destinations. The Region boundary counts as an edge.`,
  palette: `Sprite palette, colour mode and quantize
- s.palette() returns the sprite's palette as "#rrggbbaa", index 0 first. It is not the same as palette(name),
  which loads and saves named palettes in your workspace.
- await s.setPalette(colors) replaces the palette (1-256 colours). To change one entry, edit the list:
  const p = s.palette(); p[3] = "#b13e53"; await s.setPalette(p). A saved palette: Object.values(await palette("hero")).
- Indexed sprites store a palette index per pixel, so a palette change changes how every cel looks. By default
  pixels keep their index and take the new colour. { remap: true } keeps their look instead: each pixel moves to
  the entry with its old colour (the nearest one if it is gone). Use remap to reorder or sort a palette.
  Without remap, setPalette refuses a palette shorter than the highest index the pixels use, because those
  pixels would turn transparent; the error names that index. Pass more colours, or { remap: true }.
- await s.setPalette({ from: "art", max: 16 }) builds a palette from the art with Aseprite's colour quantization.
  It needs an RGB sprite; the pixels do not change.
- const ix = await s.setColorMode("indexed", { dither: "none" }) converts with Aseprite's own colour mode change:
  each pixel becomes the nearest palette entry, so set the palette first. dither: "ordered" or "error" dithers.
  "gray" and "rgb" work the same way. Use the returned handle: it has the new colorMode.
- setPalette and setColorMode act at once: pending edits commit first, the change is its own undo step, and
  later edits go into the usual program commit. They need extension 0.4.0.
- s.quantize(colors) snaps every visible pixel to the nearest colour by OKLab distance, on all layers and
  frames; { layer: "body" } limits it to one layer or group. colors is a list or a palette from palette(name).
  It returns { pixels, cels, offColors, off }: off lists up to 32 colours that were not in the palette, most
  pixels first, each with the colour it became. { dry: true } only reports. quantize edits the draft like any
  drawing call. To lock art to a palette: quantize, then setPalette, then setColorMode("indexed").
- quantize changes colour only: each pixel keeps its alpha, and transparent pixels stay as they are. If any
  palette entry is semi-transparent, alpha counts in the match and pixels take the entry's alpha.
- On a gray sprite, quantize first turns each palette colour into the gray Aseprite would store, and off
  reports those grays.`,
  region: `Region: edit a local copy of one cel without sending pixel rows
const r = (await sprite()).cel("skirt").region([8, 6, 64, 40])
r.reshape({left: [[0,0],[39,-8]], right: [[0,0],[39,8]]})
await r.inspect({compare:true, scale:4})
return r.apply()
- c.region([x,y,w,h]) snapshots part of a cel. c.region("selection",padding) starts with the artist's
  actual mask including holes (0.5.0). Padding is initially protected. Other Rect APIs use bounds only.
  r.x and r.y are its sprite origin. Inside r use local coordinates from (0,0) to (r.width-1,r.height-1).
  Leave transparent margins for expansion. Isolate one part: all visible runs on each row share one span.
- r.reshape({left?, right?, span?}) offsets the left and right bounds of the visible art at each row.
  Default span "bounds" keeps a shared width so narrow tips stay narrow. Use "row" to move each row's own edges.
  Each list holds [localRow, dx] pairs in strictly increasing rows. Positive moves right. Integer offsets
  interpolate linearly and hold at both ends. An omitted side stays fixed. Blank rows stay blank.
  Nearest-neighbour sampling preserves the palette. Narrowing can lose fine details.
- r.shiftRows([[0,0],[12,3]]) moves both edges equally. r.shift(dx,dy) moves the whole region's content.
  Moves that clip visible pixels or cross edges fail. Use a larger rectangle or smaller offsets.
- r.deform({anchors:[{from:[5,2],to:[5,2]},{from:[7,9],to:[9,8]}],radius:12}) pins the first point
  and moves the second. Use 1-64 distinct source and target points. The optional radius fades in pixels.
  Use small displacements and inspect thin edges. Large moves can fold details or duplicate pixels.
- r.select({polygon:[[3,1],[12,1],[6,14]]}) restricts edits. See help("masks") for wand, components,
  expansion, extraction, paste and saving parts for later. r.clear(rect?) erases inside the active mask.
- r.px(points), r.map(palette, rows, {x,y,flip}), r.recolor(mapping, {rect}), r.outline(color?, options)
  use local coordinates. For details, r.read({rect, palette}) returns just that patch as palette + rows.
  Dot and space in map skip pixels. Map a key to "#00000000" to erase. See help("maps").
- await r.inspect({scale, background, grid, rulers}) renders this cel alone with local rulers if enabled.
  compare:true places the original on the left and edit on the right. Add diff:true or issues:true for
  review panels and counts. See help("review") for comparing frames, check(), repair() and diff().
- r.pick(x,y) returns a hex colour. await r.inspect({rect:[2,3,8,4],rows:true}) includes a small read()
  with the picture. Set composite:true to read the composite. Overflow returns tiles and rowError.
  r.patch({3:"a.b",6:"aa"},{x:2})
  uses local row numbers and the last read palette. For per-row offsets and runs, use
  r.patch({3:[4,"a.b"],6:[2,["a",8]]}) as in help("maps"). Supply {palette:{e:"#00000000"}} to add an eraser.
- r.apply() stages changed pixels only and returns the count. Conflicting draft edits throw. Apply before
  structural changes. Use s.view() after apply for the composite. Omit apply for a preview-only run.
  Region handles last one program. Save r.draft("name") to resume later. See help("drafts") for variants
  and help("paint") for curves, contours and color.`,
  review: `Region review and repairs
- r.diff() returns {pixels,added,erased,recolored,bounds,outside}. The reference is the original snapshot
  or last apply. Use {frame:0,layer:"body"} for a different cel in the same sprite, or {composite:true,frame:0}
  to compare the pending composite against a draft frame. outside counts changes beyond the current mask.
- await r.inspect({compare:true,diff:true,mask:true,issues:true}) returns a single PNG and the requested
  reports. Panel order: optional reference, edited image, optional diff (mint added, pink erased, amber
  recolored, purple outside mask), optional white mask, optional issue markers (pink fixable, orange review).
  rect crops the pictures and requested text rows. Reports cover the whole Region. Use composite:true to
  preview in context without applying. frame and layer select the reference only. Pass checks in issues.
- r.check({checks?,palette?,at?,composite?}) returns {total,counts,fixable,fixed,issues} with up to 50
  {check,at,color?} entries. at:[[x,y],...] restricts locations. A mask restricts centres, not neighbours.
  Checks are single-pixel hole, horizontal or vertical gap with matching neighbours, stray (isolated dot),
  double (thin 2x2 same-colour stroke), semi-alpha and off-palette (supply palette). These are suggestions.
- r.repair({checks:["hole","gap"],dry:true}) counts candidates. Omit dry to edit. Only hole, gap and stray
  are repairable. A hole needs at least three matching sides. Stray erases isolated pixels, including glints.
  Prefer specific locations, e.g. r.repair({checks:["hole"],at:[[12,6]]}). Composite checks never repair.
  Confirm the result with inspect and stage it with r.apply().`,
  sketch: `Sketch: carry a pixel-art-draft into a Sprite
const p=await sketch("pose.json") // or inline {size:[64,64],draw:[["line","#345",[5,2],[3,4],[18,24]]]}
const s=await sprite({new:p.size}) // or open a same-size existing Sprite
p.apply(s.id,{layers:["coat","arm"]}) // choose names from p.layers, in any order
const {path,widths}=p.paths.arm[0] // first line or q, in canvas coordinates
const r=s.cel("arm").region([0,0,...p.size])
r.stroke(path,{widths,color:"#b54"})
r.apply()
await s.view({scale:3})
- Read a .json up to 1 MiB in allowed folders. No edits until apply. No background, reference file or guide:true layer is loaded into the Sprite. Use an explicit allowlist for older helper layers.
- p.points resolves named joints, p.palette contains hex colors. p.paths[layer] follows draw order. Lines and curves have path commands and widths, fills have a closed path, ovals have center, rx, ry and angle. Region stroke requires in-bounds controls and widths up to 64. Its brush can differ from sketch pixels.
- apply requires layers and adds new top-level layers in source order. Optional frame (default 0), prefix and below (existing top-level name). Existing names fail. Normal program undo and color-mode rules apply. Use RGB for exact colors.
- p.image(name) returns an isolated transparent Image for cel.copy or part. Reopen the JSON in a later call to reuse geometry. s.anchor(name,p.points[name]) persists a chosen joint as a slice.`,
  space: `Structure and coordinates
const s=await sprite(), a=await s.analyze({preview:true,colors:true,components:true})
const arm=a.region(1,8) // 1-based id and 8px margin, clipped to sprite
- a.layers (bottom first, no groups) includes id, path, shown (including ancestors), visible pixel bounds,
  pixels, rounded box center and centroid. Optional top 12 colors and largest 8 components. Options frame,
  layers:[paths], preview (numbered boxes on visible layers), background, scale. IDs apply only to that analysis.
  covered counts pixels behind fully opaque normal layers, even if those layers are filtered out of the list.
- s.probe([x,y],frame) returns composite color and top-first layers under a point. A rect counts pixels instead.
  Includes hidden layers flagged shown:false. s.cel(path).region("bounds",padding) fits visible art.
- const m=await s.readComposite([10,12,8,6],{trace:[[12,13]],scale:6})
  Returns view, sprite rect, palette, rows (trailing dots omitted), layers and numeric owners per pixel.
  0 is empty. Other IDs index layers by id, topmost shown ink even when translucent. Colors are blended.
  trace takes up to 64 sprite points for raw top-first hits, including hidden and covered ink.
  Options palette, background, rulers, preview:false. Over 1536 pixels or too many colors puts rows,
  palette and owners on each tile. Use offset/limit below. The view always spans the requested rect.
- s.contacts([["hand","staff"],["sleeve",arm]]) reports kind (empty, separate, diagonal, edge, overlap),
  sprite points from/to, Euclidean center distance, overlap count and bounds. Use full paths for
  unmasked layer pixels or pass Regions for their selected draft ink. At most 64 pairs per call.
- s.alignedDiff({frame:0},{frame:1,rect:[8,6,12,8],shift:[6,0]}) compares a reference rect to its
  translated target. Both must fit. Use an Image, Region (local pixels), Cel, Sprite (frame 0) or
  {sprite:id,frame,layer,variant}. Omit layer on either side for a composite. Returns pixels, target,
  bounds and changes with from,to,before,after. Page with offset:next and limit (default 64, max 512).
  All three methods accept {frame,variant} for an unapplied multi-layer variant and make no edits.
- r.at("topLeft"|"top"|"topRight"|"left"|"center"|"right"|"bottomLeft"|"bottom"|"bottomRight") returns
  a local pixel on selected artwork bounds. r.center(), rightCenter(), toLocal([x,y]), toGlobal([x,y]).
  r.overlap(other) counts overlapping visible pixels and returns sprite bounds. r.nearestPoint(other)
  gives sprite-space from,to,distance or null. r.align(other,side,targetSide=side,[dx,dy]) moves selected
  art, matching one axis for equal edges. Include room to move. Pass Regions from the same sprite.
- r.smartRead({focus:"changes",padding:2}) crops changes including erasures. Default focus "art" uses
  selected bounds. "all" or an explicit rect reads a rectangle. Image.smartRead supports art/all.
  Each Region tile has local rect, spriteRect, palette and rows. Modify rows then r.putTile(tile) to paint
  non-dot pixels. For erasures use clear or a transparent key. Repeat with offset:next until next is null.
  Pages default to 8 tiles, limit 1..12.`,
  view: `View aids (grid, rulers, onion skin)
- grid: true draws a 1-px line on every pixel boundary and a stronger line every 8 sprite pixels; grid: 16 sets
  that step. Lines darken light pixels and lighten dark ones, so they read on the checkerboard and on a dark
  background. The grid needs scale 4 or more; at smaller scales it is skipped without an error.
- rulers: true adds a top and a left margin with a tick on each pixel boundary (scale 4 and up) and labelled
  ticks in sprite coordinates. With rect the labels start at the rect's x and y, so s.view({ rect: [8, 8, 16, 16],
  rulers: true, grid: true }) reads like the sprite. Labels thin out at small scales so they do not overlap.
  The returned width and height include the margins.
- onion: 2 (or [before, after], e.g. [1, 0]) draws neighbouring frames as faded ghosts under the frame: earlier
  frames tinted red, later frames blue. The nearest ghost is at half opacity and each further one at half the
  one before. Ghosts stop at frame 0 and the last frame; they do not wrap and do not follow tags.
- frame: "all" (the filmstrip) keeps the grid but ignores rulers and onion. critique: true ignores all three.`,
};

// Most useful first; the agent reads this list in order.
const TOPIC_ORDER: readonly HelpTopic[] = [
  "maps",
  "motion",
  "drafts",
  "paint",
  "sketch",
  "space",
  "region",
  "masks",
  "review",
  "animation",
  "layers",
  "critique",
  "lint",
  "view",
  "conflicts",
  "files",
  "export",
  "lib",
  "palette",
];

const isTopic = (key: string): key is HelpTopic => Object.hasOwn(TOPICS, key);

/** help() lists the topics; help(topic) returns its text. */
export const help = (topic?: unknown): string => {
  if (topic === undefined || topic === null || topic === "") {
    return `Topics: ${TOPIC_ORDER.join(", ")}. Call help("maps") etc.`;
  }
  const key = String(topic).toLowerCase();
  if (!isTopic(key)) {
    throw new Error(
      `No help topic '${String(topic)}'. Topics: ${TOPIC_ORDER.join(", ")}.`
    );
  }
  return TOPICS[key];
};
