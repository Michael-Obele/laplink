import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ROOT, auth, cleanup, cliJson, makeConfig, runCli, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { AgentStore, mintToken, randomId } from "../src/store.ts";
import { TerminalHub, type TerminalSocket } from "../src/terminal.ts";
import { loadConfig, saveConfig } from "../src/config.ts";

type Frame = Record<string, any>;

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await Bun.sleep(10);
  }
  return predicate();
}

function connect(port: number | undefined, path: string, opts: { light?: boolean } = {}) {
  const frames: Frame[] = [];
  const closeEvents: number[] = [];
  let rolling = "";
  const ws = new WebSocket("ws://127.0.0.1:" + Number(port) + path);
  ws.onmessage = (event) => {
    try {
      const frame = JSON.parse(String(event.data)) as Frame;
      if (frame.type === "output") {
        const data = String(frame.data);
        rolling = (rolling + data).slice(-16384);
        if (opts.light) {
          frames.push({ type: "output", len: data.length });
          return;
        }
      }
      frames.push(frame);
    } catch { /* ignore */ }
  };
  ws.onclose = (event) => closeEvents.push(event.code);
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("websocket open failed"));
  });
  const send = (frame: Frame) => ws.send(JSON.stringify(frame));
  const waitFrame = async (predicate: (f: Frame) => boolean, ms = 2500): Promise<Frame | null> => {
    const found = await waitFor(() => frames.some(predicate), ms);
    return found ? (frames.find(predicate) ?? null) : null;
  };
  const closeCode = async (ms = 2500): Promise<number> => {
    await waitFor(() => closeEvents.length > 0, ms);
    return closeEvents[0] ?? -1;
  };
  return { ws, frames, closeEvents, opened, send, waitFrame, closeCode, rolling: () => rolling };
}

function openTerminal(port: number | undefined, token: string) {
  const client = connect(port, "/ws/terminal");
  const ready = (async () => {
    await client.opened;
    client.send({ type: "auth", token });
    client.send({ type: "open", cols: 80, rows: 24 });
    const frame = await client.waitFrame((f) => f.type === "opened", 3000);
    if (!frame) throw new Error("terminal did not open");
    return String(frame.session);
  })();
  return { ...client, ready };
}

test("unauthenticated and pending devices are refused everywhere", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const token = "llp_" + "p".repeat(43);
    const pendingId = "dev_" + "p".repeat(8);
    store.createDevice(pendingId, "pending-phone", token, "");

    const httpCases: Array<[string, string]> = [
      ["GET", "/status"],
      ["GET", "/devices"],
      ["GET", "/audit/export"],
      ["GET", "/speedtest"],
      ["GET", "/files?root_id=docs&path=."],
      ["POST", "/power/sleep"],
      ["POST", "/speedtest"],
      ["POST", "/files/mkdir"],
      ["POST", "/devices/" + pendingId + "/rotate"],
      ["POST", "/devices/" + pendingId + "/revoke"],
    ];
    for (const [method, path] of httpCases) {
      const res = await fetch(base + path, { method, headers: auth(token) });
      expect(res.status).toBe(403);
      expect(((await res.json()) as Record<string, unknown>).error).toBe("device_pending");
    }
    expect((await fetch(base + "/status")).status).toBe(401);

    for (const path of ["/ws/metrics", "/ws/terminal"]) {
      const bad = connect(agent.server.port, path);
      await bad.opened;
      bad.send({ type: "auth", token: "not-a-token" });
      expect(await bad.closeCode()).toBe(4401);

      const junk = connect(agent.server.port, path);
      await junk.opened;
      junk.send({ type: "open", cols: 80, rows: 24 });
      expect(await junk.closeCode()).toBe(4401);

      const pending = connect(agent.server.port, path);
      await pending.opened;
      pending.send({ type: "auth", token });
      expect(await pending.closeCode()).toBe(4401);
    }
  } finally { agent.stop(); cleanup(dir); }
});

test("revoking a device closes its live metrics stream", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir, { metrics_tick_seconds: 0.05 }));
  try {
    const device = seedDevice(store, ["read"]);
    const metrics = connect(agent.server.port, "/ws/metrics");
    await metrics.opened;
    metrics.send({ type: "auth", token: device.token });
    expect(await waitFor(() => metrics.frames.some((f) => typeof f.seq === "number"), 2000)).toBe(true);
    store.revokeDevice(device.id);
    expect(await metrics.closeCode(2500)).toBe(4401);
    const count = metrics.frames.length;
    await Bun.sleep(200);
    expect(metrics.frames.length).toBe(count);
  } finally { agent.stop(); cleanup(dir); }
});

