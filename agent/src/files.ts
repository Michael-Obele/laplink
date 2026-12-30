import { appendFileSync, closeSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { createHash } from "node:crypto";
import type { ResolvedRoot } from "./config.ts";
import { AgentStore, randomId, sha256Hex, type DeviceRow, type AuditRow, type UploadRow } from "./store.ts";
import { resolvePath, within, FileError } from "./pathjail.ts";

const CHUNK = 4 * 1024 * 1024;
const PREVIEW_MAX = 1024 * 1024;
const THUMB_MAX = 256 * 1024;
const UPLOAD_TTL = 24 * 60 * 60 * 1000;

export interface FileDeps {
  store: AgentStore;
  roots: Map<string, ResolvedRoot>;
  now: () => number;
  freeBytes?: (path: string) => number;
  commitRename?: (from: string, to: string) => void;
}
interface Ctx { action: string; path: string; bytes: number }

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
function fail(code: string, status: number, message: string): Response {
  return json({ error: code, message }, status);
}
function freeBytes(deps: FileDeps, path: string): number {
  if (deps.freeBytes) return deps.freeBytes(path);
  try {
    const stat = statfsSync(path as never) as unknown as { bavail: number | bigint; bsize: number | bigint };
    return Number(stat.bavail) * Number(stat.bsize);
  } catch { return Number.POSITIVE_INFINITY; }
}
function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Uint8Array);
  return hash.digest("hex");
}
function encodeCursor(offset: number): string { return Buffer.from(String(offset)).toString("base64url"); }
function decodeCursor(cursor: string | null): number {
  if (!cursor) return 0;
  const value = Number(Buffer.from(cursor, "base64url").toString("utf8"));
  return Number.isInteger(value) && value >= 0 ? value : 0;
}
function rootPath(ctx: Ctx, rootId: string, rel: string): string { return (ctx.path = rel ? `${rootId}:${rel}` : rootId); }
function auditRow(deps: FileDeps, device: DeviceRow, ctx: Ctx, result: string): AuditRow {
  return { device_id: device.id, path: ctx.path, action: ctx.action, bytes: ctx.bytes, result, created_at: deps.now() };
}
function auditOk(deps: FileDeps, device: DeviceRow, ctx: Ctx): void {
  try { deps.store.insertAudit(auditRow(deps, device, ctx, "ok")); } catch { /* read: audit is best effort */ }
}
function auditFailure(deps: FileDeps, device: DeviceRow, ctx: Ctx, code: string): void {
  try { deps.store.insertAudit(auditRow(deps, device, ctx, code)); } catch { /* already failing */ }
}
function mutation<T>(deps: FileDeps, device: DeviceRow, ctx: Ctx, fn: () => T): T {
  return deps.store.auditMutation(auditRow(deps, device, ctx, "ok"), fn);
}
function assertWritable(root: ResolvedRoot): void {
  if (!root.writable) throw new FileError("root_read_only", 403, "This root is read-only.");
}
async function bodyObject(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch { throw new FileError("bad_request", 400, "Malformed JSON body."); }
}
function str(value: unknown): string | null { return typeof value === "string" ? value : null; }
function num(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function uploadDir(deps: FileDeps, rootId: string, id: string): string {
  const root = deps.roots.get(rootId);
  return join(root ? root.path : tmpdir(), ".laplink-uploads", id);
}
function receivedRanges(raw: string): number[] {
  try { const parsed: unknown = JSON.parse(raw); return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === "number") : []; }
  catch { return []; }
}
function isHexHash(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value); }
function dirSize(path: string): number {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

export interface MoveDeps {
  rename?: (from: string, to: string) => void;
  copyFile?: (from: string, to: string) => void;
  unlink?: (path: string) => void;
}
export type MoveResult = "rename" | "copy";

// EXDEV means the two paths are on different filesystems; copy then unlink.
export function moveOrCopy(from: string, to: string, deps: MoveDeps = {}): MoveResult {
  const rename = deps.rename ?? renameSync;
  const copy = deps.copyFile ?? copyFileSync;
  const unlink = deps.unlink ?? ((path: string) => rmSync(path, { recursive: true, force: true }));
  try { rename(from, to); return "rename"; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    copy(from, to);
    unlink(from);
    return "copy";
  }
}

export interface CommitOptions extends MoveDeps { target: string; staged: string; trashPath: string | null }
export interface CommitOutcome { movedOriginalToTrash: boolean; result: MoveResult }

// Trash the original, then commit the staged file. A failed commit restores
// the original from trash so neither the file nor the upload session is lost.
export function commitStaged(opts: CommitOptions): CommitOutcome {
  let movedOriginalToTrash = false;
  if (opts.trashPath && existsSync(opts.target)) {
    moveOrCopy(opts.target, opts.trashPath, opts);
    movedOriginalToTrash = true;
  }
  try {
    const result = moveOrCopy(opts.staged, opts.target, opts);
    return { movedOriginalToTrash, result };
  } catch (error) {
    if (movedOriginalToTrash && opts.trashPath && existsSync(opts.trashPath) && !existsSync(opts.target)) {
      moveOrCopy(opts.trashPath, opts.target, opts);
    }
    throw error;
  }
}

export function remainingUploadBytes(total: number, received: number[]): number {
  const chunks = Math.ceil(total / CHUNK);
  let got = 0;
  for (const index of received) {
    if (!Number.isInteger(index) || index < 0 || index >= chunks) continue;
    got += index === chunks - 1 ? total - (chunks - 1) * CHUNK : CHUNK;
  }
  return Math.max(0, total - got);
}

function routeAction(path: string, method: string): string {
  if (path === "/files") return "list";
  if (path === "/files/stat") return "stat";
  if (path === "/files/download") return "download";
  if (path === "/files/thumbnail") return "thumbnail";
  if (path === "/files/preview") return "preview";
  if (path === "/files/uploads") return "upload_open";
  if (/^\/files\/uploads\/[^/]+\/chunks\//.test(path)) return "chunk";
  if (/^\/files\/uploads\/[^/]+\/complete$/.test(path)) return "complete";
  if (/^\/files\/uploads\/[^/]+$/.test(path)) return "stat";
  if (path === "/files/mkdir") return "mkdir";
  if (path === "/files/rename") return "rename";
  if (path === "/files/trash") return "trash";
  if (path === "/files/restore") return "restore";
  void method;
  return "bad_request";
}

// Seed the audit context before any path resolution so refusals name the
// attempted path and the route's action, never "" or bad_request.
async function seedContext(request: Request, path: string, ctx: Ctx): Promise<void> {
  ctx.action = routeAction(path, request.method);
  const q = new URL(request.url).searchParams;
  const rootId = q.get("root_id");
  let attempted = q.get("path") ?? q.get("from") ?? q.get("id");
  if (!attempted) {
    try {
      const body = await request.clone().json() as Record<string, unknown>;
      attempted = typeof body.path === "string" ? body.path : typeof body.from === "string" ? body.from : typeof body.id === "string" ? body.id : null;
    } catch { /* no JSON body */ }
  }
  if (!attempted) {
    const match = path.match(/^\/files\/uploads\/([^/]+)/);
    if (match) attempted = match[1];
  }
  ctx.path = attempted ? (rootId ? rootId + ":" + attempted : attempted) : (rootId ?? "");
}

export async function handleFiles(request: Request, path: string, deps: FileDeps, device: DeviceRow): Promise<Response> {
  const ctx: Ctx = { action: "bad_request", path: "", bytes: 0 };
  try {
    await seedContext(request, path, ctx);
    const url = new URL(request.url);
    const q = url.searchParams;

    if (path === "/files" && request.method === "GET") {
      const rootId = q.get("root_id");
      if (!rootId) throw new FileError("bad_request", 400, "root_id is required.");
      const resolved = resolvePath(deps.roots, rootId, q.get("path"), { existent: true });
      if (!statSync(resolved.abs).isDirectory()) throw new FileError("bad_request", 400, "path is not a folder.");
      ctx.action = "list"; rootPath(ctx, rootId!, resolved.rel);
      const entries = readdirSync(resolved.abs, { withFileTypes: true })
        .filter((e) => !e.name.startsWith(".laplink-"))
        .map((e) => {
          const full = join(resolved.abs, e.name);
          const st = statSync(full);
          return { name: e.name, type: e.isDirectory() ? "dir" : "file", size: e.isFile() ? st.size : 0, mtime_ms: Math.round(st.mtimeMs) };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const requested = q.get("limit") === null ? 1000 : Number(q.get("limit"));
      const limit = Math.min(5000, Math.max(1, Math.floor(Number.isFinite(requested) ? requested : 1000)));
      const offset = decodeCursor(q.get("cursor"));
      const page = entries.slice(offset, offset + limit);
      const next = offset + limit < entries.length ? encodeCursor(offset + limit) : null;
      auditOk(deps, device, ctx);
      return json({ entries: page, total_count: entries.length, next_cursor: next, root_id: rootId });
    }

    if (path === "/files/stat" && request.method === "GET") {
      const rootId = q.get("root_id");
      const resolved = resolvePath(deps.roots, rootId, q.get("path"), { existent: true });
      ctx.action = "stat"; rootPath(ctx, rootId!, resolved.rel);
      const st = statSync(resolved.abs);
      const body: Record<string, unknown> = {
        root_id: rootId, path: resolved.rel, size: st.size, mtime_ms: Math.round(st.mtimeMs), is_dir: st.isDirectory(),
      };
      if (st.isFile() && q.get("hash") === "1") {
        const key = [rootId!, resolved.rel, st.size, Math.round(st.mtimeMs)] as const;
        let hash = deps.store.getHash(...key);
        if (!hash) { hash = await sha256File(resolved.abs); deps.store.putHash(...key, hash); }
        body.sha256 = hash;
      }
      auditOk(deps, device, ctx);
      return json(body);
    }

    if (path === "/files/download" && request.method === "GET") {
      const rootId = q.get("root_id");
      const resolved = resolvePath(deps.roots, rootId, q.get("path"), { existent: true });
      if (!statSync(resolved.abs).isFile()) throw new FileError("bad_request", 400, "path is not a file.");
      ctx.action = "download"; rootPath(ctx, rootId!, resolved.rel);
      const st = statSync(resolved.abs);
      const size = st.size, mtime = Math.round(st.mtimeMs);
      const cached = deps.store.getHash(rootId!, resolved.rel, size, mtime);
      const etag = `"${size}-${mtime}"`;
      const headers: Record<string, string> = { "accept-ranges": "bytes", etag };
      if (cached) headers["x-homelink-sha256"] = cached;
      let range = request.headers.get("range");
      if (range && request.headers.get("if-range") && request.headers.get("if-range") !== etag) range = null;
      let start = 0, end = size - 1, status = 200;
      if (range) {
        const match = range.match(/^bytes=(\d+)-(\d*)$/);
        if (!match || Number(match[1]) >= size) {
          auditFailure(deps, device, ctx, "range_not_satisfiable");
          return json({ error: "range_not_satisfiable", message: "Range start is past the end of the file." }, 416, { "content-range": `bytes */${size}` });
        }
        start = Number(match[1]);
        if (match[2]) end = Math.min(Number(match[2]), size - 1);
        if (end < start) {
          auditFailure(deps, device, ctx, "range_not_satisfiable");
          return json({ error: "range_not_satisfiable", message: "Range end is before the start." }, 416, { "content-range": `bytes */${size}` });
        }
        status = 206;
        headers["content-range"] = `bytes ${start}-${end}/${size}`;
      }
      const length = end - start + 1;
      ctx.bytes = length;
      headers["content-length"] = String(length);
      auditOk(deps, device, ctx);
      return new Response(Bun.file(resolved.abs).slice(start, end + 1).stream(), { status, headers });
    }

    if (path === "/files/thumbnail" && request.method === "GET") {
      const rootId = q.get("root_id");
      const resolved = resolvePath(deps.roots, rootId, q.get("path"), { existent: true });
      if (!statSync(resolved.abs).isFile()) throw new FileError("unsupported_media_type", 415, "Not a raster image.");
      ctx.action = "thumbnail"; rootPath(ctx, rootId!, resolved.rel);
      const ext = extname(resolved.abs).toLowerCase();
      if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) throw new FileError("unsupported_media_type", 415, "Only JPEG, PNG and WebP thumbnails are supported.");
      const head = new Uint8Array(16);
      const fd = openSync(resolved.abs, "r");
      try { readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
      if (head[0] === 0x3c) throw new FileError("unsupported_media_type", 415, "SVG and HTML are never rendered inline.");
      const magick = findOnPath("magick");
      const convert = findOnPath("convert");
      if (!magick && !convert) throw new FileError("unsupported_media_type", 415, "No allowlisted image decoder is installed.");
      const tmp = mkdtempSync(join(tmpdir(), "laplink-thumb-"));
      const out = join(tmp, "thumb" + ext);
      try {
        const argv = magick ? [magick, "convert", resolved.abs, "-resize", "512x512>", "-strip", out] : [convert!, resolved.abs, "-resize", "512x512>", "-strip", out];
        const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
        const code = await proc.exited;
        if (code !== 0 || !existsSync(out)) throw new FileError("unsupported_media_type", 415, "The image could not be decoded.");
        const bytes = readFileSync(out);
        if (bytes.length > THUMB_MAX) throw new FileError("thumbnail_too_large", 413, "Thumbnail exceeds the 256 KiB cap.");
        ctx.bytes = bytes.length;
        auditOk(deps, device, ctx);
        const type = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
        return new Response(bytes, { status: 200, headers: { "content-type": type, "x-content-type-options": "nosniff" } });
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    }

    if (path === "/files/preview" && request.method === "GET") {
      const rootId = q.get("root_id");
      const resolved = resolvePath(deps.roots, rootId, q.get("path"), { existent: true });
      if (!statSync(resolved.abs).isFile()) throw new FileError("bad_request", 400, "path is not a file.");
      ctx.action = "preview"; rootPath(ctx, rootId!, resolved.rel);
      const ext = extname(resolved.abs).toLowerCase();
      if ([".html", ".htm", ".svg"].includes(ext)) throw new FileError("unsupported_media_type", 415, "HTML and SVG are never previewed inline.");
      const size = statSync(resolved.abs).size;
      if (size > PREVIEW_MAX) throw new FileError("preview_too_large", 413, "File is over the 1 MiB preview cap; download it instead.");
      const bytes = readFileSync(resolved.abs).subarray(0, PREVIEW_MAX);
      ctx.bytes = bytes.length;
      auditOk(deps, device, ctx);
      return new Response(bytes, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
    }

    if (path === "/files/uploads" && request.method === "POST") {
      const body = await bodyObject(request);
      const rootId = str(body.root_id);
      const wire = str(body.path);
      const total = num(body.total_bytes);
      const hash = body.sha256;
      if (!rootId || wire === null || total === null || total <= 0 || !isHexHash(hash)) throw new FileError("bad_request", 400, "root_id, path, total_bytes and sha256 are required.");
      const resolved = resolvePath(deps.roots, rootId, wire);
      assertWritable(resolved.root);
      ctx.action = "upload_open"; rootPath(ctx, rootId, resolved.rel);
      ctx.bytes = total;
      if (freeBytes(deps, dirname(resolved.abs)) < total) throw new FileError("insufficient_storage", 507, "Not enough free space for this upload.");
      const id = randomId();
      const dir = uploadDir(deps, rootId, id);
      const overwrite = body.overwrite === true;
      mutation(deps, device, ctx, () => {
        mkdirSync(dir, { recursive: true });
        deps.store.createUpload({ id, device_id: device.id, root_id: rootId, relative_path: resolved.rel, total_bytes: total, sha256: hash.toLowerCase(), received_ranges: "[]", overwrite, created_at: deps.now(), expires_at: deps.now() + UPLOAD_TTL });
      });
      return json({ id, root_id: rootId, path: resolved.rel, total_bytes: total, chunk_size: CHUNK, expires_at: deps.now() + UPLOAD_TTL });
    }

    const stateMatch = path.match(/^\/files\/uploads\/([^/]+)$/);
    const chunkMatch = path.match(/^\/files\/uploads\/([^/]+)\/chunks\/([^/]+)$/);
    const completeMatch = path.match(/^\/files\/uploads\/([^/]+)\/complete$/);

    if (stateMatch && request.method === "GET") {
      const upload = deps.store.getUpload(stateMatch[1]);
      if (!upload) throw new FileError("not_found", 404, "Upload session does not exist.");
      if (upload.device_id !== device.id) throw new FileError("upload_owner_mismatch", 403, "Only the owning device may resume this upload.");
      ctx.action = "stat"; rootPath(ctx, upload.root_id, upload.relative_path);
      if (deps.now() > upload.expires_at) {
        deps.store.deleteUpload(upload.id);
        rmSync(uploadDir(deps, upload.root_id, upload.id), { recursive: true, force: true });
        throw new FileError("upload_expired", 410, "Upload session expired.");
      }
      auditOk(deps, device, ctx);
      return json({ id: upload.id, root_id: upload.root_id, path: upload.relative_path, total_bytes: upload.total_bytes, received_ranges: receivedRanges(upload.received_ranges), expires_at: upload.expires_at });
    }

    if (chunkMatch && request.method === "PUT") {
      const upload = deps.store.getUpload(chunkMatch[1]);
      if (!upload) throw new FileError("not_found", 404, "Upload session does not exist.");
      if (upload.device_id !== device.id) throw new FileError("upload_owner_mismatch", 403, "Only the owning device may write chunks.");
      if (deps.now() > upload.expires_at) {
        deps.store.deleteUpload(upload.id); rmSync(uploadDir(deps, upload.root_id, upload.id), { recursive: true, force: true });
        throw new FileError("upload_expired", 410, "Upload session expired.");
      }
      const index = Number(chunkMatch[2]);
      const chunks = Math.ceil(upload.total_bytes / CHUNK);
      if (!Number.isInteger(index) || index < 0 || index >= chunks) throw new FileError("chunk_index_out_of_range", 400, "Chunk index is out of range.");
      const data = new Uint8Array(await request.arrayBuffer());
      if (data.length > CHUNK) throw new FileError("chunk_too_large", 413, "Chunk exceeds 4 MiB.");
      const expected = index === chunks - 1 ? upload.total_bytes - (chunks - 1) * CHUNK : CHUNK;
      if (data.length !== expected) throw new FileError("chunk_size_mismatch", 400, `Chunk ${index} must be exactly ${expected} bytes.`);
      ctx.action = "chunk"; rootPath(ctx, upload.root_id, upload.relative_path); ctx.bytes = data.length;
      if (freeBytes(deps, uploadDir(deps, upload.root_id, upload.id)) < remainingUploadBytes(upload.total_bytes, receivedRanges(upload.received_ranges))) throw new FileError("insufficient_storage", 507, "Not enough free space to store this chunk.");
      const received = [...new Set([...receivedRanges(upload.received_ranges), index])].sort((a, b) => a - b);
      mutation(deps, device, ctx, () => {
        mkdirSync(uploadDir(deps, upload.root_id, upload.id), { recursive: true });
        writeFileSync(join(uploadDir(deps, upload.root_id, upload.id), String(index)), data);
        deps.store.setUploadRanges(upload.id, received);
      });
      return json({ id: upload.id, index, received_ranges: received });
    }

    if (completeMatch && request.method === "POST") {
      const upload = deps.store.getUpload(completeMatch[1]);
      if (!upload) throw new FileError("not_found", 404, "Upload session does not exist.");
      if (upload.device_id !== device.id) throw new FileError("upload_owner_mismatch", 403, "Only the owning device may complete this upload.");
      if (deps.now() > upload.expires_at) {
        deps.store.deleteUpload(upload.id); rmSync(uploadDir(deps, upload.root_id, upload.id), { recursive: true, force: true });
        throw new FileError("upload_expired", 410, "Upload session expired.");
      }
      const chunks = Math.ceil(upload.total_bytes / CHUNK);
      const received = receivedRanges(upload.received_ranges);
      if (received.length !== chunks) throw new FileError("bad_request", 400, "Not all chunks have been received.");
      ctx.action = "complete"; rootPath(ctx, upload.root_id, upload.relative_path); ctx.bytes = upload.total_bytes;
      const dir = uploadDir(deps, upload.root_id, upload.id);
      const assembled = join(dir, "assembled");
      writeFileSync(assembled, new Uint8Array(0));
      for (let i = 0; i < chunks; i++) appendFileSync(assembled, readFileSync(join(dir, String(i))));
      const hash = await sha256File(assembled);
      if (hash !== upload.sha256) throw new FileError("bad_request", 400, "SHA-256 mismatch; resend the affected chunks.");
      const target = resolvePath(deps.roots, upload.root_id, upload.relative_path);
      assertWritable(target.root);
      if (existsSync(target.abs) && !upload.overwrite) throw new FileError("target_exists", 409, "Target exists and overwrite was not requested.");
      // Pre-checks are done; all filesystem work happens before the DB txn so
      // a failed audit insert can roll the filesystem back cleanly.
      const trashDir = join(target.root.path, ".laplink-trash");
      const trashPath = existsSync(target.abs) ? join(trashDir, randomId() + "-" + basename(target.abs)) : null;
      let outcome: CommitOutcome;
      try {
        mkdirSync(dirname(target.abs), { recursive: true });
        if (trashPath) mkdirSync(trashDir, { recursive: true });
        outcome = commitStaged({ target: target.abs, staged: assembled, trashPath, rename: deps.commitRename });
      } catch {
        throw new FileError("commit_failed", 500, "Commit failed; the original was restored and the upload stays resumable.");
      }
      try {
        mutation(deps, device, ctx, () => {
          if (trashPath && outcome.movedOriginalToTrash) {
            const st = statSync(trashPath);
            deps.store.createTrash({ id: randomId(), root_id: target.root.id, origin_path: target.rel, trash_path: trashPath, device_id: device.id, size_bytes: st.isDirectory() ? dirSize(trashPath) : st.size, created_at: deps.now() });
          }
          deps.store.deleteUpload(upload.id);
          rmSync(dir, { recursive: true, force: true });
          const st = statSync(target.abs);
          deps.store.putHash(target.root.id, target.rel, st.size, Math.round(st.mtimeMs), hash);
        });
      } catch (error) {
        if (existsSync(target.abs)) moveOrCopy(target.abs, assembled);
        if (outcome.movedOriginalToTrash && trashPath && existsSync(trashPath)) moveOrCopy(trashPath, target.abs);
        throw error;
      }
      return json({ committed: true, path: target.rel, sha256: hash });
    }

    if (path === "/files/mkdir" && request.method === "POST") {
      const body = await bodyObject(request);
      const rootId = str(body.root_id), wire = str(body.path);
      if (!rootId || wire === null) throw new FileError("bad_request", 400, "root_id and path are required.");
      const resolved = resolvePath(deps.roots, rootId, wire);
      assertWritable(resolved.root);
      ctx.action = "mkdir"; rootPath(ctx, rootId, resolved.rel);
      if (existsSync(resolved.abs)) throw new FileError("conflict", 409, "Target already exists.");
      mutation(deps, device, ctx, () => mkdirSync(resolved.abs));
      return json({ created: true, path: resolved.rel });
    }

    if (path === "/files/rename" && request.method === "POST") {
      const body = await bodyObject(request);
      const rootId = str(body.root_id), fromWire = str(body.from), toWire = str(body.to);
      if (!rootId || fromWire === null || toWire === null) throw new FileError("bad_request", 400, "root_id, from and to are required.");
      const from = resolvePath(deps.roots, rootId, fromWire, { existent: true });
      const to = resolvePath(deps.roots, rootId, toWire);
      if (!from.root.writable) throw new FileError("insufficient_scope", 403, "Rename requires a write root.");
      ctx.action = "rename"; rootPath(ctx, rootId, from.rel); ctx.path += "->" + to.rel;
      if (existsSync(to.abs)) throw new FileError("conflict", 409, "Target already exists.");
      mutation(deps, device, ctx, () => { mkdirSync(dirname(to.abs), { recursive: true }); renameSync(from.abs, to.abs); });
      return json({ renamed: true, from: from.rel, to: to.rel });
    }

    if (path === "/files/trash" && request.method === "POST") {
      const body = await bodyObject(request);
      const rootId = str(body.root_id), wire = str(body.path);
      if (!rootId || wire === null) throw new FileError("bad_request", 400, "root_id and path are required.");
      const resolved = resolvePath(deps.roots, rootId, wire, { existent: true });
      assertWritable(resolved.root);
      ctx.action = "trash"; rootPath(ctx, rootId, resolved.rel);
      const st = statSync(resolved.abs);
      ctx.bytes = st.isDirectory() ? dirSize(resolved.abs) : st.size;
      const id = randomId();
      const trashDir = join(resolved.root.path, ".laplink-trash");
      const trashPath = join(trashDir, id + "-" + basename(resolved.abs));
      mutation(deps, device, ctx, () => {
        mkdirSync(trashDir, { recursive: true });
        renameSync(resolved.abs, trashPath);
        deps.store.createTrash({ id, root_id: rootId, origin_path: resolved.rel, trash_path: trashPath, device_id: device.id, size_bytes: ctx.bytes, created_at: deps.now() });
      });
      return json({ id, path: resolved.rel, trashed: true });
    }

    if (path === "/files/restore" && request.method === "POST") {
      const body = await bodyObject(request);
      const id = str(body.id);
      if (!id) throw new FileError("bad_request", 400, "trash entry id is required.");
      const entry = deps.store.getTrash(id);
      if (!entry) throw new FileError("not_found", 404, "Trash entry does not exist.");
      const root = deps.roots.get(entry.root_id);
      if (!root) throw new FileError("not_found", 404, "Root for this trash entry is gone.");
      ctx.action = "restore"; rootPath(ctx, entry.root_id, entry.origin_path);
      assertWritable(root);
      let origin: ReturnType<typeof resolvePath>;
      try { origin = resolvePath(deps.roots, entry.root_id, entry.origin_path); }
      catch (error) {
        if (error instanceof FileError && error.code === "path_outside_root") throw new FileError("restore_origin_gone", 404, "The origin is outside the root.");
        throw error;
      }
      const parent = dirname(origin.abs);
      if (!existsSync(parent) || !within(root.path, parent) || !existsSync(entry.trash_path)) throw new FileError("restore_origin_gone", 404, "The origin parent is gone or outside the root.");
      if (existsSync(origin.abs)) throw new FileError("restore_collision", 409, "The origin path is already occupied.");
      mutation(deps, device, ctx, () => { renameSync(entry.trash_path, origin.abs); deps.store.deleteTrash(id); });
      return json({ restored: true, path: entry.origin_path });
    }

    return fail("not_found", 404, "No such file route.");
  } catch (error) {
    if (error instanceof FileError) {
      auditFailure(deps, device, ctx, error.code);
      return fail(error.code, error.status, error.message);
    }
    if (error instanceof Error && (error as { code?: string }).code === "audit_unavailable") {
      return fail("audit_unavailable", 503, "Audit insert failed; mutation was refused before it happened.");
    }
    throw error;
  }
}