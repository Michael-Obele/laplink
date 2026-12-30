import { expect, test } from "bun:test";
import { join } from "node:path";
import { auth, cleanup, makeConfig, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { authorize } from "../src/index.ts";
import { TASK3_ROUTES, TASK4_ROUTES, ARCHITECTURE_ROUTES } from "../src/routes.ts";

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await Bun.sleep(20);
  }
  return predicate();
}

const INDEX_HTML = "<!doctype html><html><body>fixture-index</body></html>";
const PAIR_HTML = "<!doctype html><html><body>fixture-pair</body></html>";

function makeStaticFixture(): string {
  const dir = tempDir("laplink-static-");
  writeFile(join(dir, "index.html"), INDEX_HTML);
  writeFile(join(dir, "pair.html"), PAIR_HTML);
  writeFile(join(dir, "sw.js"), "// fixture sw\n");
  writeFile(join(dir, "manifest.webmanifest"), '{"name":"fixture"}');
  writeFile(join(dir, "_app/immutable/entry/app.js"), "console.log('fixture');\n");
  writeFile(join(dir, "_app/version.json"), '{"version":"fixture"}');
  writeFile(join(dir, "assets/style.css"), "body{}\n");
  writeFile(join(dir, "assets/icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'></svg>");
  writeFile(join(dir, "assets/notes.txt"), "notes\n");
  writeFile(join(dir, "assets/pic.png"), new Uint8Array([137, 80, 78, 71]));
  writeFile(join(dir, "assets/favicon.ico"), new Uint8Array([0, 0, 1, 0]));
  writeFile(join(dir, "assets/font.woff2"), new Uint8Array([119, 79, 70, 50]));
  writeFile(join(dir, "assets/data.bin"), new Uint8Array([1, 2, 3]));
  return dir;
}

test("GET / serves injected staticDir index.html, reread per request", async () => {
  const dir = tempDir();
  const staticDir = makeStaticFixture();
  const { agent, base } = start(makeConfig(dir), { staticDir });
  try {
    const response = await fetch(base + "/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("cache-control")).toContain("no-cache");
    expect(await response.text()).toBe(INDEX_HTML);
    writeFile(join(staticDir, "index.html"), "<html>second</html>");
    expect(await (await fetch(base + "/")).text()).toBe("<html>second</html>");
  } finally { agent.stop(); cleanup(dir, staticDir); }
});

test("static assets serve mime types and cache policy", async () => {
  const dir = tempDir();
  const staticDir = makeStaticFixture();
  const { agent, base } = start(makeConfig(dir), { staticDir });
  try {
    const js = await fetch(base + "/_app/immutable/entry/app.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect(js.headers.get("cache-control")).toContain("31536000");
    expect(await js.text()).toContain("fixture");

    const sw = await fetch(base + "/sw.js");
    expect(sw.status).toBe(200);
    expect(sw.headers.get("cache-control")).toContain("no-cache");
    await sw.text();

    const manifest = await fetch(base + "/manifest.webmanifest");
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
    await manifest.text();

    const cases: Array<[string, string]> = [
      ["/assets/style.css", "text/css"],
      ["/_app/version.json", "application/json"],
      ["/assets/icon.svg", "image/svg+xml"],
      ["/assets/pic.png", "image/png"],
      ["/assets/favicon.ico", "image/"],
      ["/assets/notes.txt", "text/plain"],
      ["/assets/font.woff2", "font/woff2"],
      ["/assets/data.bin", "application/octet-stream"],
      ["/pair.html", "text/html"],
    ];
    for (const [path, type] of cases) {
      const res = await fetch(base + path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain(type);
      await res.arrayBuffer();
    }
  } finally { agent.stop(); cleanup(dir, staticDir); }
});

test("SPA fallback serves route html/index and never swallows API prefixes", async () => {
  const dir = tempDir();
  const staticDir = makeStaticFixture();
  const { agent, base } = start(makeConfig(dir), { staticDir });
  try {
    const pair = await fetch(base + "/pair", { headers: { accept: "text/html" } });
    expect(pair.status).toBe(200);
    expect(await pair.text()).toBe(PAIR_HTML);

    const unknown = await fetch(base + "/terminal", { headers: { accept: "text/html" } });
    expect(unknown.status).toBe(200);
    expect(await unknown.text()).toBe(INDEX_HTML);

    const status = await fetch(base + "/status", { headers: { accept: "text/html" } });
    expect(status.status).toBe(401);
    expect(status.headers.get("content-type")).toContain("application/json");
    expect((await status.json()).error).toBe("unauthenticated");

    for (const path of ["/status/nope", "/devices/nope", "/audit/nope"]) {
      const res = await fetch(base + path, { headers: { accept: "text/html" } });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect((await res.json()).error).toBe("not_found");
    }

    const jsonOnly = await fetch(base + "/unknown-route", { headers: { accept: "application/json" } });
    expect(jsonOnly.status).toBe(404);
    expect((await jsonOnly.json()).error).toBe("not_found");
  } finally { agent.stop(); cleanup(dir, staticDir); }
});

test("static traversal is refused and directories are not listed", async () => {
  const dir = tempDir();
  const parent = tempDir("laplink-traversal-");
  const staticDir = join(parent, "static");
  writeFile(join(staticDir, "index.html"), INDEX_HTML);
  writeFile(join(staticDir, "_app/immutable/entry/app.js"), "console.log('fixture');\n");
  writeFile(join(parent, "secret.txt"), "fixture-secret");
  const { agent, base } = start(makeConfig(dir), { staticDir });
  try {
    for (const path of ["/%2e%2e%2fsecret.txt", "/%2e%2e%5csecret.txt", "/../secret.txt"]) {
      const res = await fetch(base + path);
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain("fixture-secret");
    }
    const dirRes = await fetch(base + "/_app/");
    expect(dirRes.status).toBe(404);
    expect(await dirRes.text()).not.toContain("app.js");
  } finally { agent.stop(); cleanup(dir, parent); }
});

test("missing static dir returns 503 shell_missing on GET /", async () => {
  const dir = tempDir();
  const { agent, base } = start(makeConfig(dir), { staticDir: join(dir, "no-such-static") });
  try {
    const res = await fetch(base + "/");
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).error).toBe("shell_missing");
    const status = await fetch(base + "/status");
    expect(status.status).toBe(401);
  } finally { agent.stop(); cleanup(dir); }
});

test("/status requires a bearer token; read scope unlocks it", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    expect((await fetch(`${base}/status`)).status).toBe(401);
    const bad = await fetch(`${base}/status`, { headers: auth("nope") });
    expect(bad.status).toBe(401);
    expect((await bad.json()).error).toBe("unauthenticated");
    const device = seedDevice(store, ["read"]);
    const ok = await fetch(`${base}/status`, { headers: auth(device.token) });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.v).toBe(1);
    expect(typeof body.seq).toBe("number");
    expect(body.agent.inhibitor).toEqual({ enabled: false, active: false, reason: "disabled_by_config" });
  } finally { agent.stop(); cleanup(dir); }
});

