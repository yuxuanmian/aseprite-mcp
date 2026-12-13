import { candidates, initialize, integer, overview, scan } from "./index.ts";
import type { Hit } from "./index.ts";
import { setupNotes, evidence, tag, records } from "./notes.ts";
import type { Request } from "./notes.ts";
import { pictures, resolveNumber, setupViews, clearCache } from "./pictures.ts";
import { openCatalog } from "./storage.ts";
import type { Catalog, ReferenceDefaults } from "./storage.ts";

const guide = {
  detail:
    "Or use id or ids. inspect returns layers and transforms. Use layer index or name to isolate. Rect is [x,y,w,h] in source/frame pixels. rects supplies equal-size crops per hit, first 4. preview:true adds one numbered overview. A rect adds one comparison unless preview:false. Matrix max 512 pixels. Tile origins are spriteRect.",
  filters:
    "Use project, library, scope, match, action, offset and limit outside options. Inside options use id, ids (ordered), prefer, frame, direction, medium, format, origin, subject, tags, style:true, representative:false. Results max 16. todo shows unseen frames. A sheet or detail marks its hits viewed. Keep offset 0 for todo. Regular find pages use offset:next.",
  find: {
    limit: 4,
    match: "walk",
    op: "find",
    options: { preview: true, representative: true },
  },
  inspect: {
    op: "inspect",
    options: {
      number: 1,
      pixels: true,
      rect: [8, 8, 12, 10],
      scale: 8,
      sheet: "token",
    },
  },
  labels:
    "1..64 updates. Levels asset, action, frame (default), layer, region. Name a layer or give its index. Values are strings or arrays. [] clears. user > agent > auto. Only record user corrections on explicit feedback. Origin agent, generated, draft or derivative excluded from style until user approved:yes.",
  learn: {
    op: "learn",
    options: {
      lesson: {
        by: "agent",
        ids: ["..."],
        subject: "plant",
        text: "...",
        when: "small icon",
      },
    },
  },
  records:
    "lessons filters by subject or id. Update a lesson with key or retire with retired:true. export pages annotation and lesson history. clearCache removes only generated previews.",
  resume:
    "Repeat scan with identical library, scope and filename match. Default 6, max 32 files. restart:true in options starts over. Never scan everything just to answer a local drawing question.",
  scan: { library: "default", limit: 4, op: "scan", scope: "" },
  start:
    "overview lists mounted libraries, available projects, reviewed count and last scan positions. Scope is source-relative and uses /. A partial index cannot establish absence.",
  tag: {
    op: "tag",
    options: {
      updates: [
        {
          by: "agent",
          id: "...",
          level: "region",
          note: "Observed silhouette.",
          rect: [8, 8, 12, 10],
          tags: { reference_for: "shape", subject: ["plant"] },
        },
      ],
    },
  },
};
const useRepresentatives = (q: Request) =>
  q.representative ??
  (!q.id && !q.ids && !q.action && q.frame === undefined && q.op !== "todo");
export const search = (cat: Catalog, q: Request) => {
  const limit = integer(q.limit ?? 6, 1, 16);
  const offset = integer(q.offset ?? 0, 0, 10_000_000);
  const unique = new Map<string, Hit>();
  const groups = new Set<string>();
  const hits: Hit[] = [];
  const metadata = new Map<
    string,
    NonNullable<ReturnType<ReturnType<typeof evidence>>>
  >();
  const check = evidence(cat, q);
  const prefer = q.ids ?? q.prefer ?? cat.prefer;
  const chosen = new Set(prefer);
  const group = useRepresentatives(q);
  for (const item of candidates(cat, q)) {
    const meta = check(item);
    if (!meta) {
      continue;
    }
    if (
      (q.medium && q.medium !== item.medium) ||
      (q.origin && q.origin !== item.origin)
    ) {
      continue;
    }
    const key = [item.digest, item.seq].join("/");
    const groupKey = [item.medium, item.origin, item.cluster].join("/");
    const previous = unique.get(key);
    if (previous) {
      if (previous.sources.length < 16) {
        previous.sources.push(...item.sources);
      }
      continue;
    }
    unique.set(key, item);
    if (group && !chosen.has(item.id) && groups.has(groupKey)) {
      continue;
    }
    groups.add(groupKey);
    metadata.set(item.id, meta);
    hits.push(item);
  }
  const rank = (item: Hit) =>
    chosen.has(item.id) ? prefer.indexOf(item.id) : Number.MAX_SAFE_INTEGER;
  hits.sort((a, b) => rank(a) - rank(b));
  const items = hits.slice(offset, offset + limit);
  const next =
    offset + items.length < hits.length ? offset + items.length : null;
  return {
    grouped: unique.size - hits.length,
    items: items.map((item) => ({ ...item, ...metadata.get(item.id) })),
    next,
    total: hits.length,
  };
};
export interface Result {
  value: unknown;
  images: Buffer[];
}
const dispatch = async (
  cat: Catalog,
  q: Request,
  signal?: AbortSignal
): Promise<Result> => {
  initialize(cat);
  const images: Buffer[] = [];
  setupNotes(cat);
  const cacheBytes = setupViews(cat);
  if (q.op === "tag") {
    return { images, value: await tag(cat, q) };
  }
  if (["export", "learn", "lessons"].includes(q.op)) {
    return { images, value: records(cat, q) };
  }
  if (q.op === "clearCache") {
    return { images, value: clearCache(cat) };
  }
  const coverage = overview(cat, q);
  if (q.op === "overview") {
    return {
      images,
      value: {
        cacheBytes,
        cacheLimit: cat.budget,
        coverage,
        lastSheet: cat.db
          .prepare("SELECT token FROM sheets ORDER BY rowid DESC LIMIT 1")
          .get()?.token,
        project: cat.project,
        projects: cat.projects,
        reviewed: cat.db.prepare("SELECT count(*) n FROM viewed").get()?.n,
      },
    };
  }
  if (q.op === "scan") {
    return { images, value: await scan(cat, q, signal) };
  }
  if (q.op !== "find" && q.op !== "inspect" && q.op !== "todo") {
    throw new Error("Unknown reference operation. Use help.");
  }
  const request = resolveNumber(cat, q);
  if (q.op === "inspect" && !request.id && !request.ids) {
    throw new Error("Inspect needs an id, ids or sheet and number.");
  }
  const page = search(cat, { ...q, ...request });
  const views = await pictures(cat, page.items, request, signal);
  const items = page.items.map(
    ({ cluster: _cluster, digest: _digest, seq: _seq, ...item }, index) => ({
      ...item,
      number: index + 1,
    })
  );
  return {
    images: views.images,
    value: {
      ...page,
      complete: coverage.every((c) => c.complete),
      details: views.details,
      items,
      sheet: views.sheet,
    },
  };
};
export const reference = async (
  defaults: ReferenceDefaults,
  input: Record<string, unknown>,
  signal?: AbortSignal
) => {
  if (input.op === "help") {
    return { images: [], value: guide };
  }
  const q = { ...(input.options as object), ...input } as unknown as Request;
  const cat = await openCatalog(defaults, q.project ?? "default");
  try {
    return await dispatch(cat, q, signal);
  } finally {
    cat.db.close();
  }
};
