<p align="center"><img src="assets/banner@4x.gif" alt="Aseprite MCP banner: a brain-in-a-jar wizard robot hovers on rocket jets and casts a spell with a pencil wand at a biting floppy disk, a UFO abducting a cow, a worried planet, a three-eyed jellyfish, a tentacled eyeball and a duck astronaut, while a moon snores and the title glitches" width="960"></p>

# <img src="assets/icon@4x.png" alt="" width="48" height="48" align="top"> Aseprite MCP

Aseprite MCP lets an AI agent draw pixel art live in [Aseprite](https://www.aseprite.org/). The agent writes one JavaScript program per step ("code mode"). Use `execute` to draw. Local clients can also search offline art libraries with `reference`.

## Why it is fast

- One program is one round trip and one undo step, however many pixels it changes.
- Pixel work runs natively. Methods such as `map`, `rect`, `fill` and `shift` change many pixels per call.
- The tool description is under about 1,000 tokens. The agent reads longer guidance on demand with `help(topic)`.

Measured on an Apple Silicon Mac with Aseprite 1.3.18: a program that draws a 48×48 sprite, builds a 12-frame animation and renders a critique view takes about 80 ms on Node and about 55 ms on Bun, from request to result.

## Install

Drawing requires Aseprite and Node.js 24 or later (it runs the TypeScript sources directly). [Bun](https://bun.sh/) also runs the daemon, about 30% faster. The tests need Node.

1. Clone the repository and build the extension.

   ```sh
   git clone https://github.com/yuxuanmian/aseprite-mcp.git
   cd aseprite-mcp
   npm install
   npm run build
   ```

2. Use the bundled **0.5.0** extension (protocol 4). In Aseprite, open **Preferences > Extensions**, choose **Add Extension**, and select `dist/aseprite-mcp.aseprite-extension`.
3. Restart Aseprite.
4. Print the pairing token.

   ```sh
   node bin/aseprite-mcp.ts token
   ```

5. In Aseprite, choose **File > Aseprite MCP...**, paste the token, and select **Connect**.

To make a new token, run `node bin/aseprite-mcp.ts token --new`, then paste it in the dialog again.

## Agent skills

[Pixel Art](skills/pixel-art/SKILL.md) routes an edit through reference lookup, pose drafting and Aseprite review as needed. [Pixel Art Reference](skills/pixel-art-reference/SKILL.md) supports quick searches and evidence-backed labels. Copy each skill directory you need to `~/.codex/skills/` without replacing existing installations.

[Pixel Art Draft](skills/pixel-art-draft/SKILL.md) renders static PNGs offline. Start with a few strokes, continue a partial drawing or edit a Sprite directly. Use the same [JSON](skills/pixel-art-draft/references/format.md) in `execute` to keep selected layers, joints and paths.

The complete skill lives in `skills/pixel-art-draft/`. To install it in Codex, copy that directory into your skills directory (by default `~/.codex/skills/`). Keep artwork and generated drafts outside the skill. The renderer runs with Node.js alone. Try it from the repository root with a fresh filename in a writable directory.

```sh
node skills/pixel-art-draft/scripts/render.mjs --example pose.json
node skills/pixel-art-draft/scripts/render.mjs pose.json --set tip=163,45
```

For example, copy [seat.json](skills/pixel-art-draft/assets/seat.json) to a fresh path in your sprites folder. Use this program in `execute` to keep selected art and refine the sleeve. You can also use a same-size working copy by ID. Incoming names must be new. The edits commit together with normal undo and conflict handling.

```js
const p = await sketch("seat.json");
const s = await sprite({ new: p.size });
p.apply(s.id, { layers: ["seat", "far", "leg", "coat", "face", "arm"] });
const a = p.paths.arm[1];
const r = s.cel("arm").region([0, 0, ...p.size]);
r.stroke(a.path, {
  widths: [10, 8],
  bands: [
    ["#127385", 2],
    [a.color, 5],
    ["#61c5bc", 2],
  ],
});
r.apply();
await s.view({ scale: 3 });
```

## Offline art references

Use Node 24+ and the local MCP `reference` tool with Aseprite closed or open. Start with `{"op":"overview"}`. Put authorized source files in the `references` subdirectory of the sprites folder, or configure read-only libraries in `~/.config/aseprite-mcp/references.json`. For a small folder, try these arguments in separate calls.

```json
{"op":"scan","library":"default","limit":3}
{"op":"find","limit":3,"options":{"preview":true}}
```

Use `{"op":"help"}` for filters and annotations. [Configuration, limits and examples](docs/reference.zh-CN.md) cover project isolation, frame coordinates and the 512 MiB default cache. Only loopback clients have this tool. Remote and tailnet clients keep `execute` alone.

## Run

Start the shared daemon:

```sh
node bin/aseprite-mcp.ts serve   # or: bun bin/aseprite-mcp.ts serve
```

The daemon serves MCP at `http://127.0.0.1:9124/mcp`. Aseprite connects to it on `ws://127.0.0.1:9123`.

Connect a client in one of two ways:

- **Executor:** use Quick Add with the URL `http://127.0.0.1:9124/mcp`.
- **Any stdio client:** set the command to `node /path/to/aseprite-mcp/bin/aseprite-mcp.ts`. It starts the daemon if none runs.

By default, a view is returned as a file path. Use `http://127.0.0.1:9124/mcp?images=inline` to also get image blocks in the result.

Other commands:

| Command | Action |
| --- | --- |
| `node bin/aseprite-mcp.ts status` | Show whether the daemon runs and Aseprite is connected. |
| `node bin/aseprite-mcp.ts stop` | Stop the daemon. |
| `node bin/aseprite-mcp.ts token [--new]` | Print or rotate the Aseprite pairing token. |
| `node bin/aseprite-mcp.ts token --remote [--new]` | Print or rotate the remote HTTP bearer token. |

### Use it from other machines over Tailscale

If your machines share a [Tailscale](https://tailscale.com) tailnet, agents on any of them can connect to the daemon with one URL.

1. On the machine that runs Aseprite, start the daemon with `--tailscale`:

   ```sh
   node bin/aseprite-mcp.ts serve --tailscale
   ```

   The daemon runs `tailscale serve --bg --https=9124 http://127.0.0.1:9124` and logs the URL, such as `https://machine.example-tailnet.ts.net:9124/mcp`. The daemon itself still listens on `127.0.0.1` only.

2. On the other machine, add that URL to the MCP client as an HTTP server.

By default, only the Tailscale user who owns the machine can connect. To allow other users, set `ASEPRITE_MCP_TAILNET_USERS` to a comma-separated list of logins, such as `alice@example.com,bob@example.com`. The daemon compares each login with the `Tailscale-User-Login` header that `tailscale serve` adds, and refuses all other requests, including requests without that header.

If Serve is not yet enabled for your tailnet, `tailscale serve` prints a link to enable it. Open the link, then start the daemon again. The daemon stops with an error if `tailscale serve` does not finish within 30 seconds.

Tailnet callers differ from local callers in two ways:

- Each result includes view images as image blocks, because the caller cannot read file paths on this machine.
- A tailnet caller cannot stop the daemon.

To stop serving the daemon to the tailnet, run `tailscale serve --https=9124 off`.

If you run `tailscale serve` yourself, start the daemon with plain `serve` and set both `ASEPRITE_MCP_TAILNET_HOST` and `ASEPRITE_MCP_TAILNET_USERS`. `ASEPRITE_MCP_TAILNET_HOST` is the `Host` header the proxy forwards, such as `machine.example-tailnet.ts.net:9124`.

### Use it from other machines without Tailscale Serve

On a LAN, WireGuard, Tailscale without Serve, or behind your own TLS reverse proxy, start the daemon with `--remote`:

```sh
node bin/aseprite-mcp.ts serve --remote
```

The daemon binds HTTP to `0.0.0.0` (or `ASEPRITE_MCP_HTTP_HOST`), prints this machine's reachable Tailscale and LAN URLs, and requires `Authorization: Bearer <token>` from remote callers. Print or rotate the remote bearer token with:

```sh
node bin/aseprite-mcp.ts token --remote
node bin/aseprite-mcp.ts token --remote --new
```

The remote bearer token is separate from the Aseprite pairing token and lives in `~/.config/aseprite-mcp/remote-token` (or `ASEPRITE_MCP_REMOTE_TOKEN`). Remote bearer callers get inline view images and cannot stop the daemon, while local loopback callers on `127.0.0.1` keep working without a header.

Plain HTTP is not encrypted by `aseprite-mcp`. Use `--remote` over Tailscale, WireGuard, or a trusted LAN, or keep `ASEPRITE_MCP_HTTP_HOST=127.0.0.1` with `ASEPRITE_MCP_REMOTE_TOKEN` behind a TLS reverse proxy.

### Start the daemon at login on macOS

Save this as `~/Library/LaunchAgents/com.parthmmm.aseprite-mcp.plist`. Replace both paths: the first is your `node` or `bun` binary (`which bun`), the second is your clone.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.parthmmm.aseprite-mcp</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/you/.bun/bin/bun</string>
    <string>/path/to/aseprite-mcp/bin/aseprite-mcp.ts</string>
    <string>serve</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/tmp/aseprite-mcp.log</string>
</dict>
</plist>
```

Then load it:

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.parthmmm.aseprite-mcp.plist
```

After you update the code, restart it with `launchctl kickstart -k gui/$(id -u)/com.parthmmm.aseprite-mcp`. Aseprite reconnects by itself.

### macOS: keep Aseprite awake

macOS App Nap slows apps that sit in the background, and Aseprite then stalls saves until you bring it to the front. Turn App Nap off for Aseprite once, then restart Aseprite:

```sh
defaults write org.aseprite.Aseprite NSAppSleepDisabled -bool YES
```

### Start the daemon at login on Linux

Save this as `~/.config/systemd/user/aseprite-mcp.service`. Replace both paths: the first is your `node` or `bun` binary (`which bun`), the second is your clone. `%h` is your home directory.

```ini
[Unit]
Description=aseprite-mcp daemon

[Service]
ExecStart=%h/.bun/bin/bun %h/path/to/aseprite-mcp/bin/aseprite-mcp.ts serve
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
```

Then start it, and let it run while you are logged out:

```sh
systemctl --user daemon-reload
systemctl --user enable --now aseprite-mcp
loginctl enable-linger "$USER"
```

After you update the code, restart it with `systemctl --user restart aseprite-mcp`. Aseprite reconnects by itself. Read the daemon's log with `journalctl --user -u aseprite-mcp`.

The daemon needs a running Aseprite, and Aseprite needs a desktop session. On a machine that runs unattended, turn on automatic login for your desktop, and start Aseprite at login: copy its desktop entry with `cp /usr/share/applications/aseprite.desktop ~/.config/autostart/`.

The first time the extension connects, Aseprite asks whether the script may open a network connection. Answer it once at the desktop and give the script full trust. Aseprite saves the answer in `~/.config/aseprite/aseprite.ini`, so later starts connect without asking.

### Settings

Set these environment variables for the daemon.

| Variable | Default |
| --- | --- |
| `ASEPRITE_MCP_HTTP_HOST` | `127.0.0.1` (`0.0.0.0` with `serve --remote`) |
| `ASEPRITE_MCP_HTTP_PORT` | `9124` |
| `ASEPRITE_MCP_PORT` | `9123` (WebSocket port for the extension) |
| `ASEPRITE_MCP_TIMEOUT` | `15000` ms per command (at least 60000 for snapshot and commit) |
| `ASEPRITE_MCP_TOKEN` | Token file |
| `ASEPRITE_MCP_TOKEN_FILE` | `~/.config/aseprite-mcp/token` |
| `ASEPRITE_MCP_REMOTE_TOKEN` | Remote token file (only used with `--remote`, non-loopback `ASEPRITE_MCP_HTTP_HOST`, or when set) |
| `ASEPRITE_MCP_REMOTE_TOKEN_FILE` | `~/.config/aseprite-mcp/remote-token` |
| `ASEPRITE_MCP_PALETTE_FILE` | `~/.config/aseprite-mcp/palettes.json` |
| `ASEPRITE_MCP_LIB_DIR` | `~/.config/aseprite-mcp/lib`, where `lib(name, code)` saves helper code |
| `ASEPRITE_MCP_REFERENCES` | Trusted reference configuration file, default `$XDG_CONFIG_HOME/aseprite-mcp/references.json` |
| `ASEPRITE_MCP_SPRITES_DIR` | `~/Pictures/aseprite-mcp`, where `s.save("name")` writes |
| `ASEPRITE_MCP_FILE_DIRS` | The sprites folder and the temporary directories |
| `ASEPRITE_MCP_VIEWS_DIR` | The user cache directory |
| `ASEPRITE_MCP_AUTOSAVE` | `~/.config/aseprite-mcp/autosave`, or `off` |
| `ASEPRITE_MCP_AUTOSAVE_KEEP` | `5` copies per sprite |
| `ASEPRITE_MCP_AUTOSAVE_DAYS` | `14` |
| `ASEPRITE_MCP_AUTOSAVE_MB` | `200` |
| `ASEPRITE_MCP_TAILNET_HOST` | From `tailscale status` with `serve --tailscale`; otherwise no tailnet access |
| `ASEPRITE_MCP_TAILNET_USERS` | The machine's owner with `serve --tailscale`; otherwise no tailnet access |

## The program API

The agent calls `execute` with a JavaScript program. Coordinates are 0-based, with (0,0) at the top left.

Globals:

```text
sprite(o?: { new?: [w, h]; colorMode?: "rgb"|"indexed"|"gray"; open?: path; id?: number; name?: string }): Promise<Sprite>
sprites(): Promise<{ id, name, width, height, frames, active }[]>
image(path): Promise<Image>
sketch(jsonOrPath): Promise<Sketch>
part(name?, image?): Promise<Image | string | string[]>
draft(name?, {remove?}?): Promise<Region | Variant | string[] | boolean>
ramp(base: string, keys: string, o?: { hueShift?: number }): Record<string, string>
palette(name, colors?): Promise<Record<string, string>>
lib(name?, code?): Promise<string[] | string>
use(name): void
help(topic?): string
```

- `sprite()` with no arguments returns the active sprite.
- `sketch` accepts inline data or a JSON file up to 1 MiB in allowed folders. Read `p.points`, `p.palette` and `p.paths[layer][index]` without editing. Use `p.image(layer)` for a transparent Image or `p.apply(s.id,{layers,frame?,prefix?,below?})` for new layers in source order. Backgrounds, reference images and `guide:true` layers stay out. Explicitly exclude unmarked helpers in older files. See `help("sketch")`.
- `ramp` makes OKLCH shades, dark to light, one per key.
- `palette` loads a named palette, or saves it when you pass colors.
- `image` loads a PNG as pixels. See [Sprite sheets, GIFs and reference images](#sprite-sheets-gifs-and-reference-images).
- `part()` lists saved cutouts and masks. `await part("hem", image)` saves one immediately to `part-hem.png` in the allowed sprites folder and replaces any previous copy. `await part("hem")` loads an Image. Use names of 1–60 lowercase ASCII letters, digits, hyphens or underscores.
- `lib` saves, reads or lists helper code. See [Saved helper code](#saved-helper-code).
- `help` has the topics `maps`, `motion`, `drafts`, `paint`, `space`, `region`, `masks`, `review`, `animation`, `layers`, `critique`, `lint`, `view`, `conflicts`, `files`, `export`, `lib` and `palette`.

A `Sprite` has `readComposite(rect, opts)`, `contacts(pairs, opts)`, `alignedDiff(reference, opts)`, `analyze(opts)`, `probe(point, frame)`, `variants(layers, n, opts)`, `compare(variants, opts)`, `anchor(name, point)`, `transformGroup(layers, opts)`, `tween(opts)`, `motionCheck(opts)`, `layers()`, `frames()`, `selection()`, `cel(layer, frame)`, `cels(layer)`, `layer(name, opts)`, `setFrames(count, opts)`, `frame(index, opts)`, `tag(name, from, to, opts)`, `slice(name, opts)`, `slices()`, `view(opts)`, `resize(width, height, opts)`, `lint(opts)`, `palette()`, `setPalette(colors, opts)`, `setColorMode(mode, opts)`, `quantize(colors, opts)`, `commit(label)`, `undo(n)`, `redo(n)`, `changes()`, `save(path)` and `export(name, opts)`.

`layer(name, { blend })` sets a layer's blend mode: one of Aseprite's modes in lowercase, such as `"multiply"`, `"screen"`, `"overlay"` or `"color_dodge"` (all 19 are in `help("layers")`). Views and exports draw each mode with Aseprite's own formulas. It needs extension `0.4.0`.

A `Cel` has `region`, `map`, `px`, `line`, `rect`, `ellipse`, `fill`, `outline`, `shift`, `copy`, `dither`, `recolor`, `clear`, `read` and `bounds`. Drawing methods return the number of pixels changed. `bounds()` returns `[x, y, w, h]` of the non-transparent pixels, or `null` for an empty cel.

- `copy(from, { rect, x, y, flip, rotate, scale })` cuts `rect` from the source, then flips it, rotates it clockwise by 90, 180 or 270 degrees, and scales it up by a whole number with nearest neighbour. `(x, y)` is the top-left corner of the result and defaults to the corner of `rect`. A 90 or 270 rotation swaps width and height.
- `dither(rect, colorA, colorB, { ratio, gradient, pattern })` fills `rect` with an ordered-dither mix. `ratio` is the share of `colorB` (default 0.5). `gradient: "h"` or `"v"` ramps from `colorA` to `colorB` instead. `pattern` is `bayer4` (default), `bayer2`, `bayer8` or `checker`. The pattern follows canvas coordinates, so neighbouring dithered rects tile without a seam.
- `s.lint({ layer, frame, checks, palette })` looks for stray pixels, semi-transparent pixels, colours outside `palette`, one-pixel colours, cels with too many colours, equal frame durations and untagged frames. It returns `{ total, counts, issues }` with at most 50 issues, warnings first. Each issue has `check`, `severity`, `layer`, `frame`, `at`, `count` and `message`.

Colors are `"#rgb"`, `"#rrggbb"` or `"#rrggbbaa"`. A pixel map uses a palette of one-character keys and one string per row:

```js
const s = await sprite({ new: [32, 32] });
const P = { k: "#1a1c2c", ...ramp("#b13e53", "rst") };
const c = s.cel("Layer 1");
c.ellipse([8, 8, 16, 16], P.s, { fill: true });
c.map(P, ["..tt", ".tsst"], { x: 12, y: 10 });
c.outline();
return await s.view({ critique: true });
```

Rules:

- Edits go to a draft. When the program returns, each touched sprite commits as one undo step labeled `MCP: program`.
- A throw or a timeout commits nothing. Call `await s.commit("label")` for a checkpoint that survives a later throw.
- Do not loop over single pixels in JavaScript. Use `map`, `rect`, `fill` and `shift`.
- Return only what you need, such as counts or a few rows.
- `view()` writes a PNG and returns its path. With `critique: true`, the image shows color, grayscale values, silhouette and true size. `background: "#080707"` draws that color instead of the checkerboard. `grid: true` (or `grid: 16`) draws a pixel grid at scale 4 and up, `rulers: true` adds labelled margins in sprite coordinates (they follow `rect`), and `onion: 2` (or `[before, after]`) shows neighbouring frames as faded red and blue ghosts. The filmstrip (`frame: "all"`) keeps only the grid; `critique: true` ignores all three. See `help("view")`.
- Pixels that a drawing call puts outside the canvas are dropped. The result's `warnings` list each such call once, for example `map on "body"@0 dropped 12 pixels outside the 48x48 canvas`.
- `s.resize(64, 64, { x, y })` changes the canvas size, not the scale of the art. The art moves by `(x, y)`. By default it stays at the bottom center, so a figure on a baseline stays on it. `resize` returns a handle with the new `width` and `height`, and it commits in the same undo step as the other edits. It needs extension 0.2.0 or later.
- `s.layer("body", { group: true })` makes a group. `s.layer("body/arm")` or `s.layer("arm", { parent: "body" })` makes a layer inside it. `{ parent: "body" }`, `{ parent: null }` and `{ below: "body/leg" }` move an existing layer, with its cels, into a group, to the top level or under another layer. In `s.layer()` a name without `/` is a top-level layer. `s.cel("arm")` and `s.cels("arm")` find `"body/arm"` when no top-level layer is called `"arm"` and only one layer has that name; when several do, the call fails and lists their paths. Groups have no cels and no opacity. In `view()` and `export()`, each layer inside a group blends straight onto the layers below the group, and a hidden group hides its layers. Removing a group that holds layers needs `{ remove: true, recursive: true }`.
- `s.frame(2, { insert: 1 })` inserts an empty frame before frame 2, and later frames, cels and tags move up. `{ remove: true }` deletes a frame, `{ moveTo: 3 }` moves it, and `{ duration: 120 }` sets its duration. Tags follow Aseprite: a frame inserted right after a tag's last frame joins the tag, and a tag that loses all its frames is deleted.
- Groups, layer moves and `frame()` with `insert`, `remove` or `moveTo` need extension 0.4.0 or later.
- `s.slice("button", { bounds: [0, 0, 16, 8], center: [3, 3, 10, 2], pivot: [8, 8] })` creates or changes an Aseprite slice. `center` (the 9-patch center) and `pivot` are relative to `bounds`, and `center` must fit inside it. Other options are `color`, `data`, `rename` and `remove: true`; `null` clears `center`, `pivot`, `color` or `data`. `s.slices()` lists `{ name, bounds, center?, pivot?, color?, data? }`. Slices are sprite-level: one key at frame 0. `s.slices()` keeps Aseprite's order, where a new slice comes first until the file is saved and reopened. Both need extension 0.4.0 or later.
- `s.tag(name, from, to, { direction })` takes `"forward"`, `"reverse"`, `"pingpong"` or `"pingpong_reverse"`. `"pingpong_reverse"` needs extension 0.4.0 or later.

### Structure and coordinates

Pass `background` to customize the analysis view. `covered` counts pixels behind fully opaque normal layers. Partial opacity and other blend modes are excluded.

Use `const a = await s.analyze({preview:true,colors:true,components:true})` for numbered layer bounds, centroids and pixel counts. Pick a layer by its 1-based ID with `a.region(1, 8)`, or use `s.cel("arm").region("bounds", 8)`. Query a stack with `s.probe([x,y])`. Regions can convert coordinates, find the closest two visible pixels, measure overlap and align edges. `r.smartRead({focus:"changes",padding:2})` splits large or colorful areas into independent palette tiles. Pass an edited tile to `r.putTile(tile)`. See `help("space")`.

Check a draft without applying it. All three checks also accept a multi-layer `variant`. Set `preview:false` to skip the PNG.

```js
const s = await sprite();
const crop = await s.readComposite([12, 8, 16, 12], { trace: [[18, 13]] });
const joints = s.contacts([
  ["left hand", "staff"],
  ["right hand", "staff"],
  ["wrist", "cuff"],
]);
const face = s.alignedDiff(
  { frame: 0 },
  { frame: 1, rect: [8, 6, 12, 8], shift: [6, 0] }
);
return { crop, joints, face };
```

`crop.owners` maps each pixel to the top visible layer with ink (0 for empty). The palette describes the composite. Use `crop.trace` to see the underlying colors and hidden layers. Contacts distinguish empty, separate, diagonal, shared edge and overlap using the two layers' own ink or masked Regions. The diff counts changed pixels and lists both sets of coordinates. A reference Image or Region uses local coordinates. Both rectangles must fit.

Cel, Image and Region `read()` preserve ordinary maps. If the 91 default keys run out, use `tiles` in place of empty `rows`. Each tile has its own palette and rect. Region tiles also include the Sprite coordinates in `spriteRect`. A composite over 1536 pixels also uses tiles, each with its own owners. Repeat the read with `offset: result.next` until `next` is null. Restore onto a clear destination with `r.putTile(tile)` since dots skip pixels.

### Drawing on a Region

Use `r.path([["M",2,5],["Q",8,1,12,6],["L",6,10],["Z"]],{color:"#233",fill:"#baa"})` to draw curves and fill shapes. `r.stamp` places parts along a path and `r.mirror` reflects one side. Use `r.contour({side:"bottom"})` to trace an edge and `r.adjustContour({side:"bottom",offsets:[[0,0],[8,2]]})` to extend it. `r.transform({pivot:[6,5],rotate:20})` rotates about a local point. Include padding for movement and check thin details after resampling. Use `paletteGroups`, `remapRamp`, `shade`, `innerOutline`, `rim` and seeded `texture` to paint inside existing shapes. See `help("paint")`.

For tapered arms and ribbons, set widths at equal intervals along the stroke and specify relative color band weights. A rightward stroke paints the first band on top. A single Bézier path works in place of the polyline. The brush clips at the Region and mask. Fit an existing part with two local points or named Sprite anchors. Include the targets and leave room around the art. Inspect small details after resampling.

```js
const r = (await sprite()).cel("arm").region([0, 0, 32, 24]);
r.stroke(
  [
    [6, 8],
    [12, 12],
    [20, 10],
  ],
  {
    widths: [6, 5, 3],
    bands: [
      ["#fec", 3],
      ["#954", 1],
    ],
  }
);
r.fit({
  from: [
    [6, 8],
    [20, 10],
  ],
  to: [
    [6, 8],
    [21, 13],
  ],
});
return await r.inspect({ compare: true, composite: true });
```

To reuse the light and shade of an existing sleeve, sample its centerline in a Region or Image. Remove neighboring ink with a Region mask before sampling. This example previews a bent arm with a gold cuff on a separate variant. Coordinates assume the original sleeve runs from left to right at y = 22.

```js
const s = await sprite();
const sleeve = s.cel("sleeve").region([0, 0, 80, 50]);
const brush = sleeve.sampleStroke(
  [
    [15, 22],
    [59, 22],
  ],
  { samples: 5 }
);
const [v] = s.variants(["sleeve"], 1, { rect: [0, 0, 80, 50] });
const arm = v.region("sleeve");
arm.clear();
arm.stroke(
  [
    ["M", 14, 22],
    ["L", 32, 34],
    ["Q", 37, 37, 42, 31],
    ["L", 59, 14],
  ],
  {
    ...brush,
    segments: [
      {
        from: 0.76,
        to: 0.87,
        bands: [
          ["#fff4b3", 2],
          ["#ffc850", 3],
          ["#be5840", 2],
        ],
      },
    ],
  }
);
return await s.compare([v], { scale: 5 });
```

The editable `brush.widths` and `brush.sections` are sampled at equal arc lengths. Each section has a position `at`, local `center`, ordered `bands` with fractional thickness and a `clipped` flag for readings that hit the boundary or radius. Sample centers must land on ink. Keep the same path direction to preserve the lit side. Matching color sequences interpolate their boundaries. Different sequences switch halfway without blending colors.

Use `segments` with any base paint for cuffs or repeating stripes. Each segment overrides the paint with `color` or `bands` from its start fraction up to the next boundary, excluding its end unless it ends at 1. Keep them sorted and disjoint. Uncovered spans keep their base paint. Check small bends in the preview. See `help("paint")`.

### Comparing variants across calls

```js
const r = (await sprite()).cel("hair").region("bounds", 8);
const choices = r.variants(3);
choices.forEach((v, i) => {
  v.shift(i + 1, 0);
  v.draft("hair-" + i);
});
return await r.compare(choices, { composite: true });
```

The first panel is the source. In a later program use `return (await draft("hair-1")).apply()`. Temporary named drafts include the original pixels for conflict detection. They last 30 minutes on the same daemon and Link. See `help("drafts")`.

For a joint preview across layers, create Sprite variants. Each includes one Region per named layer. An optional third argument `{frame,rect}` sets a shared frame and editing rectangle. Each Region uses coordinates local to that rectangle. Linked targets are rejected.

```js
const s = await sprite();
const [a, b] = s.variants(["arm", "glove", "pole"], 2);
a.region("arm").shift(1, 0);
a.region("glove").shift(1, 0);
b.region("glove").shift(0, -1);
a.draft("pose-a");
b.draft("pose-b");
return await s.compare([a, b], { scale: 2 });
```

The first panel shows the current composite. Other panels include all visible layers in the Sprite's stacking order. Pass `rect` to crop the comparison. Check overlaps with `a.region("glove").overlap(a.region("pole"))`. A later `return (await draft("pose-a")).apply()` validates every layer before staging the whole variant in one undo step. See `help("drafts")`.

After shifting rows, try `r.smoothContour({side:"right",strength:0.75,maxShift:1})`. The strength (0–1) controls how much to penalize reversals. The displacement cap (0–8 pixels) applies to one pass. Either zero disables it. Monotone steps and endpoints stay fixed. Smoothing reuses existing colors and skips thin runs, but can soften deliberate spikes. Check `await r.inspect({compare:true,diff:true})` before applying.

### Motion

`s.anchor("shoulder",[14,12])` saves a 1×1 Slice. Use it in `s.transformGroup(["arm","sleeve"],{pivot:"shoulder",rotate:12})`. After creating frames, `s.tween({layers:["arm"],pivot:"shoulder",keyframes:[{frame:0},{frame:3,rotate:15},{frame:6}]})` samples a single source and replaces only those layers in the output range. Linked targets are rejected. `s.motionCheck({fixed:["face"],joints:[["arm","hand"]],loop:true})` flags possible motion and color discontinuities. See `help("motion")`.

### Native selection

This fork uses protocol 4. Install extension 0.5.0 together with the daemon and restart Aseprite. `s.cel("cloth").region("selection", 2)` snapshots the native selection including holes and separate islands as the initial mask, with two pixels of protected padding. `r.mask()` extracts it. Editing the Region mask leaves the editor selection untouched. Other APIs that accept `"selection"` and `s.selection()` still use the rectangular bounds.

### Short rows and repeated colors

`c.map`, `r.map` and `r.patch` accept both strings and `[xOffset, ...parts]` rows. Each part is a string or a pair like `["a", 6]` for six copies of one key. Offsets add to `options.x` before flipping. Dots and spaces skip existing pixels. Transparent colors erase them. A compact row including its offset can span up to 4096 pixels.

```js
const r = (await sprite()).cel("glove").region("bounds", 4);
r.read({ rect: [0, 0, 8, 8], palette: { a: "#fff", k: "#345" } });
r.patch(
  { 3: [4, "k", ["a", 6], "k"], 4: [5, "a.a"], 5: [6, ["e", 2]] },
  { palette: { e: "#00000000" } }
);
return await r.inspect({ compare: true, diff: true });
```

Row 3 starts at local x=4. Row 4 leaves its middle pixel unchanged. Row 5 erases two pixels. `patch` reuses the palette from the last `read` on that Region. Pass `palette` explicitly to use a different Region's keys.

### Editing a Region

Use a Region to adjust existing art without reading or rewriting a large pixel map. For example, keep the waist fixed and widen the hem by eight pixels on either side. Include enough transparent space for the wider hem.

```js
const s = await sprite();
const r = s.cel("skirt").region([8, 6, 64, 40]);
r.reshape({
  left: [
    [0, 0],
    [39, -8],
  ],
  right: [
    [0, 0],
    [39, 8],
  ],
});
await r.inspect({ compare: true, scale: 4 });
return r.apply();
```

- `c.region([x, y, w, h])` or `c.region("selection")` copies a rectangle inside the cel. The origin is `r.x, r.y` in the sprite. Edits use local coordinates starting at zero.
- `reshape` takes increasing `[row, dx]` anchors per edge. Offsets interpolate between anchors and stay constant beyond them. By default all rows use the same left and right bounds of the visible art, so narrow tips keep their proportions. Use `span: "row"` to move each row's own outermost pixels. Isolate the part on its own layer or in a tight rectangle. Nearest-neighbour sampling keeps existing colors but shrinking can remove details.
- `r.shiftRows([[0, 0], [39, 4]])` shifts each row as a unit. `r.shift(dx, dy)` moves the whole part. The operation fails if the edges cross or visible pixels would leave the Region.
- Touch up a detail with `r.px`, `r.map`, `r.recolor` or `r.outline`. Use `r.read({ rect, palette })` for pixel rows. See `help("region")`.
- For a preview, omit `apply()`. The comparison shows the source and edited Region side by side. Run the short program again with `apply()` to stage the changed pixels. Conflicting draft edits raise an error. A Region lasts one program. Apply before changing the sprite structure. To see all layers together, use `s.view()` after applying.

### Masks, anchor edits and review

Use `img.components({ minPixels: 12 })` on a reference image or `r.components()` on a Region to find four-connected artwork. Each item gives `bounds`, a visible `seed` and a pixel count. Set `rect` to search a smaller area. The largest 32 matches are returned by default. The total counts all matches.

For example, select a part by a point inside it, leave room for movement and protect the upper rows. Save the mask once and store the motion as a reusable function.

```js
const r = (await sprite()).cel("cloth").region([10, 20, 48, 32]);
r.select({ connected: [20, 18] });
r.grow(5);
r.select({ rect: [0, 0, 48, 6] }, "subtract");
await r.inspect({ mask: true });
await part("cloth-mask", r.mask());
await lib(
  "cloth",
  `function bend(r, dx) {
  r.deform({anchors:[{from:[20,8],to:[20,8]},{from:[20,22],to:[20+dx,22]}],radius:14})
}`
);
```

In a later program, reuse the mask on another frame. The mask must have the same dimensions as the Region.

```js
use("cloth");
const r = (await sprite()).cel("cloth", 1).region([10, 20, 48, 32]);
r.select({ mask: await part("cloth-mask") });
bend(r, 3);
return await r.inspect({ compare: true, diff: true, issues: true });
```

- `select` accepts a rectangle, polygon, colors, alpha range, wand seed, connected seed, nontransparent pixels or a mask. Combine selections with `"add"`, `"subtract"` or `"intersect"`. Use `grow`, `shrink`, `invert` or `deselect` to refine or remove a mask. Paint stays inside it. Geometry refuses to move visible art beyond it. See `help("masks")`.
- `r.bounds()` gives the selected artwork's local rectangle. `r.extract({ trim: true })` returns a cropped Image. Omit `trim` to keep the original alignment. `r.paste(img, { rect, x, y, flip })` skips transparent pixels.
- `r.deform` uses inverse distance weighting and nearest-neighbour sampling. Identical source and destination points pin details. Add a radius in pixels to limit the influence. Large displacements can duplicate or fold details. Check the result before applying.
- `r.pick(x, y)` returns one color. `await r.inspect({ rect: [0, 0, 8, 8], rows: true })` returns a view and a small pixel map when it fits. `r.patch({ 4: "a..a" }, { x: 2 })` changes local row 4 using the last read palette. A dot skips a pixel. Pass a palette with a transparent key to erase.
- `r.diff({ frame: 0 })` compares against another frame. `r.check()` reports suspect pixels without changing them. `r.inspect({ composite: true, compare: true, diff: true, issues: true })` shows the reference, draft composite, difference and marked issues. Mint indicates additions, pink erasures, amber color changes and purple changes outside the mask.
- `r.repair({ checks: ["hole"], at: [[5, 9]], dry: true })` checks whether the specified pixel can be filled from three or more matching neighbors. Omit `dry` to edit. The other repair options are `gap` and `stray`. Check intentional highlights before removing isolated pixels. Use `r.apply()` to stage pixel edits. Part and Library saves persist independently of sprite undo. See `help("review")`.

### Palette, color mode and quantize

`s.palette()` returns the sprite's own palette as hex strings. (The global `palette(name)` loads and saves named palettes in your workspace.)

```js
const s = await sprite();
const report = s.quantize(await palette("hero")); // snap every pixel to the nearest color (OKLab)
await s.setPalette(Object.values(await palette("hero")));
const ix = await s.setColorMode("indexed", { dither: "none" });
const p = ix.palette();
await ix.setPalette([p[0], ...p.slice(1).reverse()], { remap: true }); // reorder, art unchanged
return report.off; // colors that were off the palette, most pixels first
```

- `quantize(colors, { layer, dry })` edits the draft like a drawing call. It returns `{ pixels, cels, offColors, off }`, where `off` lists up to 32 off-palette colors with their pixel count and the color each became. `dry: true` only reports.
- `setPalette(colors)` replaces the palette. To change one entry, edit the list from `palette()` and pass it back. On an indexed sprite, pixels keep their index by default, so they take the new colors. `{ remap: true }` moves each pixel to the entry with its old color instead, which keeps the art unchanged.
- `setPalette({ from: "art", max: 16 })` builds a palette from an RGB sprite's art with Aseprite's color quantization.
- `setColorMode("indexed" | "rgb" | "gray", { dither })` uses Aseprite's own conversion. `dither` is `"none"`, `"ordered"` or `"error"`. It returns a handle with the new `colorMode`.
- `setPalette` and `setColorMode` act at once: pending edits commit first, and each change is its own undo step. They need extension 0.4.0.

### Saved helper code

`lib(name, code)` saves JavaScript helpers to `~/.config/aseprite-mcp/lib/<name>.js`. A later program loads them with a top-level `use("name")` statement. Before the program runs, the daemon puts each used library in front of it, dependencies first, so the functions it declares are in scope.

```js
await lib(
  "style",
  'use("base")\nfunction blob(c, x, y) { c.rect([x, y, 4, 4], INK, { fill: true }) }'
);
// next program:
use("style");
const s = await sprite({ new: [48, 48] });
blob(s.cel("Layer 1"), 10, 10);
```

- `lib(name)` returns the source and `lib()` lists the names. A name has 1 to 40 characters from `a-z`, `0-9`, `_` and `-`.
- The daemon parses the code before it saves it. A syntax error names the line, and nothing is saved.
- A library can `use` other libraries. A missing library or a cycle fails before the program runs.
- An error inside a library names the library and its line. Lines in the program stay as you wrote them.

### Sprite sheets, GIFs and reference images

`s.export(name, opts)` writes a sprite sheet and an animated GIF for apps and previews. A bare name such as `"slime"` goes to the sprites folder.

```js
const s = await sprite();
return await s.export("slime", { scale: 4, gif: true, columns: 4 });
// { sheet: ".../slime.png", json: ".../slime.json", gif: ".../slime.gif", frames: 8, width: 192, height: 192 }
```

- `slime.png` holds every frame, composited from the visible layers and scaled up by `scale` with nearest-neighbor sampling. Frames run left to right; `columns` wraps them into a grid.
- `slime.json` gives each frame's `x`, `y`, `w`, `h` and `duration` in milliseconds, the tags with `from`, `to` and `direction`, the sheet `size` and the `scale`.
- `slime.gif` loops and keeps the frame durations. It has one transparent color and at most 255 other colors.
- `tag: "idle"` exports only that tag's frames. `sheet: false` writes only the GIF.
- `json: "aseprite"` writes Aseprite's own JSON-array data instead, the same as `aseprite -b --sheet --data --format json-array --list-tags --list-slices --list-layers`, so game-engine importers can read it: `frames` with `filename`, `frame`, `sourceSize` and `duration`, and `meta` with `frameTags`, the visible `layers` and the `slices`. Slice bounds, centers and pivots scale with `scale`. As in Aseprite, `meta.scale` is `"1"` and `frameTags` keep the sprite's frame numbers when you export one tag. One field differs: `meta.version` lacks the build suffix Aseprite adds (`1.3.18.6`, not `1.3.18.6-x64`). It needs extension 0.4.0 or later.

`image(path)` loads a PNG, such as a reference drawing, as pixels. It returns `{ image, width, height }` with `read(opts)`, `colors(max)` and `downscale(factor)`. `downscale(4)` turns art drawn at 4x back into one pixel per block. To paste it into a cel, pass the handle (or `{ image: ref.image }`): `c.copy(ref, { x: 8, y: 8 })`. The decoder reads 8-bit PNGs and palette PNGs; it refuses interlaced and 16-bit files.

## Safety

- The daemon listens on loopback addresses only (`127.0.0.1`) by default. With `serve --tailscale`, it also accepts requests that `tailscale serve` forwards for the allowed Tailscale users. With `serve --remote` (or a non-loopback `ASEPRITE_MCP_HTTP_HOST`), it requires `Authorization: Bearer <token>` from remote callers, rejects cross-site browser requests, and keeps `/shutdown` loopback-only.
- Aseprite and the daemon pair with a shared token. Each side proves it knows the token with an HMAC-SHA256 exchange, and the extension checks the server too. The token never crosses the connection, unpaired WebSocket messages are capped at 64 KiB, and browser origins are rejected on the extension socket.
- A program can read and write files only inside the allowed folders: by default `~/Pictures/aseprite-mcp` and the temporary directories. Set `ASEPRITE_MCP_FILE_DIRS` to change it.
- Each program runs in a sandboxed interpreter (`psychoscript`). Defaults: 60 seconds, 64,000 bytes of output and a 64 MB draft.
- The daemon saves backup copies after each commit and removes old ones by count, age and size.

See [DISCLAIMER.md](DISCLAIMER.md).

## Undo and conflicts

Each program is one undo step in Aseprite. Press Ctrl+Z (Cmd+Z on macOS) to undo the whole program. `setPalette` and `setColorMode` add their own undo steps.

The program edits a private draft of the sprite. At commit, the daemon compares each cel it wrote with what Aseprite holds now. If you changed the same cel meanwhile, the daemon merges both edits. Where you both changed the same pixel, your edit wins. The commit result reports `merged` cels and `lost` pixels. After three failed retries, the commit fails and the agent runs the program again.

`s.changes()` lists what you drew since the agent last looked. If a change exceeds the character palette, `rowError` explains how to read the returned rectangle as tiles. Use `s.selection()` or `rect: "selection"` for "this part".

## Development

The code is TypeScript that Node and Bun run directly; there is no build step for the server.

```sh
npm install
npm test             # node --test
npm run typecheck    # tsc, type check only
npm run check        # Ultracite: oxlint and oxfmt
npm run fix          # apply safe fixes, then rerun the tests
```

`node --test` also runs `test/aseprite.test.ts`. It runs `test/aseprite-handlers.lua` in a real Aseprite in batch mode, and it skips when it cannot find the app. Set `ASEPRITE=/path/to/aseprite` to point to the binary.

`npm run build` writes `dist/aseprite-mcp.aseprite-extension` (currently extension `0.5.0`).

The icon and banner in `assets/` come from `scripts/art.lua`. To draw them again, run `aseprite -b --script scripts/art.lua`. It writes the `.aseprite` sources, scaled PNGs and the animated banner GIF.

### Architecture

See [GLOSSARY.md](GLOSSARY.md) for the domain terms used across the codebase.

| Path | Responsibility |
| --- | --- |
| `bin/aseprite-mcp.ts` | CLI (`serve`, `token`, `status`, `stop`, and stdio MCP proxy) |
| `src/daemon.ts` | HTTP MCP server, loopback/tailnet/remote bearer auth, and `/health` + `/shutdown` |
| `src/program.ts` | `psychoscript` sandbox runtime and the `execute` tool API |
| `src/session.ts` | Sprite Session over `Link` (drafts, diffs, compare-and-swap commits, conflict merges, artist changes) |
| `src/slices.ts` | Slice staging, checks and the commit op |
| `src/link.ts`, `src/wire.ts` | Authenticated WebSocket transport and binary frame protocol |
| `src/render.ts`, `src/codecs.ts` | Compositing, Views, Critique Sheets, sprite sheet/GIF export, and PNG/GIF codecs |
| `src/aseprite-json.ts` | Aseprite's own JSON-array sprite sheet data for `export({ json: "aseprite" })` |
| `src/raster.ts`, `src/color.ts` | Native pixel drawing operations and OKLCH/hex color math |
| `src/files.ts`, `src/library.ts` | Injectable `Workspace` storage (path sandboxing, tokens, views, backups, palettes) and saved libraries |
| `src/tailnet.ts` | Tailscale Serve integration and LAN/tailnet address discovery |
| `extension/` | Aseprite Lua plugin (`0.5.0`) |

## License

Public domain under [the Unlicense](LICENSE). Use, copy, change and sell it for any purpose, with no conditions and no attribution needed.

One file has its own licence: `src/blend.ts` ports Aseprite's blend functions and pixman's rounding helpers, so it is under the MIT license, with the copyright and permission notice at the top of the file.