test("revoking a device over HTTP closes its live terminal within a tick", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const victim = seedDevice(store, ["control"], "victim");
    const admin = seedDevice(store, ["control"], "admin");
    const c = openTerminal(agent.server.port, victim.token);
    await c.ready;
    c.send({ type: "input", data: "echo before-revoke-marker\n" });
    expect(await c.waitFrame((f) => f.type === "output" && String(f.data).includes("before-revoke-marker"), 3000)).not.toBeNull();
    const revoked = await fetch(base + "/devices/" + victim.id + "/revoke", { method: "POST", headers: auth(admin.token) });
    expect(revoked.status).toBe(200);
    const exited = await c.waitFrame((f) => f.type === "exited", 2500);
    expect(exited?.reason).toBe("revoked");
    expect(await waitFor(() => c.closeEvents.length > 0, 1500)).toBe(true);
    expect(store.listTerminalSessions()[0].close_reason).toBe("revoked");
  } finally { agent.stop(); cleanup(dir); }
});

test("token rotation mid-terminal keeps the live session; the old token is refused after", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"]);
    const oldToken = device.token;
    const c = openTerminal(agent.server.port, oldToken);
    const session = await c.ready;
    c.send({ type: "input", data: "echo before-rotate-marker\n" });
    expect(await c.waitFrame((f) => f.type === "output" && String(f.data).includes("before-rotate-marker"), 3000)).not.toBeNull();

    const rotated = await fetch(base + "/devices/" + device.id + "/rotate", { method: "POST", headers: auth(oldToken) });
    expect(rotated.status).toBe(200);
    const newToken = String(((await rotated.json()) as Record<string, unknown>).token);
    expect((await fetch(base + "/status", { headers: auth(oldToken) })).status).toBe(401);
    expect((await fetch(base + "/status", { headers: auth(newToken) })).status).toBe(200);

    // Past one 1s sweep tick: rotation alone must not end the session.
    await Bun.sleep(1200);
    expect(c.frames.some((f) => f.type === "exited")).toBe(false);
    expect(c.closeEvents.length).toBe(0);
    expect(agent.hub.sessions.has(session)).toBe(true);
    c.send({ type: "input", data: "echo after-rotate-marker\n" });
    expect(await c.waitFrame((f) => f.type === "output" && String(f.data).includes("after-rotate-marker"), 3000)).not.toBeNull();

    const stale = connect(agent.server.port, "/ws/terminal");
    await stale.opened;
    stale.send({ type: "auth", token: oldToken });
    expect(await stale.closeCode()).toBe(4401);

    // A disconnect/reattach with the new token resumes the same session.
    c.ws.close();
    await Bun.sleep(150);
    const again = connect(agent.server.port, "/ws/terminal");
    await again.opened;
    again.send({ type: "auth", token: newToken, session });
    const reopened = await again.waitFrame((f) => f.type === "opened", 2000);
    expect(reopened?.session).toBe(session);
    again.send({ type: "input", data: "echo reattached-marker\n" });
    expect(await again.waitFrame((f) => f.type === "output" && String(f.data).includes("reattached-marker"), 3000)).not.toBeNull();
    again.send({ type: "close" });
    expect((await again.waitFrame((f) => f.type === "exited", 2000))?.reason).toBe("closed_by_user");
  } finally { agent.stop(); cleanup(dir); }
});

