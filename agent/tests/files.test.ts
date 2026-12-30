import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auth, cleanup, makeConfig, seedDevice, start, tempDir } from "./helpers.ts";
import { moveOrCopy, remainingUploadBytes } from "../src/files.ts";

const CHUNK = 4 * 1024 * 1024;

function env(auditFailure = false, options: Parameters<typeof start>[1] = {}) {
  const dir = tempDir();
  const readRoot = join(dir, "read-root");
  const writeRoot = join(dir, "write-root");
  mkdirSync(readRoot, { recursive: true });
  mkdirSync(writeRoot, { recursive: true });
  const config = makeConfig(dir, { roots: [{ id: "docs", path: readRoot }], write_roots: [{ id: "drop", path: writeRoot }] });
  const running = start(config, { auditFailure, ...options });
  const device = seedDevice(running.store, ["read", "write"]);
  return { dir, readRoot, writeRoot, ...running, headers: auth(device.token), device };
}

async function api(base: string, headers: Record<string, string>, path: string, init?: RequestInit) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } });
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { response, body, text };
}

async function openUpload(base: string, headers: Record<string, string>, path: string, content: Uint8Array, overwrite = false) {
  const hash = createHash("sha256").update(content).digest("hex");
  const opened = await api(base, headers, "/files/uploads", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ root_id: "drop", path, total_bytes: content.length, sha256: hash, overwrite }),
  });
  expect(opened.response.status).toBe(200);
  return { id: (opened.body as Record<string, unknown>).id as string, hash };
}

async function sendChunk(base: string, headers: Record<string, string>, id: string, index: number, data: Uint8Array) {
  return api(base, headers, `/files/uploads/${id}/chunks/${index}`, { method: "PUT", body: data as unknown as BodyInit });
}

