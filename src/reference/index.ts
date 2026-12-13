// Each scan commits a file and its cursor together. Never hold a lock during image IO.
/* oxlint-disable no-await-in-loop */

import type { DatabaseSync } from "node:sqlite";

import { ext, load } from "./media.ts";
import { hash, relative } from "./storage.ts";
import type { Catalog, Library } from "./storage.ts";

export interface Query {
  op: string;
  project?: string;
  library?: string;
  scope?: string;
  match?: string;
  restart?: boolean;
  limit?: number;
  offset?: number;
  id?: string;
  ids?: string[];
  action?: string;
  frame?: number;
  direction?: number;
  format?: string;
  medium?: string;
  origin?: string;
  representative?: boolean;
}
export const integer = (v: unknown, min: number, max: number) => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new Error(`Expected an integer in [${min},${max}].`);
  }
  return v;
};
export const tx = <T>(db: DatabaseSync, run: () => T) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
export const initialize = ({ db, libraries }: Catalog) => {
  for (const { schema: s } of libraries) {
    db.exec(`
 CREATE TABLE IF NOT EXISTS ${s}.files(path TEXT PRIMARY KEY,asset TEXT,stamp TEXT,deps TEXT,digest TEXT,seen TEXT,active INTEGER);
 CREATE INDEX IF NOT EXISTS ${s}.by_asset ON files(asset,active);
 CREATE INDEX IF NOT EXISTS ${s}.by_hash ON files(digest);
 CREATE TABLE IF NOT EXISTS ${s}.frames(id TEXT PRIMARY KEY,asset TEXT,seq INTEGER,action TEXT,direction INTEGER,frame INTEGER,w INTEGER,h INTEGER,layers INTEGER,format TEXT,cluster TEXT);
 CREATE INDEX IF NOT EXISTS ${s}.by_frame ON frames(asset,action,direction,frame);
 CREATE TABLE IF NOT EXISTS ${s}.runs(scope TEXT,pattern TEXT,cursor TEXT,done INTEGER,seen TEXT,visited INTEGER,failures INTEGER,PRIMARY KEY(scope,pattern));`);
  }
};
const requested = (cat: Catalog, q: Query) => {
  const selected = cat.libraries.filter(
    (l) => q.library === undefined || l.name === q.library
  );
  if (!selected.length) {
    throw new Error("Library not mounted.");
  }
  return selected;
};
export const overview = (cat: Catalog, q: Query) =>
  requested(cat, q).map((l) => {
    const { schema: s } = l;
    const counts = cat.db
      .prepare(
        `SELECT count(*) files,count(DISTINCT asset) assets FROM ${s}.files WHERE active=1`
      )
      .get();
    const runs = cat.db
      .prepare(
        `SELECT scope,pattern,cursor,done,visited,failures FROM ${s}.runs ORDER BY rowid DESC LIMIT 8`
      )
      .all();
    const full = cat.db
      .prepare(
        `SELECT done,failures FROM ${s}.runs WHERE (scope='' OR scope=?) AND pattern='' ORDER BY length(scope) DESC LIMIT 1`
      )
      .get(relative(q.scope ?? ""));
    const frames = cat.db
      .prepare(
        `SELECT count(*) n FROM ${s}.frames WHERE asset IN (SELECT asset FROM ${s}.files WHERE active=1)`
      )
      .get()?.n;
    return {
      ...counts,
      complete: !!full?.done && !full.failures,
      frames,
      library: l.name,
      runs,
    };
  });
const walk = async function* walk(
  lib: Library,
  dir: string,
  after: string,
  depth = 0
): AsyncGenerator<string> {
  if (depth > 32) {
    throw new Error("Source directory nesting exceeds 32.");
  }
  const entries = await lib.io.list(dir);
  const sorted = entries
    .map((e) => ({
      entry: e,
      name: (dir ? dir + "/" : "") + e.name + (e.isDirectory() ? "/" : ""),
    }))
    .toSorted((a, b) => Number(a.name > b.name) - Number(a.name < b.name));
  for (const { entry, name } of sorted) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      if (name > after || after.startsWith(name)) {
        yield* walk(lib, name.slice(0, -1), after, depth + 1);
      }
    } else if (
      name > after &&
      entry.isFile() &&
      ext(name) &&
      !/[.]pxls(?:[.]bytes)?[.]texture_\d+[.]png$/iu.test(name)
    ) {
      yield name;
    }
  }
};
const stamps = async (l: Library, path: string, deps: string[]) =>
  JSON.stringify(await Promise.all([path, ...deps].map((f) => l.io.stamp(f))));