test("output flood: gap frame arrives, /status stays under 500ms, shell survives", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"]);
    const c = connect(agent.server.port, "/ws/terminal", { light: true });
    await c.opened;
    c.send({ type: "auth", token: device.token });
    c.send({ type: "open", cols: 80, rows: 24 });
    expect(await c.waitFrame((f) => f.type === "opened", 3000)).not.toBeNull();
    c.send({ type: "input", data: "echo ready-flood-marker\n" });
    expect(await waitFor(() => c.rolling().includes("ready-flood-marker"), 3000)).toBe(true);

    const started = Date.now();
    const latencies: number[] = [];
    c.send({ type: "input", data: "yes | head -c 5242880; echo FLOODDONE-MARKER\n" });
    let marker = false;
    while (Date.now() - started < 15000) {
      if (c.rolling().includes("\nFLOODDONE-MARKER")) { marker = true; break; }
      const at = Date.now();
      const res = await fetch(base + "/status", { headers: auth(device.token) });
      expect(res.status).toBe(200);
      await res.text();
      latencies.push(Date.now() - at);
      await Bun.sleep(25);
    }
    expect(marker).toBe(true);
    const gap = c.frames.find((f) => f.type === "gap");
    expect(gap).toBeDefined();
    expect(Number(gap!.dropped_bytes)).toBeGreaterThan(0);
    expect(latencies.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...latencies)).toBeLessThan(500);

    c.send({ type: "input", data: "echo shell-alive-after-flood\n" });
    expect(await waitFor(() => c.rolling().includes("shell-alive-after-flood"), 3000)).toBe(true);
    c.send({ type: "close" });
    expect((await c.waitFrame((f) => f.type === "exited", 2000))?.reason).toBe("closed_by_user");
  } finally { agent.stop(); cleanup(dir); }
}, 20_000);

test("session caps hold, a freed slot is reusable, and a resize storm is harmless", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir, { terminal_max_sessions: 2 }));
  try {
    const a = seedDevice(store, ["control"], "a");
    const b = seedDevice(store, ["control"], "b");
    const third = seedDevice(store, ["control"], "c");
    const ca = openTerminal(agent.server.port, a.token);
    await ca.ready;
    const cb = openTerminal(agent.server.port, b.token);
    await cb.ready;

    const late = connect(agent.server.port, "/ws/terminal");
    await late.opened;
    late.send({ type: "auth", token: third.token });
    late.send({ type: "open", cols: 80, rows: 24 });
    expect((await late.waitFrame((f) => f.type === "error" && f.code === "terminal_limit", 2000))?.code).toBe("terminal_limit");
    late.ws.close();

    const dup = connect(agent.server.port, "/ws/terminal");
    await dup.opened;
    dup.send({ type: "auth", token: a.token });
    dup.send({ type: "open", cols: 80, rows: 24 });
    expect((await dup.waitFrame((f) => f.type === "error" && f.code === "terminal_limit", 2000))?.code).toBe("terminal_limit");
    dup.ws.close();

    for (let i = 0; i < 40; i++) ca.send({ type: "resize", cols: 40 + (i % 50), rows: 10 + (i % 20) });
    ca.send({ type: "input", data: "echo after-resize-storm\n" });
    expect(await ca.waitFrame((f) => f.type === "output" && String(f.data).includes("after-resize-storm"), 3000)).not.toBeNull();

    cb.send({ type: "close" });
    expect(await cb.waitFrame((f) => f.type === "exited", 2000)).not.toBeNull();
    const cc = openTerminal(agent.server.port, third.token);
    await cc.ready;
    cc.send({ type: "input", data: "echo reused-slot-marker\n" });
    expect(await cc.waitFrame((f) => f.type === "output" && String(f.data).includes("reused-slot-marker"), 3000)).not.toBeNull();
    ca.send({ type: "close" });
    cc.send({ type: "close" });
  } finally { agent.stop(); cleanup(dir); }
});

