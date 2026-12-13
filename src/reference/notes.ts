import { randomUUID } from "node:crypto";

import { inside } from "../mask.ts";
import type { Rect } from "../raster.ts";
import { candidates, integer, tx } from "./index.ts";
import type { Hit } from "./index.ts";
import type { View } from "./pictures.ts";
import { frameReader, layerIndex } from "./pictures.ts";
import type { Catalog } from "./storage.ts";

type By = "user" | "agent" | "auto";
type Tags = Record<string, string | string[]>;
interface Target {
  id: string;
  level?: "asset" | "action" | "frame" | "layer" | "region";
  layer?: number | string;
  rect?: Rect;
  by?: By;
  tags: Tags;
  note?: string;
}
interface Lesson {
  key?: string;
  by?: By;
  ids?: string[];
  subject?: string;
  when?: string;
  text?: string;
  retired?: boolean;
}
export interface Request extends View {
  tags?: Tags;
  updates?: Target[];
  lesson?: Lesson;
  subject?: string;
  style?: boolean;
  unseen?: boolean;
  history?: boolean;
  prefer?: string[];
}
interface Claim {
  seq: number;
  asset: string;
  id: string;
  action: string;
  level: string;
  target: string;
  field: string;
  vals: string;
  by: By;
  note: string;
  digest: string;
}
const rank = { agent: 1, auto: 0, user: 2 };
const by = (v: By = "agent") => {
  if (!Object.hasOwn(rank, v)) {
    throw new Error("Use by: auto, agent or user.");
  }
  return v;
};
const short = (s: unknown, n = 120) => {
  if (typeof s !== "string" || !s.trim() || s.length > n) {
    throw new Error(`Expected nonempty text up to ${n} characters.`);
  }
  return s;
};
const values = (v: string | string[]) => {
  const list = Array.isArray(v) ? v : [v];
  if (list.length > 20) {
    throw new Error("Use up to 20 values per field.");
  }
  return [...new Set(list.map((x) => short(x)))];
};
const fields = (tags: Tags) => {
  if (
    !tags ||
    Array.isArray(tags) ||
    typeof tags !== "object" ||
    Object.keys(tags).length > 20
  ) {
    throw new Error("Supply up to 20 tag dimensions.");
  }
  return Object.entries(tags).map(
    ([key, v]) => [short(key, 48), values(v)] as const
  );
};
export const setupNotes = ({ db }: Catalog) => {
  db.exec(`CREATE TABLE IF NOT EXISTS claims(seq INTEGER PRIMARY KEY,asset TEXT,id TEXT,action TEXT,level TEXT,target TEXT,field TEXT,vals TEXT,by TEXT,note TEXT,digest TEXT,at INTEGER);
 CREATE INDEX IF NOT EXISTS claim_target ON claims(asset,id);
 CREATE TABLE IF NOT EXISTS lessons(seq INTEGER PRIMARY KEY,key TEXT,subject TEXT,conditions TEXT,ids TEXT,text TEXT,by TEXT,retired INTEGER,at INTEGER);`);
};
const lookup = (cat: Catalog, id: string) => {
  const hit = candidates(cat, { id: short(id), op: "find" }).next().value;
  if (!hit) {
    throw new Error("Reference ID is missing from the mounted index.");
  }
  return hit;
};
const targetOf = async (
  hit: Hit,
  t: Target,
  reader: ReturnType<typeof frameReader>
) => {
  const level = t.level ?? "frame";
  let key: object;
  switch (level) {
    case "asset": {
      key = { asset: hit.asset };
      break;
    }
    case "action": {
      key = { action: hit.action, asset: hit.asset };
      break;
    }
    case "frame": {
      key = { id: hit.id };
      break;
    }
    case "layer":
    case "region": {
      const index =
        t.layer === undefined
          ? undefined
          : layerIndex(await reader(hit), t.layer);
      if (level === "layer" && index === undefined) {
        throw new Error("Specify a layer name or index.");
      }
      const rect =
        level === "region"
          ? inside(
              { data: new Uint8Array(), height: hit.h, width: hit.w },
              t.rect as Rect
            )
          : undefined;
      key = { id: hit.id, layer: index, rect };
      break;
    }
    default: {
      throw new Error("Unknown annotation level.");
    }
  }
  return { level, target: JSON.stringify(key) };
};
export const tag = async (cat: Catalog, q: Request) => {
  const list = q.updates;
  if (!Array.isArray(list) || !list.length || list.length > 64) {
    throw new Error("Pass 1..64 updates.");
  }
  const reader = frameReader(cat);
  const prepared: {
    author: By;
    fields: ReturnType<typeof fields>;
    hit: Hit;
    note: string;
    target: Awaited<ReturnType<typeof targetOf>>;
  }[] = [];
  // Only one atlas or layered file needs to be resident at a time.
  for (const t of list) {
    const hit = lookup(cat, t.id);
    // oxlint-disable-next-line no-await-in-loop
    const target = await targetOf(hit, t, reader);
    prepared.push({
      author: by(t.by),
      fields: fields(t.tags),
      hit,
      note: t.note ? short(t.note, 500) : "",
      target,
    });
  }
  const insert = cat.db.prepare(
    "INSERT INTO claims(asset,id,action,level,target,field,vals,by,note,digest,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  );
  return tx(cat.db, () => {
    let recorded = 0;
    for (const { hit, target, fields: entries, author, note } of prepared) {
      for (const [key, v] of entries) {
        insert.run(
          hit.asset,
          hit.id,
          hit.action,
          target.level,
          target.target,
          key,
          JSON.stringify(v),
          author,
          note,
          hit.digest,
          Date.now()
        );
        recorded += 1;
      }
    }
    return { recorded };
  });
};
const effective = (claims: Claim[]) => {
  const result = new Map<string, Claim>();
  for (const row of claims) {
    const key = `${row.target}/${row.field}`;
    const old = result.get(key);
    if (!old || rank[old.by] <= rank[row.by]) {
      result.set(key, row);
    }
  }
  return [...result.values()];
};
const describe = (row: Claim) => ({
  by: row.by,
  field: row.field,
  level: row.level,
  note: row.note || undefined,
  target: JSON.parse(row.target),
  values: JSON.parse(row.vals) as string[],
});
export const evidence = (cat: Catalog, q: Request) => {
  const rows = cat.db
    .prepare("SELECT * FROM claims ORDER BY seq")
    .all() as unknown as Claim[];
  const grouped = new Map<string, Claim[]>();
  for (const row of effective(rows)) {
    const key =
      row.level === "frame" || row.level === "layer" || row.level === "region"
        ? row.id
        : row.asset;
    const bucket = grouped.get(key) ?? [];
    bucket.push(row);
    grouped.set(key, bucket);
  }
  const wanted = fields({
    ...q.tags,
    ...(q.subject ? { subject: q.subject } : {}),
  });
  const seen = new Map(
    cat.db
      .prepare("SELECT id,digest FROM viewed")
      .all()
      .map((r) => [r.id, r.digest])
  );
  const matches = (tags: Map<string, string[]>) =>
    wanted.every(([key, vals]) =>
      vals.every((v) => tags.get(key)?.includes(v))
    );
  const needsReview = q.unseen || q.op === "todo";
  return (h: Hit) => {
    const claims = [
      ...(grouped.get(h.asset) ?? []).filter(
        (r) => r.level !== "action" || r.action === h.action
      ),
      ...(grouped.get(h.id) ?? []),
    ];
    const tags = new Map<string, string[]>();
    const winning = new Map<string, number>();
    for (const r of claims) {
      const priority = rank[r.by];
      const previous = winning.get(r.field) ?? -1;
      if (previous > priority) {
        continue;
      }
      const old = previous === priority ? (tags.get(r.field) ?? []) : [];
      tags.set(r.field, [...new Set([...old, ...JSON.parse(r.vals)])]);
      winning.set(r.field, priority);
    }
    h.medium = tags.get("medium")?.[0] ?? h.medium;
    h.origin = tags.get("origin")?.[0] ?? h.origin;
    const approved =
      winning.get("approved") === rank.user &&
      tags.get("approved")?.includes("yes");
    const eligible =
      !!approved ||
      !["agent", "draft", "generated", "derivative"].includes(h.origin);
    const viewed = seen.get(h.id) === h.digest;
    const match = matches(tags);
    if (!match || (q.style && !eligible) || (needsReview && viewed)) {
      return;
    }
    return {
      annotations: claims.slice(-12).map((r) => ({
        ...describe(r),
        recheck: r.digest !== h.digest || undefined,
      })),
      eligible,
      tags: Object.fromEntries(tags),
      viewed,
    };
  };
};
const lessons = (cat: Catalog) => {
  const rows = cat.db.prepare("SELECT * FROM lessons ORDER BY seq").all();
  const latest = new Map<string, Lesson>();
  for (const row of rows) {
    const key = String(row.key);
    const old = latest.get(key);
    if (old?.by === "user" && row.by !== "user") {
      continue;
    }
    latest.set(key, {
      by: row.by as By,
      ids: JSON.parse(String(row.ids)),
      key,
      retired: !!row.retired,
      subject: String(row.subject),
      text: String(row.text),
      when: String(row.conditions),
    });
  }
  return latest;
};
const learn = (cat: Catalog, q: Request) => {
  const input = q.lesson;
  if (!input) {
    throw new Error("Supply a lesson.");
  }
  const old = input.key ? lessons(cat).get(input.key) : undefined;
  if (input.key && !old) {
    throw new Error("Unknown lesson key.");
  }
  const author = by(input.by);
  if (old?.by === "user" && author !== "user") {
    throw new Error("User lesson takes priority.");
  }
  const merged = { ...old, ...input };
  const { ids } = merged;
  if (!Array.isArray(ids) || !ids.length || ids.length > 12) {
    throw new Error("Use 1..12 evidence ids.");
  }
  if (!merged.retired) {
    const check = evidence(cat, { op: "find", style: true });
    for (const id of ids) {
      if (!check(lookup(cat, id))) {
        throw new Error("Unconfirmed draft or derivative evidence.");
      }
    }
  }
  const key = old?.key ?? randomUUID();
  cat.db
    .prepare(
      "INSERT INTO lessons(key,subject,conditions,ids,text,by,retired,at) VALUES(?,?,?,?,?,?,?,?)"
    )
    .run(
      key,
      short(merged.subject),
      short(merged.when, 240),
      JSON.stringify(ids),
      short(merged.text, 600),
      author,
      Number(!!merged.retired),
      Date.now()
    );
  return { key, retired: !!merged.retired };
};
export const records = (cat: Catalog, q: Request) => {
  if (q.op === "learn") {
    return learn(cat, q);
  }
  const limit = integer(q.limit ?? 8, 1, 64);
  const offset = integer(q.offset ?? 0, 0, 10_000_000);
  if (q.op === "lessons") {
    const items = [...lessons(cat).values()].filter(
      (r) =>
        !r.retired &&
        (!q.subject || r.subject === q.subject) &&
        (!q.id || r.ids?.includes(q.id))
    );
    return {
      items: items.slice(offset, offset + limit),
      next: items.length > offset + limit ? offset + limit : null,
    };
  }
  const entries = cat.db
    .prepare("SELECT * FROM claims ORDER BY seq LIMIT ? OFFSET ?")
    .all(limit + 1, offset) as unknown as Claim[];
  const rules = cat.db
    .prepare("SELECT * FROM lessons ORDER BY seq LIMIT ? OFFSET ?")
    .all(limit + 1, offset);
  return {
    annotations: entries.slice(0, limit).map((r) => ({ ...r, ...describe(r) })),
    lessons: rules.slice(0, limit),
    next:
      Math.max(entries.length, rules.length) > limit ? offset + limit : null,
  };
};