test("path jail refuses .., absolute, backslash and symlink escapes and audit-logs them", async () => {
  const e = env();
  try {
    const outside = join(e.dir, "outside.txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(e.readRoot, "escape"));
    const badPaths = ["../outside.txt", "/etc/passwd", "docs\\file.txt", "escape", "CON", "trailing."];
    for (const path of badPaths) {
      const result = await api(e.base, e.headers, `/files?root_id=docs&path=${encodeURIComponent(path)}`);
      expect(result.response.status).toBe(403);
      expect(result.body).toMatchObject({ error: "path_outside_root" });
    }
    const exported = await api(e.base, e.headers, "/audit/export");
    expect(Number(exported.response.headers.get("x-total-count"))).toBeGreaterThanOrEqual(badPaths.length);
    const rows = exported.text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { action: string; path: string; result: string });
    const escapeRow = rows.find((row) => row.path.includes("escape"));
    expect(escapeRow).toBeDefined();
    expect(escapeRow!.action).toBe("list");
    expect(escapeRow!.result).toBe("path_outside_root");
    expect(rows.some((row) => row.action === "bad_request" || row.path === "")).toBe(false);
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("5000-file folder lists across pages with no duplicates or skips", async () => {
  const e = env();
  try {
    for (let i = 0; i < 5000; i++) writeFileSync(join(e.readRoot, "f" + String(i).padStart(5, "0") + ".txt"), "x");
    const names: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url = "/files?root_id=docs&limit=1000" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      const result = await api(e.base, e.headers, url);
      expect(result.response.status).toBe(200);
      const body = result.body as { entries: Array<{ name: string }>; total_count: number; next_cursor: string | null };
      expect(body.total_count).toBe(5000);
      names.push(...body.entries.map((entry) => entry.name));
      cursor = body.next_cursor;
      pages++;
    } while (cursor && pages < 20);
    expect(names.length).toBe(5000);
    expect(new Set(names).size).toBe(5000);
    expect(names[0]).toBe("f00000.txt");
    expect(names[4999]).toBe("f04999.txt");
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("stat hash=1 computes and caches; download header appears only on a cache hit", async () => {
  const e = env();
  try {
    const content = Buffer.from("laplink-hash-fixture");
    writeFileSync(join(e.readRoot, "hash.txt"), content);
    const first = await api(e.base, e.headers, "/files/download?root_id=docs&path=hash.txt");
    expect(first.response.status).toBe(200);
    expect(first.response.headers.get("x-homelink-sha256")).toBeNull();
    const stat = await api(e.base, e.headers, "/files/stat?root_id=docs&path=hash.txt&hash=1");
    const expected = createHash("sha256").update(content).digest("hex");
    expect((stat.body as { sha256: string }).sha256).toBe(expected);
    const second = await api(e.base, e.headers, "/files/download?root_id=docs&path=hash.txt");
    expect(second.response.headers.get("x-homelink-sha256")).toBe(expected);
    writeFileSync(join(e.readRoot, "hash.txt"), "changed");
    const third = await api(e.base, e.headers, "/files/download?root_id=docs&path=hash.txt");
    expect(third.response.headers.get("x-homelink-sha256")).toBeNull();
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("download returns 206 with Content-Range and 416 for an unsatisfiable range", async () => {
  const e = env();
  try {
    writeFileSync(join(e.readRoot, "range.bin"), "0123456789");
    const partial = await api(e.base, e.headers, "/files/download?root_id=docs&path=range.bin", { headers: { range: "bytes=2-5" } });
    expect(partial.response.status).toBe(206);
    expect(partial.response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(partial.response.headers.get("accept-ranges")).toBe("bytes");
    expect(partial.text).toBe("2345");
    const whole = await api(e.base, e.headers, "/files/download?root_id=docs&path=range.bin");
    expect(whole.response.status).toBe(200);
    expect(whole.text).toBe("0123456789");
    const bad = await api(e.base, e.headers, "/files/download?root_id=docs&path=range.bin", { headers: { range: "bytes=99-100" } });
    expect(bad.response.status).toBe(416);
    expect(bad.response.headers.get("content-range")).toBe("bytes */10");
    expect(bad.body).toMatchObject({ error: "range_not_satisfiable" });
    const reversed = await api(e.base, e.headers, "/files/download?root_id=docs&path=range.bin", { headers: { range: "bytes=5-2" } });
    expect(reversed.response.status).toBe(416);
    expect(reversed.body).toMatchObject({ error: "range_not_satisfiable" });
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("thumbnail refuses SVG/HTML and re-encodes JPEG with nosniff; preview serves text only", async () => {
  const e = env();
  try {
    writeFileSync(join(e.readRoot, "pic.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    writeFileSync(join(e.readRoot, "page.html"), "<h1>hi</h1>");
    writeFileSync(join(e.readRoot, "note.txt"), "hello preview");
    for (const path of ["pic.svg", "page.html", "pic.svg"]) {
      const result = await api(e.base, e.headers, `/files/thumbnail?root_id=docs&path=${path}`);
      expect(result.response.status).toBe(415);
      expect(result.body).toMatchObject({ error: "unsupported_media_type" });
    }
    const jpeg = join(e.readRoot, "photo.jpg");
    const made = Bun.spawnSync(["convert", "-size", "12x12", "xc:red", jpeg], { stdout: "ignore", stderr: "pipe" });
    expect(made.exitCode).toBe(0);
    const thumb = await api(e.base, e.headers, "/files/thumbnail?root_id=docs&path=photo.jpg");
    expect(thumb.response.status).toBe(200);
    expect(thumb.response.headers.get("content-type")).toBe("image/jpeg");
    expect(thumb.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(thumb.text.length).toBeGreaterThan(0);
    const htmlPreview = await api(e.base, e.headers, "/files/preview?root_id=docs&path=page.html");
    expect(htmlPreview.response.status).toBe(415);
    const preview = await api(e.base, e.headers, "/files/preview?root_id=docs&path=note.txt");
    expect(preview.response.status).toBe(200);
    expect(preview.response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(preview.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(preview.text).toBe("hello preview");
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("20 MiB upload verifies, corrupted chunk is rejected, target_exists and overwrite-to-trash work", async () => {
  const e = env();
  try {
    const content = new Uint8Array(20 * 1024 * 1024);
    for (let i = 0; i < content.length; i++) content[i] = i % 251;
    const { id, hash } = await openUpload(e.base, e.headers, "big.bin", content);
    const chunks = content.length / CHUNK;
    for (let i = 0; i < chunks; i++) {
      const sent = await sendChunk(e.base, e.headers, id, i, content.subarray(i * CHUNK, (i + 1) * CHUNK));
      expect(sent.response.status).toBe(200);
    }
    const state = await api(e.base, e.headers, `/files/uploads/${id}`);
    expect((state.body as { received_ranges: number[] }).received_ranges).toEqual([0, 1, 2, 3, 4]);
    const corrupted = new Uint8Array(CHUNK).fill(7);
    expect((await sendChunk(e.base, e.headers, id, 0, corrupted)).response.status).toBe(200);
    const rejected = await api(e.base, e.headers, `/files/uploads/${id}/complete`, { method: "POST" });
    expect(rejected.response.status).toBe(400);
    expect(rejected.text).toContain("SHA-256 mismatch");
    expect((await sendChunk(e.base, e.headers, id, 0, content.subarray(0, CHUNK))).response.status).toBe(200);
    const committed = await api(e.base, e.headers, `/files/uploads/${id}/complete`, { method: "POST" });
    expect(committed.response.status).toBe(200);
    expect((committed.body as { sha256: string }).sha256).toBe(hash);
    expect(Buffer.from(readFileSync(join(e.writeRoot, "big.bin"))).equals(Buffer.from(content))).toBe(true);

    const blocked = await openUpload(e.base, e.headers, "big.bin", content);
    for (let i = 0; i < chunks; i++) await sendChunk(e.base, e.headers, blocked.id, i, content.subarray(i * CHUNK, (i + 1) * CHUNK));
    const exists = await api(e.base, e.headers, `/files/uploads/${blocked.id}/complete`, { method: "POST" });
    expect(exists.response.status).toBe(409);
    expect(exists.body).toMatchObject({ error: "target_exists" });
    expect(Buffer.from(readFileSync(join(e.writeRoot, "big.bin"))).equals(Buffer.from(content))).toBe(true);

    const overwrite = await openUpload(e.base, e.headers, "big.bin", content, true);
    for (let i = 0; i < chunks; i++) await sendChunk(e.base, e.headers, overwrite.id, i, content.subarray(i * CHUNK, (i + 1) * CHUNK));
    expect((await api(e.base, e.headers, `/files/uploads/${overwrite.id}/complete`, { method: "POST" })).response.status).toBe(200);
    const trash = await api(e.base, e.headers, "/audit/export");
    expect(trash.text).toContain("complete");
    expect(existsSync(join(e.writeRoot, ".laplink-trash"))).toBe(true);
  } finally { e.agent.stop(); cleanup(e.dir); }
}, 60_000);

test("mkdir, rename, trash and restore preserve bytes and refuse collisions", async () => {
  const e = env();
  try {
    const created = await api(e.base, e.headers, "/files/mkdir", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "folder" }),
    });
    expect(created.response.status).toBe(200);
    expect(existsSync(join(e.writeRoot, "folder"))).toBe(true);
    const conflict = await api(e.base, e.headers, "/files/mkdir", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "folder" }),
    });
    expect(conflict.body).toMatchObject({ error: "conflict" });
    const bytes = Buffer.from("restore-me-byte-identical");
    writeFileSync(join(e.writeRoot, "folder", "item.bin"), bytes);
    const renamed = await api(e.base, e.headers, "/files/rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", from: "folder/item.bin", to: "folder/renamed.bin" }),
    });
    expect(renamed.response.status).toBe(200);
    writeFileSync(join(e.readRoot, "read-only.txt"), "do not move me");
    const readOnlyRename = await api(e.base, e.headers, "/files/rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "docs", from: "read-only.txt", to: "moved.txt" }),
    });
    expect(readOnlyRename.response.status).toBe(403);
    expect(readOnlyRename.body).toMatchObject({ error: "insufficient_scope" });
    expect(existsSync(join(e.readRoot, "read-only.txt"))).toBe(true);

    const trashed = await api(e.base, e.headers, "/files/trash", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "folder/renamed.bin" }),
    });
    expect(trashed.response.status).toBe(200);
    const id = (trashed.body as { id: string }).id;
    expect(existsSync(join(e.writeRoot, "folder", "renamed.bin"))).toBe(false);
    const restored = await api(e.base, e.headers, "/files/restore", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }),
    });
    expect(restored.response.status).toBe(200);
    expect(Buffer.from(readFileSync(join(e.writeRoot, "folder", "renamed.bin"))).equals(bytes)).toBe(true);

    const trashed2 = await api(e.base, e.headers, "/files/trash", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "folder/renamed.bin" }),
    });
    const id2 = (trashed2.body as { id: string }).id;
    writeFileSync(join(e.writeRoot, "folder", "renamed.bin"), "occupying");
    const collision = await api(e.base, e.headers, "/files/restore", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: id2 }),
    });
    expect(collision.response.status).toBe(409);
    expect(collision.body).toMatchObject({ error: "restore_collision" });
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("audit failure is fail-closed and export reports the exact count", async () => {
  const dir = tempDir();
  const root = join(dir, "root");
  mkdirSync(root, { recursive: true });
  const config = makeConfig(dir, { roots: [], write_roots: [{ id: "drop", path: root }] });
  const failing = start(config, { auditFailure: true });
  try {
    const device = seedDevice(failing.store, ["read", "write"]);
    const result = await api(failing.base, auth(device.token), "/files/mkdir", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ root_id: "drop", path: "refused" }),
    });
    expect(result.response.status).toBe(503);
    expect(result.body).toMatchObject({ error: "audit_unavailable" });
    expect(existsSync(join(root, "refused"))).toBe(false);
  } finally { failing.agent.stop(); cleanup(dir); }

  const e = env();
  try {
    const calls: Array<[string, string]> = [
      ["/files?root_id=docs", "list"],
      ["/files?root_id=docs&path=../x", "path_outside_root"],
      ["/files/mkdir", "bad_request"],
    ];
    await api(e.base, e.headers, calls[0][0]);
    await api(e.base, e.headers, calls[1][0]);
    await api(e.base, e.headers, calls[2][0], { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    const exported = await api(e.base, e.headers, "/audit/export");
    const header = Number(exported.response.headers.get("x-total-count"));
    const rows = exported.text.trim().split("\n").filter(Boolean);
    expect(header).toBe(3);
    expect(rows.length).toBe(3);
    expect(exported.text).toContain("path_outside_root");
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("upload chunks are owner-scoped and read tokens cannot write", async () => {
  const e = env();
  try {
    const content = new Uint8Array(CHUNK);
    const { id } = await openUpload(e.base, e.headers, "owned.bin", content);
    const other = seedDevice(e.store, ["read", "write"], "other");
    const mismatch = await sendChunk(e.base, auth(other.token), id, 0, content);
    expect(mismatch.response.status).toBe(403);
    expect(mismatch.body).toMatchObject({ error: "upload_owner_mismatch" });
    const reader = seedDevice(e.store, ["read"], "reader");
    const refused = await api(e.base, auth(reader.token), "/files/mkdir", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ root_id: "drop", path: "nope" }),
    });
    expect(refused.response.status).toBe(403);
    expect(refused.body).toMatchObject({ error: "insufficient_scope" });
    const wrongIndex = await sendChunk(e.base, e.headers, id, 1, content);
    expect(wrongIndex.body).toMatchObject({ error: "chunk_index_out_of_range" });
    const wrongSize = await sendChunk(e.base, e.headers, id, 0, content.subarray(0, 10));
    expect(wrongSize.body).toMatchObject({ error: "chunk_size_mismatch" });
  } finally { e.agent.stop(); cleanup(e.dir); }
});
test("a 64 MiB range download returns just the slice with the right Content-Range", async () => {
  const e = env();
  try {
    const big = join(e.readRoot, "big64.bin");
    const made = Bun.spawnSync(["truncate", "-s", "64M", big], { stdout: "ignore", stderr: "pipe" });
    expect(made.exitCode).toBe(0);
    const result = await api(e.base, e.headers, "/files/download?root_id=docs&path=big64.bin", { headers: { range: "bytes=100-199" } });
    expect(result.response.status).toBe(206);
    expect(result.response.headers.get("content-range")).toBe("bytes 100-199/67108864");
    expect(result.response.headers.get("content-length")).toBe("100");
    expect(result.text.length).toBe(100);
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("EXDEV falls back to copy; a failed commit restores the original and keeps the session", async () => {
  const dir = tempDir();
  try {
    const from = join(dir, "from.bin"), to = join(dir, "to.bin");
    writeFileSync(from, "payload");
    let sawExdev = false;
    const result = moveOrCopy(from, to, {
      rename: () => {
        sawExdev = true;
        throw Object.assign(new Error("cross device"), { code: "EXDEV" });
      },
    });
    expect(sawExdev).toBe(true);
    expect(result).toBe("copy");
    expect(readFileSync(to, "utf8")).toBe("payload");
    expect(existsSync(from)).toBe(false);
    expect(remainingUploadBytes(10 * 1024 * 1024, [0])).toBe(6 * 1024 * 1024);
  } finally { cleanup(dir); }

  let calls = 0;
  const e = env(false, {
    commitRename: (from, to) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error("injected failure"), { code: "EIO" });
      renameSync(from, to);
    },
  });
  try {
    const original = join(e.writeRoot, "orig.bin");
    writeFileSync(original, "original-bytes");
    const content = new Uint8Array(CHUNK).fill(3);
    const { id } = await openUpload(e.base, e.headers, "orig.bin", content, true);
    expect((await sendChunk(e.base, e.headers, id, 0, content)).response.status).toBe(200);
    const failed = await api(e.base, e.headers, "/files/uploads/" + id + "/complete", { method: "POST" });
    expect(failed.response.status).toBe(500);
    expect(failed.body).toMatchObject({ error: "commit_failed" });
    expect(readFileSync(original, "utf8")).toBe("original-bytes");
    const state = await api(e.base, e.headers, "/files/uploads/" + id);
    expect(state.response.status).toBe(200);
    expect((state.body as { received_ranges: number[] }).received_ranges).toEqual([0]);
    const exported = await api(e.base, e.headers, "/audit/export");
    expect(exported.text).toContain("commit_failed");
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("free-space checks use the staging filesystem and the remaining bytes", async () => {
  const dir = tempDir();
  const root = join(dir, "root");
  mkdirSync(root, { recursive: true });
  let quota = 1024 * 1024 * 1024;
  const config = makeConfig(dir, { write_roots: [{ id: "drop", path: root }] });
  const running = start(config, { freeBytes: () => quota });
  const device = seedDevice(running.store, ["read", "write"]);
  const headers = auth(device.token);
  try {
    const content = new Uint8Array(1024);
    const hash = createHash("sha256").update(content).digest("hex");
    const opened = await api(running.base, headers, "/files/uploads", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "quota.bin", total_bytes: 1024, sha256: hash }),
    });
    expect(opened.response.status).toBe(200);
    const id = (opened.body as Record<string, unknown>).id as string;
    quota = 1;
    const put = await sendChunk(running.base, headers, id, 0, content);
    expect(put.response.status).toBe(507);
    expect(put.body).toMatchObject({ error: "insufficient_storage" });
    const blocked = await api(running.base, headers, "/files/uploads", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "blocked.bin", total_bytes: 1024, sha256: hash }),
    });
    expect(blocked.response.status).toBe(507);
    expect(blocked.body).toMatchObject({ error: "insufficient_storage" });
  } finally { running.agent.stop(); cleanup(dir); }
});