test("jail fuzz: generated escapes never read outside the root", async () => {
  const dir = tempDir();
  const root = join(dir, "docs");
  const outside = join(dir, "outside");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFile(join(root, "inside.txt"), "inside-ok\n");
  writeFile(join(outside, "secret.txt"), "SECRET-MARKER-42\n");
  symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
  symlinkSync(outside, join(root, "escape-dir"));
  symlinkSync(join(root, "inside.txt"), join(root, "alias-inside.txt"));
  const { agent, base, store } = start(makeConfig(dir, { roots: [{ id: "docs", path: root }] }));
  try {
    const device = seedDevice(store, ["read"]);
    const stat = async (path: string) => {
      const res = await fetch(base + "/files/stat?root_id=docs&path=" + encodeURIComponent(path), { headers: auth(device.token) });
      const text = await res.text();
      let body: Record<string, any> = {};
      try { body = JSON.parse(text); } catch { /* binary or plain */ }
      return { status: res.status, body, text };
    };

    const escapes = [
      "../outside/secret.txt",
      "a/../../outside/secret.txt",
      "..\\outside\\secret.txt",
      "/etc/passwd",
      join(outside, "secret.txt"),
      "escape.txt",
      "escape-dir/secret.txt",
      "CON",
      "aux.txt",
      "trailingdot.",
      "trailingspace ",
      "with:colon",
    ];
    for (const path of escapes) {
      const result = await stat(path);
      expect(result.status).toBe(403);
      expect(result.body.error).toBe("path_outside_root");
      expect(result.text).not.toContain("SECRET-MARKER-42");
    }
    const downloadEscape = await fetch(base + "/files/download?root_id=docs&path=" + encodeURIComponent("escape.txt"), { headers: auth(device.token) });
    expect(downloadEscape.status).toBe(403);
    expect(await downloadEscape.text()).not.toContain("SECRET-MARKER-42");

    expect((await stat("inside.txt")).status).toBe(200);
    expect((await stat("alias-inside.txt")).status).toBe(200);
    const insideText = await (await fetch(base + "/files/download?root_id=docs&path=inside.txt", { headers: auth(device.token) })).text();
    expect(insideText).toContain("inside-ok");

    let seed = 123456789;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const tokens = ["..", ".", "a", "b", "...", "CON", "x:", "y.", "z ", "", "\\win", "%2e%2e", "ok.txt"];
    const reserved = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
    for (let i = 0; i < 40; i++) {
      const count = 1 + Math.floor(rnd() * 4);
      const parts: string[] = [];
      for (let j = 0; j < count; j++) parts.push(tokens[Math.floor(rnd() * tokens.length)]);
      const path = parts.join("/");
      // Mirrors resolvePath: "." and "" segments are skipped before the
      // trailing-dot rule applies, so a lone "." is not an escape.
      const escape = path.startsWith("/") || path.split("/").some((s) => s === ".." || s.includes("\\") || s.includes(":") || (s !== "." && (s.endsWith(".") || s.endsWith(" "))) || reserved.test(s));
      const result = await stat(path);
      expect(result.text).not.toContain("SECRET-MARKER-42");
      if (escape) {
        expect(result.status).toBe(403);
        expect(result.body.error).toBe("path_outside_root");
      } else {
        expect([200, 404]).toContain(result.status);
      }
    }
  } finally { agent.stop(); cleanup(dir); }
});

test(".laplink-* internal dirs are hidden from root listings", async () => {
  const dir = tempDir();
  const root = join(dir, "docs");
  mkdirSync(join(root, "sub"), { recursive: true });
  writeFile(join(root, "visible.txt"), "v\n");
  writeFile(join(root, "sub", "inner.txt"), "i\n");
  writeFile(join(root, ".laplink-trash", "junk.txt"), "junk\n");
  writeFile(join(root, ".laplink-uploads", "junk.txt"), "junk\n");
  writeFile(join(root, ".laplink-note"), "junk\n");
  writeFile(join(root, "sub", ".laplink-trash", "junk.txt"), "junk\n");
  const { agent, base, store } = start(makeConfig(dir, { roots: [{ id: "docs", path: root }] }));
  try {
    const device = seedDevice(store, ["read"]);
    const list = async (path: string) => {
      const res = await fetch(base + "/files?root_id=docs&path=" + encodeURIComponent(path), { headers: auth(device.token) });
      expect(res.status).toBe(200);
      return res.json() as Promise<{ entries: Array<{ name: string }>; total_count: number; next_cursor: string | null }>;
    };
    const top = await list(".");
    expect(top.entries.map((e) => e.name)).toEqual(["sub", "visible.txt"]);
    expect(top.total_count).toBe(2);
    expect(top.next_cursor).toBeNull();
    const sub = await list("sub");
    expect(sub.entries.map((e) => e.name)).toEqual(["inner.txt"]);
    expect(sub.total_count).toBe(1);
  } finally { agent.stop(); cleanup(dir); }
});

test("pair rate limit sends a Retry-After header on 429", async () => {
  const dir = tempDir();
  const { agent, base } = start(makeConfig(dir), { pairRateLimit: 1, pairRateWindowMs: 60_000 });
  try {
    const attempt = (id: string) => fetch(base + "/devices/pair/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: id, secret: "x" }),
    });
    expect((await attempt("ses_missing_1")).status).toBe(401);
    const limited = await attempt("ses_missing_2");
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as Record<string, unknown>).error).toBe("rate_limited");
    expect(limited.headers.get("retry-after")).toBe("60");
  } finally { agent.stop(); cleanup(dir); }
});