export const checkStamp = async (cat: Catalog, hit: Hit) => {
  const lib = cat.libraries.find((l) => l.name === hit.library);
  if (!lib) {
    throw new Error("Missing library.");
  }
  const row = cat.db
    .prepare(
      `SELECT stamp,deps FROM ${lib.schema}.files WHERE path=? AND digest=? AND active=1`
    )
    .get(hit.path, hit.digest);
  if (
    !row ||
    (await stamps(lib, hit.path, JSON.parse(String(row.deps))).catch(
      () => null
    )) !== row.stamp
  ) {
    throw new Error("Reference changed or is unavailable. Rescan the source.");
  }
};
const prepare = async (db: DatabaseSync, l: Library, path: string) => {
  const s = l.schema;
  const prior = db.prepare(`SELECT * FROM ${s}.files WHERE path=?`).get(path);
  if (
    prior &&
    (await stamps(l, path, JSON.parse(String(prior.deps))).catch(
      () => null
    )) === prior.stamp
  ) {
    return (seen: string) => {
      db.prepare(`UPDATE ${s}.files SET active=1,seen=? WHERE path=?`).run(
        seen,
        path
      );
      return "unchanged";
    };
  }
  const start = await l.io.stamp(path);
  const media = await load(l.io, path);
  const stamp = await stamps(l, path, media.dependencies);
  if ((await l.io.stamp(path)) !== start) {
    throw new Error("File changed during scan.");
  }
  return (seen: string) => {
    const duplicate = db
      .prepare(
        `SELECT asset FROM ${s}.files WHERE digest=? AND path<>? LIMIT 1`
      )
      .get(media.digest, path);
    const shared =
      prior &&
      db
        .prepare(`SELECT 1 FROM ${s}.files WHERE asset=? AND path<>? LIMIT 1`)
        .get(prior.asset, path);
    const derived = media.digest.slice(0, 24);
    // The path that once owned this content hash may have since changed in place.
    const occupied = db
      .prepare(`SELECT 1 FROM ${s}.files WHERE asset=? AND digest<>?`)
      .get(derived, media.digest);
    const fresh = occupied ? hash(path, media.digest).slice(0, 24) : derived;
    const asset = String(
      duplicate?.asset ?? ((!shared && prior?.asset) || fresh)
    );
    if (!duplicate) {
      db.prepare(`DELETE FROM ${s}.frames WHERE asset=?`).run(asset);
      const add = db.prepare(
        `INSERT INTO ${s}.frames VALUES(?,?,?,?,?,?,?,?,?,?,?)`
      );
      const repeats = new Map<string, number>();
      for (const [seq, f] of media.frames.entries()) {
        const key = JSON.stringify([f.action, f.direction, f.frame]);
        const n = repeats.get(key) ?? 0;
        repeats.set(key, n + 1);
        const id = hash(asset, key, String(n)).slice(0, 24);
        const cluster =
          media.fingerprint ??
          hash(asset, f.action, String(f.direction)).slice(0, 20);
        add.run(
          id,
          asset,
          seq,
          f.action,
          f.direction,
          f.frame,
          f.width,
          f.height,
          f.layers.length,
          ext(path),
          cluster
        );
      }
    }
    db.prepare(`INSERT OR REPLACE INTO ${s}.files VALUES(?,?,?,?,?,?,1)`).run(
      path,
      asset,
      stamp,
      JSON.stringify(media.dependencies),
      media.digest,
      seen
    );
    return duplicate ? "duplicate" : "indexed";
  };
};
interface Run {
  cursor: string;
  done: number;
  seen: string;
  visited: number;
  failures: number;
}
export const scan = async (cat: Catalog, q: Query, signal?: AbortSignal) => {
  const [lib, ...rest] = requested(cat, q);
  if (rest.length) {
    throw new Error("Select one library per scan.");
  }
  const { schema: s } = lib;
  const { db } = cat;
  const scope = relative(q.scope ?? "");
  const pattern = (q.match ?? "").toLowerCase();
  const max = integer(q.limit ?? 6, 1, 32);
  const old = db
    .prepare(`SELECT * FROM ${s}.runs WHERE scope=? AND pattern=?`)
    .get(scope, pattern) as unknown as Run | undefined;
  const run: Run =
    old && !q.restart && !old.done
      ? old
      : {
          cursor: "",
          done: 0,
          failures: 0,
          seen: String(Date.now()),
          visited: 0,
        };
  const save = () =>
    db
      .prepare(`INSERT OR REPLACE INTO ${s}.runs VALUES(?,?,?,?,?,?,?)`)
      .run(
        scope,
        pattern,
        run.cursor,
        run.done,
        run.seen,
        run.visited,
        run.failures
      );
  const files = (await lib.io.isFile(scope))
    ? [scope]
    : walk(lib, scope, run.cursor);
  const changes = [];
  for await (const path of files) {
    signal?.throwIfAborted();
    if (!ext(path) || !path.toLowerCase().includes(pattern)) {
      continue;
    }
    if (changes.length === max) {
      return { changes, ...run, complete: false, scope };
    }
    try {
      const commit = await prepare(db, lib, path);
      signal?.throwIfAborted();
      tx(db, () => {
        changes.push({ path, status: commit(String(Date.now())) });
        run.visited += 1;
        run.cursor = path;
        save();
      });
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ERR_SQLITE_ERROR") {
        throw error;
      }
      run.cursor = path;
      run.failures += 1;
      run.visited += 1;
      changes.push({
        path,
        reason:
          error instanceof Error && !(error as NodeJS.ErrnoException).code
            ? error.message.slice(0, 160)
            : "Cannot read source or matching atlas.",
        status: "error",
      });
      tx(db, () => {
        db.prepare(`UPDATE ${s}.files SET active=0 WHERE path=?`).run(path);
        save();
      });
    }
  }
  run.done = 1;
  tx(db, () => {
    if (!pattern) {
      db.prepare(
        `UPDATE ${s}.files SET active=0 WHERE seen<? AND (?='' OR path=? OR instr(path,?)=1)`
      ).run(run.seen, scope, scope, `${scope}/`);
    }
    save();
  });
  return { changes, ...run, complete: !run.failures, scope };
};
export interface Hit {
  id: string;
  asset: string;
  seq: number;
  action: string;
  direction: number;
  frame: number;
  w: number;
  h: number;
  layers: number;
  format: string;
  cluster: string;
  digest: string;
  path: string;
  library: string;
  medium: string;
  origin: string;
  sources: { library: string; path: string }[];
}
export const candidates = function* candidates(
  cat: Catalog,
  q: Query
): Generator<Hit> {
  const wanted = q.ids ?? (q.id ? [q.id] : []);
  if (!Array.isArray(wanted) || wanted.length > 64) {
    throw new Error("Use up to 64 ids.");
  }
  for (const lib of requested(cat, q)) {
    const s = lib.schema;
    const filters = ["active=1"];
    const args: (string | number)[] = [];
    if (wanted.length > 0) {
      filters.push(`id IN (${wanted.map(() => "?").join(",")})`);
      args.push(...wanted);
    }
    for (const key of ["action", "direction", "format", "frame"] as const) {
      const v = q[key];
      if (v !== undefined) {
        filters.push(`${key}=?`);
        args.push(v);
      }
    }
    if (q.scope) {
      const scope = relative(q.scope);
      filters.push("(path=? OR instr(path,?)=1)");
      args.push(scope, `${scope}/`);
    }
    if (q.match) {
      filters.push("instr(lower(path||' '||action),?)>0");
      args.push(q.match.toLowerCase());
    }
    const items = cat.db.prepare(
      `SELECT f.*,a.path,a.digest FROM ${s}.frames f JOIN ${s}.files a USING(asset) WHERE ${filters.join(" AND ")} ORDER BY a.path,f.seq`
    );
    for (const row of items.iterate(...args)) {
      const medium =
        lib.medium ??
        (["aseprite", "pxls"].includes(String(row.format))
          ? "sprite"
          : "image");
      yield {
        ...row,
        library: lib.name,
        medium,
        origin: lib.origin,
        sources: [{ library: lib.name, path: String(row.path) }],
      } as unknown as Hit;
    }
  }
};