test("authorize seam applies device state and scope hierarchy", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    expect(authorize("unknown").reason).toBe("unauthenticated");
    const token = "llp_" + "a".repeat(43);
    const id = "dev_" + "b".repeat(8);
    store.createDevice(id, "pending", token, "");
    expect(authorize(token).reason).toBe("device_pending");
    expect(authorize(token).status).toBe(403);
    store.confirmDevice(id, ["read"]);
    expect(authorize(token).ok).toBe(true);
    expect(authorize(token, "write").reason).toBe("insufficient_scope");
    store.confirmDevice(id, ["write"]);
    expect(authorize(token, "read").ok).toBe(true);
    expect(authorize(token, "write").ok).toBe(true);
    store.revokeDevice(id);
    expect(authorize(token).reason).toBe("unauthenticated");
  } finally { agent.stop(); cleanup(dir); }
});

test("metrics socket replays oldest-first for a valid token and closes 4401 for a bad one", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir, { metrics_tick_seconds: 0.05 }));
  const port = agent.server.port;
  try {
    const device = seedDevice(store, ["read"]);
    await Bun.sleep(120);
    const frames: Array<{ seq: number; v: number }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/metrics`);
    ws.onmessage = (event) => { try { frames.push(JSON.parse(String(event.data))); } catch { /* ignore */ } };
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("open failed")); });
    ws.send(JSON.stringify({ type: "auth", token: device.token }));
    expect(await waitFor(() => frames.length >= 3, 2000)).toBe(true);
    for (let i = 1; i < frames.length; i++) expect(frames[i].seq).toBeGreaterThan(frames[i - 1].seq);
    ws.close();

    const bad = new WebSocket(`ws://127.0.0.1:${port}/ws/metrics`);
    const code = await new Promise<number>((resolve, reject) => {
      bad.onopen = () => bad.send(JSON.stringify({ type: "auth", token: "not-a-token" }));
      bad.onclose = (event) => resolve(event.code);
      bad.onerror = () => {};
      setTimeout(() => reject(new Error("socket did not close")), 2500);
    });
    expect(code).toBe(4401);
  } finally { agent.stop(); cleanup(dir); }
});

test("route allowlist matches the Task 3 slice of the architecture table", () => {
  expect([...TASK3_ROUTES].sort() as string[]).toEqual([
    "GET /", "GET /status", "WS /ws/metrics",
    "GET /files", "GET /files/stat", "GET /files/download", "GET /files/thumbnail", "GET /files/preview",
    "POST /files/uploads", "PUT /files/uploads/:id/chunks/:index", "GET /files/uploads/:id", "POST /files/uploads/:id/complete",
    "POST /files/mkdir", "POST /files/rename", "POST /files/trash", "POST /files/restore",
    "POST /devices/pair/start", "POST /devices/pair/submit", "GET /devices/pair/:session",
    "GET /devices", "POST /devices/:id/rotate", "POST /devices/:id/revoke", "GET /audit/export",
  ].sort() as string[]);
  expect([...ARCHITECTURE_ROUTES] as string[]).toEqual([...TASK3_ROUTES, ...TASK4_ROUTES] as string[]);
  expect(TASK3_ROUTES.some((r) => r.includes("admin") || r.includes("shell"))).toBe(false);
  expect(TASK4_ROUTES).toContain("WS /ws/terminal");
});