test("doctor: healthy temp env prints PASS/WARN lines, redacts tokens, exits 0", () => {
  const dir = tempDir();
  try {
    const docs = join(dir, "docs");
    mkdirSync(docs, { recursive: true });
    const config = makeConfig(dir, { roots: [{ id: "docs", path: docs }] });
    const token = "llp_" + "d".repeat(43);
    const store = new AgentStore(config.db_path);
    store.createDevice("dev_doctorprobe", "probe", token, "");
    store.confirmDevice("dev_doctorprobe", ["read"]);
    store.close();

    const result = runCli(dir, ["doctor"]);
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    const err = result.stderr.toString();
    for (const name of ["config", "db", "port", "roots", "speedtest", "sftp", "tailscale"]) {
      expect(out).toMatch(new RegExp("^(PASS|WARN|FAIL) " + name + ":", "m"));
    }
    expect(out).toMatch(/^PASS config: valid$/m);
    expect(out).toMatch(/^PASS db: writable$/m);
    expect(out).toMatch(/^PASS roots: 1 root\(s\) exist$/m);
    expect(out).not.toContain("FAIL");
    expect(out).not.toContain(token);
    expect(out).not.toContain("llp_");
    expect(err).not.toContain(token);
  } finally { cleanup(dir); }
});

test("doctor: a busy loopback port is WARN, not FAIL", () => {
  const dir = tempDir();
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {}, open() {}, close() {} } });
  try {
    const docs = join(dir, "docs");
    mkdirSync(docs, { recursive: true });
    makeConfig(dir, { roots: [{ id: "docs", path: docs }] });
    const port = Number(listener.port);
    expect(port).toBeGreaterThan(0);
    const result = runCli(dir, ["doctor"], { LAPLINK_PORT: String(port) });
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain("WARN port:");
    expect(out).not.toContain("FAIL");
  } finally { listener.stop(); cleanup(dir); }
});

test("doctor: overlapping roots FAIL with exit 1", () => {
  const dir = tempDir();
  try {
    const a = join(dir, "a");
    mkdirSync(join(a, "child"), { recursive: true });
    makeConfig(dir, { roots: [{ id: "a", path: a }], write_roots: [{ id: "b", path: join(a, "child") }] });
    const result = runCli(dir, ["doctor"]);
    expect(result.exitCode).toBe(1);
    const out = result.stdout.toString();
    expect(out).toMatch(/^PASS config:/m);
    expect(out).toContain("FAIL roots:");
    expect(out).toContain("config_overlapping_roots");
  } finally { cleanup(dir); }
});

test("doctor: sftp drift is WARN and the exit code stays 0", () => {
  const dir = tempDir();
  try {
    const a = join(dir, "a");
    const b = join(dir, "b");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    makeConfig(dir, { roots: [{ id: "a", path: a }] });
    cliJson(dir, ["sftp", "sync"]);
    const loaded = loadConfig(join(dir, "laplink.json"));
    saveConfig({ ...loaded, roots: [{ id: "a", path: a }, { id: "b", path: b }] }, join(dir, "laplink.json"));
    const result = runCli(dir, ["doctor"]);
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain("WARN sftp:");
    expect(out).toContain("sftp_roots_drifted");
    expect(out).not.toContain("FAIL");
  } finally { cleanup(dir); }
});

