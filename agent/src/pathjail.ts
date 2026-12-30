import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ResolvedRoot } from "./config.ts";

export class FileError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message); this.name = "FileError";
  }
}

export interface ResolvedPath { root: ResolvedRoot; abs: string; rel: string }

const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

// Realpath of the deepest existing ancestor, with the missing tail re-attached.
function canonicalAllowMissing(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  let current = path;
  const tail: string[] = [];
  for (;;) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(basename(current));
    current = parent;
    if (existsSync(current)) {
      let real = realpathSync.native(current);
      for (const part of tail) {
        const candidate = join(real, part);
        try {
          if (lstatSync(candidate).isSymbolicLink()) real = resolve(dirname(candidate), readlinkSync(candidate));
          else real = realpathSync.native(candidate);
        } catch { real = candidate; }
      }
      return real;
    }
  }
  return resolve(path);
}

export function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

export function resolvePath(roots: Map<string, ResolvedRoot>, rootId: string | null | undefined, wirePath: string | null | undefined, options: { existent?: boolean } = {}): ResolvedPath {
  const outside = () => new FileError("path_outside_root", 403, "Path escapes the allowlisted root.");
  if (roots.size === 0) throw new FileError("no_roots_configured", 503, "No roots are configured on this agent.");
  const root = rootId ? roots.get(rootId) : undefined;
  if (!root) throw new FileError("not_found", 404, "Unknown root_id.");
  const raw = wirePath ?? "";
  if (raw.includes("\\") || isAbsolute(raw)) throw outside();
  if (raw.startsWith("/")) throw outside();
  const segments: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") throw outside();
    if (segment.includes(":") || segment.endsWith(".") || segment.endsWith(" ") || WINDOWS_RESERVED.test(segment)) throw outside();
    segments.push(segment);
  }
  const rel = segments.join("/");
  const target = segments.length ? join(root.path, ...segments) : root.path;
  const abs = canonicalAllowMissing(target);
  if (!within(root.path, abs)) throw outside();
  if (options.existent && !existsSync(abs)) throw new FileError("not_found", 404, "Path does not exist.");
  return { root, abs, rel };
}