test("restore refuses a read-only root and maps origin escapes to restore_origin_gone", async () => {
  const e = env();
  try {
    const roTrashDir = join(e.readRoot, ".laplink-trash");
    mkdirSync(roTrashDir, { recursive: true });
    const roTrash = join(roTrashDir, "ro.txt");
    writeFileSync(roTrash, "ro");
    e.store.createTrash({ id: "tr-ro", root_id: "docs", origin_path: "ro.txt", trash_path: roTrash, device_id: e.device.id, size_bytes: 2, created_at: e.store.now() });
    const ro = await api(e.base, e.headers, "/files/restore", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "tr-ro" }),
    });
    expect(ro.response.status).toBe(403);
    expect(ro.body).toMatchObject({ error: "root_read_only" });
    expect(existsSync(roTrash)).toBe(true);

    const trashDir = join(e.writeRoot, ".laplink-trash");
    mkdirSync(trashDir, { recursive: true });
    const away = join(trashDir, "away.txt");
    writeFileSync(away, "away");
    e.store.createTrash({ id: "tr-away", root_id: "drop", origin_path: "../outside.txt", trash_path: away, device_id: e.device.id, size_bytes: 4, created_at: e.store.now() });
    const gone = await api(e.base, e.headers, "/files/restore", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "tr-away" }),
    });
    expect(gone.response.status).toBe(404);
    expect(gone.body).toMatchObject({ error: "restore_origin_gone" });
    expect(existsSync(away)).toBe(true);
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("a name starting with .. stays inside the root", async () => {
  const e = env();
  try {
    writeFileSync(join(e.readRoot, "..foo.txt"), "dotdot-prefix");
    const list = await api(e.base, e.headers, "/files?root_id=docs");
    expect((list.body as { entries: Array<{ name: string }> }).entries.map((entry) => entry.name)).toContain("..foo.txt");
    const download = await api(e.base, e.headers, "/files/download?root_id=docs&path=..foo.txt");
    expect(download.response.status).toBe(200);
    expect(download.text).toBe("dotdot-prefix");
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("GET upload state expires a session and deletes its staged chunks", async () => {
  const dir = tempDir();
  const root = join(dir, "root");
  mkdirSync(root, { recursive: true });
  let clock = Date.now();
  const config = makeConfig(dir, { write_roots: [{ id: "drop", path: root }] });
  const running = start(config, { now: () => clock });
  const device = seedDevice(running.store, ["read", "write"]);
  const headers = auth(device.token);
  try {
    const content = new Uint8Array(16).fill(9);
    const { id } = await openUpload(running.base, headers, "expire.bin", content);
    const staged = join(root, ".laplink-uploads", id);
    expect(existsSync(staged)).toBe(true);
    clock += 25 * 60 * 60 * 1000;
    const expired = await api(running.base, headers, "/files/uploads/" + id);
    expect(expired.response.status).toBe(410);
    expect(expired.body).toMatchObject({ error: "upload_expired" });
    expect(existsSync(staged)).toBe(false);
    const again = await api(running.base, headers, "/files/uploads/" + id);
    expect(again.response.status).toBe(404);
    expect(again.body).toMatchObject({ error: "not_found" });
  } finally { running.agent.stop(); cleanup(dir); }
});
test("a failed audit insert after a staged commit rolls the filesystem back", async () => {
  const e = env(true);
  try {
    const original = join(e.writeRoot, "rollback.bin");
    writeFileSync(original, "keep-me");
    // Seed the session directly: opening an upload is itself audited, so it
    // cannot succeed on an agent whose audit insert is forced to fail.
    const content = new Uint8Array(CHUNK).fill(5);
    const id = "up_rollback";
    const staged = join(e.writeRoot, ".laplink-uploads", id);
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, "0"), content);
    e.store.createUpload({ id, device_id: e.device.id, root_id: "drop", relative_path: "rollback.bin", total_bytes: content.length, sha256: createHash("sha256").update(content).digest("hex"), received_ranges: "[0]", overwrite: true, created_at: e.store.now(), expires_at: e.store.now() + 24 * 60 * 60 * 1000 });
    const failed = await api(e.base, e.headers, "/files/uploads/" + id + "/complete", { method: "POST" });
    expect(failed.response.status).toBe(503);
    expect(failed.body).toMatchObject({ error: "audit_unavailable" });
    expect(readFileSync(original, "utf8")).toBe("keep-me");
    const state = await api(e.base, e.headers, "/files/uploads/" + id);
    expect(state.response.status).toBe(200);
    expect((state.body as { received_ranges: number[] }).received_ranges).toEqual([0]);
  } finally { e.agent.stop(); cleanup(e.dir); }
});

test("audit sink is an observer: DB row still lands when the sink throws", async () => {
  const dir = tempDir();
  const root = join(dir, "root");
  mkdirSync(root, { recursive: true });
  const config = makeConfig(dir, { roots: [{ id: "docs", path: root }] });
  const running = start(config, { auditSink: () => { throw new Error("sink down"); } });
  const device = seedDevice(running.store, ["read"]);
  try {
    expect((await api(running.base, auth(device.token), "/files?root_id=docs")).response.status).toBe(200);
    const exported = await api(running.base, auth(device.token), "/audit/export");
    const rows = exported.text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { action: string });
    expect(rows.some((row) => row.action === "list")).toBe(true);
  } finally { running.agent.stop(); cleanup(dir); }
});