test("doctor: missing config skips the db probe and writes nothing to cwd", () => {
  const dir = tempDir();
  try {
    const missing = join(dir, "laplink.json");
    const result = Bun.spawnSync(["bun", join(AGENT_ROOT, "src/cli.ts"), "admin", "doctor"], {
      cwd: dir,
      env: { ...process.env, LAPLINK_CONFIG: missing },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain("WARN config:");
    expect(out).toContain("config_missing");
    expect(out).toMatch(/^WARN db: skipped/m);
    expect(out).not.toContain("FAIL");
    expect(existsSync(join(dir, "laplink.db"))).toBe(false);
    expect(existsSync(join(dir, "laplink.db-wal"))).toBe(false);
    expect(existsSync(join(dir, "laplink.db-shm"))).toBe(false);
  } finally { cleanup(dir); }
});

test("doctor: invalid config FAILs and skips the db probe", () => {
  const dir = tempDir();
  try {
    writeFile(join(dir, "laplink.json"), "{not json\n");
    const result = runCli(dir, ["doctor"]);
    expect(result.exitCode).toBe(1);
    const out = result.stdout.toString();
    expect(out).toContain("FAIL config:");
    expect(out).toContain("config_invalid");
    expect(out).toMatch(/^WARN db: skipped/m);
  } finally { cleanup(dir); }
});

test("doctor: unwritable db path FAILs db_unwritable with exit 1", () => {
  const dir = tempDir();
  try {
    writeFile(join(dir, "blocker"), "a file, not a directory\n");
    const config = makeConfig(dir, { db_path: join(dir, "blocker", "agent.db") });
    expect(config.db_path).toContain("blocker");
    const result = runCli(dir, ["doctor"]);
    expect(result.exitCode).toBe(1);
    const out = result.stdout.toString();
    expect(out).toMatch(/^PASS config: valid$/m);
    expect(out).toContain("FAIL db:");
    expect(out).toContain("db_unwritable");
  } finally { cleanup(dir); }
});

test("terminal resize after revoke ends the session like input does (hub, no sweep timer)", () => {
  const dir = tempDir();
  const store = new AgentStore(join(dir, "agent.db"));
  const hub = new TerminalHub({ store, maxSessions: 3, idleMs: 1800_000, now: () => Date.now() });
  try {
    const token = mintToken();
    const id = "dev_" + randomId();
    store.createDevice(id, "resize-probe", token, "");
    store.confirmDevice(id, ["control"]);

    const sent: string[] = [];
    const closes: Array<[number, string | undefined]> = [];
    const fake = {
      data: { kind: "terminal", authenticated: false },
      readyState: 1,
      send: (data: string) => { sent.push(data); },
      close: (code?: number, reason?: string) => { closes.push([code ?? 1000, reason]); },
      ping: () => {},
    } as unknown as TerminalSocket;
    const frames = () => sent.map((s) => JSON.parse(s) as Frame);

    hub.handleRaw(fake, JSON.stringify({ type: "auth", token }));
    hub.handleRaw(fake, JSON.stringify({ type: "open", cols: 80, rows: 24 }));
    const opened = frames().find((f) => f.type === "opened");
    expect(opened).toBeDefined();
    expect(hub.sessions.has(String(opened!.session))).toBe(true);

    // A resize from a still-enabled device is accepted, no exited frame.
    hub.handleRaw(fake, JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
    expect(frames().some((f) => f.type === "exited")).toBe(false);
    expect(hub.sessions.size).toBe(1);

    // Revoke, then resize before any sweep could run (hub has no timer
    // here; sweep is only invoked by startAgent's interval). The resize
    // itself must refuse and end the session with revoked semantics.
    store.revokeDevice(id);
    hub.handleRaw(fake, JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    const exited = frames().find((f) => f.type === "exited");
    expect(exited?.reason).toBe("revoked");
    expect(closes.length).toBeGreaterThan(0);
    expect(hub.sessions.size).toBe(0);
    expect(store.listTerminalSessions()[0]?.close_reason).toBe("revoked");
  } finally {
    hub.closeAll("test_cleanup");
    store.close();
    cleanup(dir);
  }
});

function fakeInhibitor(dir: string): { script: string; marker: string } {
  const script = join(dir, "fake-systemd-inhibit.sh");
  const marker = join(dir, "inhibit.marker");
  writeFile(script, "#!/usr/bin/env bash\nprintf invoked >> " + marker + "\nexec sleep 30\n");
  chmodSync(script, 0o755);
  return { script, marker };
}

test("inhibitor is not spawned when the startup audit fails; /status reports audit_unavailable", async () => {
  const dir = tempDir();
  const { script, marker } = fakeInhibitor(dir);
  let running: ReturnType<typeof start> | null = null;
  try {
    running = start(makeConfig(dir, { inhibit_sleep: true }), { auditFailure: true, inhibitorProgram: script });
    const device = seedDevice(running.store, ["read"]);
    await Bun.sleep(300);
    expect(existsSync(marker)).toBe(false);
    const res = await fetch(running.base + "/status", { headers: auth(device.token) });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, any>;
    expect(body.agent.inhibitor).toEqual({ enabled: true, active: false, reason: "audit_unavailable" });
  } finally {
    running?.agent.stop();
    cleanup(dir);
  }
});

test("inhibitor_on and inhibitor_off audit rows wrap a spawned inhibitor", async () => {
  const dir = tempDir();
  const { script, marker } = fakeInhibitor(dir);
  const actions: string[] = [];
  let running: ReturnType<typeof start> | null = null;
  try {
    running = start(makeConfig(dir, { inhibit_sleep: true }), { auditSink: (row) => { actions.push(row.action); }, inhibitorProgram: script });
    const device = seedDevice(running.store, ["read"]);
    expect(await waitFor(() => existsSync(marker), 2500)).toBe(true);
    const res = await fetch(running.base + "/status", { headers: auth(device.token) });
    const body = await res.json() as Record<string, any>;
    expect(body.agent.inhibitor.enabled).toBe(true);
    expect(body.agent.inhibitor.active).toBe(true);
    expect(actions).toContain("inhibitor_on");
    running.agent.stop();
    running = null;
    expect(actions).toContain("inhibitor_off");
    expect(actions.indexOf("inhibitor_on")).toBeLessThan(actions.indexOf("inhibitor_off"));
  } finally {
    running?.agent.stop();
    cleanup(dir);
  }
});

test("CLI power enable/disable are audit fail-closed and audit-logged on success", () => {
  const dir = tempDir();
  try {
    makeConfig(dir);
    const configPath = join(dir, "laplink.json");
    const failing = { LAPLINK_CLI_AUDIT_FAILURE: "1" };
    const before = readFileSync(configPath);
    const enableFail = runCli(dir, ["power", "enable"], failing);
    expect(enableFail.exitCode).toBe(1);
    expect(enableFail.stderr.toString()).toContain("audit_unavailable");
    expect(readFileSync(configPath).equals(before)).toBe(true);
    expect(loadConfig(configPath).power_enabled).toBe(false);

    expect(cliJson(dir, ["power", "enable"]).power_enabled).toBe(true);
    const enabledBytes = readFileSync(configPath);
    const disableFail = runCli(dir, ["power", "disable"], failing);
    expect(disableFail.exitCode).toBe(1);
    expect(disableFail.stderr.toString()).toContain("audit_unavailable");
    expect(readFileSync(configPath).equals(enabledBytes)).toBe(true);
    expect(loadConfig(configPath).power_enabled).toBe(true);
    expect(cliJson(dir, ["power", "disable"]).power_enabled).toBe(false);

    const store = new AgentStore(join(dir, "agent.db"));
    const actions = store.exportAudit().rows.map((r) => r.action);
    store.close();
    expect(actions).toContain("power_enable");
    expect(actions).toContain("power_disable");
    expect(actions.filter((a) => a === "power_enable").length).toBe(1);
    expect(actions.filter((a) => a === "power_disable").length).toBe(1);
  } finally { cleanup(dir); }
});

test("pair start is audit fail-closed at the CLI and over HTTP", async () => {
  const dir = tempDir();
  const config = makeConfig(dir);
  try {
    const failed = runCli(dir, ["pair", "start"], { LAPLINK_CLI_AUDIT_FAILURE: "1" });
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr.toString()).toContain("audit_unavailable");
    const probe = new AgentStore(config.db_path);
    const count = probe.db.query("SELECT COUNT(*) AS n FROM pairing_sessions").get() as { n: number };
    probe.close();
    expect(count.n).toBe(0);
  } finally { cleanup(dir); }

  const dir2 = tempDir();
  const config2 = makeConfig(dir2);
  const started = runCli(dir2, ["pair", "start"]);
  expect(started.exitCode).toBe(0);
  const out = started.stdout.toString();
  const sessionId = out.match(/session_id: (\S+)/)?.[1]!;
  const secret = out.match(/secret: (\S+)/)?.[1]!;
  const code = out.match(/code: (\d{6})/)?.[1]!;
  const { agent, base, store } = start(config2, { auditFailure: true });
  try {
    const res = await fetch(base + "/devices/pair/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, secret }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as Record<string, unknown>).error).toBe("audit_unavailable");
    expect(store.getPairing(sessionId)?.state).toBe("created");
    const submit = await fetch(base + "/devices/pair/submit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, secret, code }),
    });
    expect(submit.status).toBe(410);
  } finally { agent.stop(); cleanup(dir2); }
});