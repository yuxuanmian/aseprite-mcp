# Aseprite MCP

Aseprite MCP lets an AI agent edit pixel art live in a running Aseprite instance by executing confined JavaScript programs.

## Language

### Sprite & editing

**Sprite**: An open pixel-art document in Aseprite with a canvas size, color mode (`rgb`, `indexed`, or `gray`), palette, layer tree, frames, tags, and optional selection. _Avoid_: Document, image, canvas (use canvas only for a single pixel buffer)

**Cel**: One layer's full-canvas pixel buffer on a single 0-based frame; linked cels share one buffer across frames. _Avoid_: Frame image, tile

**Region**: A temporary rectangular copy of one cel, addressed in local coordinates. A program can inspect, reshape and apply its pixel changes to the draft. A Region exists only during that program.

**Variant**: An independent set of Regions covering the same rectangle in different layers of one Sprite frame. The program can preview or apply them together.

**Named draft**: A temporary, in-memory snapshot of a Region or Variant including its masks, available to later programs on the same Link. Restoring one does not change the Sprite until applied.

**Mask**: A local pixel selection that limits edits to a Region. A Region created from the native selection starts with a copy of its shape. Further edits stay local. A saved mask uses white for selected pixels and transparency for the rest.

**Part**: A named PNG cutout or mask in the Workspace sprites folder, reusable across programs and frames.

**Anchor**: A named point on a Sprite stored in a one-pixel Slice for reuse as a transform pivot.

**Slice**: A named rectangle on a sprite (Aseprite slice) with an optional 9-patch center, pivot, color and user data; here sprite-level, with one key at frame 0. _Avoid_: Region, hotspot, hitbox (as the general term)

**Sprite Session**: The host-side mirror of open sprites during a program run that tracks local edits, diffs, compare-and-swap commits, conflict merges, and artist changes over a Link. _Avoid_: Draft manager, sync service

**Link**: The authenticated transport between the daemon and the Aseprite extension carrying JSON commands and raw sprite-mode pixel blobs. _Avoid_: Socket, bridge, client

### Rendering & export

**View**: An upscaled PNG preview of one or more flattened frames rendered for inspection. _Avoid_: Preview, screenshot, thumbnail

**Critique Sheet**: A multi-panel view placing color, grayscale values, silhouette, true size (1x), and optional color-blindness panels side by side. _Avoid_: Contact sheet, inspection grid

**Image Codecs**: Pure binary encoders and decoders converting between full-canvas RGBA pixel buffers and PNG or GIF89a files. _Avoid_: Image utilities, formatters

### Host storage & execution

**Workspace**: The host directories and files the daemon owns or admits: allowed folders, sprites folder, views cache, saved palettes, saved libraries, pairing token, and autosave backups. _Avoid_: Storage service, file system, config dirs

**Library**: A named JavaScript helper file saved in the workspace and prepended into programs that declare a top-level `use("name")`. _Avoid_: Module, snippet, plugin

### Offline references

A **reference library** indexes a read-only source directory. A **reference project** selects libraries and keeps its own annotations, review progress, style observations and preview cache. Each **reference ID** identifies one indexed frame, including a single-frame picture. It can be used in later calls without opening a Sprite.

### Offline sketches

A **Sketch** is a pixel-art-draft JSON drawing loaded with `sketch()`. Its named points and shapes use native canvas coordinates. Only selected art layers enter a Sprite Session. A Sketch is independent of the in-memory Region or Variant saved by `draft()`.
