// Keep file and layer reads sequential to bound peak memory.
/* oxlint-disable no-await-in-loop */
// The reference side of Workspace. MCP inputs select configured mounts, never host directories.
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ReferenceDefaults {
  config: string;
  source: string;
  storage: string;
}
interface Root {
  files?: string[];
  source: string;
  origin?: string;
  medium?: string;
  storage?: string;
}
interface Profile {
  libraries?: string[];
  sources?: Record<string, Root>;
  storage?: string;
  cacheMiB?: number;
  prefer?: string[];
}
interface Settings {
  libraries?: Record<string, Root>;
  storage?: string;
  cacheMiB?: number;
  projects?: Record<string, Profile>;
}

export const hash = (...parts: (string | Buffer)[]) => {
  const h = createHash("sha256");
  for (const p of parts) {
    h.update(p).update("\0");
  }
  return h.digest("hex");
};
const missing = (error: unknown) => {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    throw error;
  }
  return null;
};
const within = (root: string, p: string) => {
  const r = path.relative(root, p);
  return (
    r === "" ||
    (!path.isAbsolute(r) && r !== ".." && !r.startsWith(`..${path.sep}`))
  );
};
const label = (s: string) => {
  if (typeof s !== "string" || !/^[-\p{L}\p{N}_]{1,64}$/u.test(s)) {
    throw new Error("Invalid reference project or library name.");
  }
  return s;
};
export const relative = (name: string) => {
  if (name === "" || name === ".") {
    return "";
  }
  if (
    typeof name !== "string" ||
    name
      .split("/")
      .some((s) => !s || s === "." || s === ".." || /[\\:\0]/u.test(s))
  ) {
    throw new Error("Use source-relative paths with / and no traversal.");
  }
  return name;
};
const location = async (p: string): Promise<string> => {
  const real = await realpath(p).catch(missing);
  if (real) {
    return real;
  }
  if ((await lstat(p).catch(missing)) || path.dirname(p) === p) {
    throw new Error("Invalid or dangling storage path.");
  }
  return path.join(await location(path.dirname(p)), path.basename(p));
};
const disk = async (p: string, sources: string[]) => {
  const dir = await location(path.resolve(p));
  if (sources.some((s) => within(s, dir))) {
    throw new Error("Reference storage must be outside source directories.");
  }
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)) !== dir) {
    throw new Error("Storage root changed.");
  }
  return async (name: string) => {
    const file = path.join(dir, `${name}.sqlite`);
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const info = await lstat(file + suffix).catch(missing);
      if (
        info &&
        (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
      ) {
        throw new Error("Unsafe reference database path.");
      }
    }
    return file;
  };
};
const mount = (base: string, files?: string[]) => {
  const allowed = files?.map(relative);
  const includes = (name: string) =>
    !allowed ||
    allowed.some((file) => file === name || file.startsWith(`${name}/`));
  const permits = (name: string) => {
    if (name && !includes(name)) {
      throw new Error("Source is outside the authorized file list.");
    }
  };
  const checked = async (name: string) => {
    permits(name);
    const p = path.join(base, relative(name));
    const real = await realpath(p);
    if (!within(base, real) || path.relative(p, real) !== "") {
      throw new Error("Reference source link or path outside root.");
    }
    return real;
  };
  const file = async (name: string) => {
    const p = await checked(name);
    const info = await stat(p);
    if (!info.isFile() || info.size > 128 * 1024 * 1024) {
      throw new Error("Expected a regular source file up to 128 MiB.");
    }
    return { p, stamp: [info.size, info.mtimeMs, info.ctimeMs].join("/") };
  };
  return {
    allows: includes,
    isFile: async (name: string) => {
      const info = await stat(await checked(name));
      return info.isFile();
    },
    list: async (name: string) => {
      const entries = await readdir(await checked(name), {
        withFileTypes: true,
      });
      return entries.filter((e) =>
        includes(name ? `${name}/${e.name}` : e.name)
      );
    },
    read: async (name: string) => {
      const { p } = await file(name);
      return readFile(p);
    },
    stamp: async (name: string) => {
      const { stamp } = await file(name);
      return stamp;
    },
  };
};
export type Source = ReturnType<typeof mount>;
// oxlint-disable-next-line complexity -- map global defaults and project overrides in one place
export const openCatalog = async (
  defaults: ReferenceDefaults,
  project: string
) => {
  label(project);
  const raw = await readFile(defaults.config, "utf-8").catch(missing);
  const settings: Settings =
    raw === null ? {} : JSON.parse(raw.replace(/^\uFEFF/u, ""));
  const projects = settings.projects ?? {};
  if (project !== "default" && !Object.hasOwn(projects, project)) {
    throw new Error("Unknown reference project.");
  }
  const profile: Profile = projects[project] ?? {};
  const roots: Record<string, Root> = {
    ...(settings.libraries ?? { default: { source: defaults.source } }),
    ...profile.sources,
  };
  const names = [...new Set(profile.libraries ?? Object.keys(roots))];
  if (names.length > 8 || !names.length) {
    throw new Error("Mount 1..8 libraries in a project.");
  }
  const paths = [
    ...Object.values(
      settings.libraries ?? { default: { source: defaults.source } }
    ),
    ...Object.values(projects).flatMap((p) => Object.values(p.sources ?? {})),
  ];
  const sources = await Promise.all(
    paths.map((r) => location(path.resolve(r.source)))
  );
  const base = settings.storage ?? defaults.storage;
  const budget = (profile.cacheMiB ?? settings.cacheMiB ?? 512) * 1024 * 1024;
  if (!Number.isSafeInteger(budget) || budget < 0) {
    throw new Error("Invalid reference cache budget.");
  }
  const folder = await disk(profile.storage ?? base, sources);
  const db = new DatabaseSync(
    await folder(`notes-${hash(project).slice(0, 16)}`),
    { enableDoubleQuotedStringLiterals: false }
  );
  try {
    db.exec("PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF");
    const attach = (file: string, schema: string) => {
      db.prepare(`ATTACH DATABASE ? AS ${schema}`).run(file);
    };
    attach(await folder(`cache-${hash(project).slice(0, 16)}`), "cache");
    const libraries: {
      schema: string;
      name: string;
      io: Source;
      medium?: string;
      origin: string;
    }[] = [];
    for (const name of names) {
      if (!Object.hasOwn(roots, label(name))) {
        throw new Error("Unknown reference library.");
      }
      const root = roots[name];
      const dir = await location(path.resolve(root.source));
      const storage = await disk(
        root.storage ?? profile.storage ?? base,
        sources
      );
      const schema = `idx${libraries.length}`;
      attach(
        await storage(
          `index-${hash(name, dir, ...(root.files ?? [])).slice(0, 20)}`
        ),
        schema
      );
      libraries.push({
        io: mount(dir, root.files),
        medium: root.medium,
        name,
        origin: root.origin ?? "unknown",
        schema,
      });
    }
    return {
      budget,
      db,
      libraries,
      prefer: profile.prefer ?? [],
      project,
      projects: [...new Set(["default", ...Object.keys(projects)])],
    };
  } catch (error) {
    db.close();
    throw error;
  }
};
export type Catalog = Awaited<ReturnType<typeof openCatalog>>;
export type Library = Catalog["libraries"][number];
