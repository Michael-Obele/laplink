import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { auth, cliJson, cleanup, makeConfig, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { loadConfig } from "../src/config.ts";
import { TASK4_ROUTES, ARCHITECTURE_ROUTES } from "../src/routes.ts";
import { parseSpeedtest } from "../src/speedtest.ts";

type Frame = Record<string, any>;

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await Bun.sleep(10);
  }
  return predicate();
}

function connect(port: number | undefined, path: string) {
  const frames: Frame[] = [];
  const closeEvents: number[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${Number(port)}${path}`);
  ws.onmessage = (event) => { try { frames.push(JSON.parse(String(event.data))); } catch { /* ignore */ } };
  ws.onclose = (event) => closeEvents.push(event.code);
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("websocket open failed"));
  });
  const send = (frame: Frame) => ws.send(JSON.stringify(frame));
  const waitFrame = async (predicate: (f: Frame) => boolean, ms = 2000): Promise<Frame | null> => {
    const found = await waitFor(() => frames.some(predicate), ms);
    return found ? (frames.find(predicate) ?? null) : null;
  };
  const closeCode = async (ms = 2500): Promise<number> => {
    await waitFor(() => closeEvents.length > 0, ms);
    return closeEvents[0] ?? -1;
  };
  return { ws, frames, closeEvents, opened, send, waitFrame, closeCode };
}

function openTerminal(port: number | undefined, token: string, cols = 80, rows = 24) {
  const client = connect(port, "/ws/terminal");
  const ready = (async () => {
    await client.opened;
    client.send({ type: "auth", token });
    client.send({ type: "open", cols, rows });
    const frame = await client.waitFrame((f) => f.type === "opened", 3000);
    if (!frame) throw new Error("terminal did not open");
    return String(frame.session);
  })();
  return { ...client, ready };
}

test("terminal socket: bad token closes 4401; read token gets control_required then 4403", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    const read = seedDevice(store, ["read"]);
    const bad = connect(agent.server.port, "/ws/terminal");
    await bad.opened;
    bad.send({ type: "auth", token: "not-a-token" });
    expect(await bad.closeCode()).toBe(4401);

    const low = connect(agent.server.port, "/ws/terminal");
    await low.opened;
    low.send({ type: "auth", token: read.token });
    const error = await low.waitFrame((f) => f.type === "error", 1500);
    expect(error?.code).toBe("control_required");
    expect(await low.closeCode()).toBe(4403);
  } finally { agent.stop(); cleanup(dir); }
});

test("terminal echo round-trip, resize and a content-free audit export", async () => {
  const dir = tempDir();
  const { agent, store, base } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"]);
    const c = openTerminal(agent.server.port, device.token, 100, 30);
    const session = await c.ready;
    expect(typeof session).toBe("string");
    const opened = c.frames.find((f) => f.type === "opened");
    expect(opened?.cols).toBe(100);
    expect(opened?.rows).toBe(30);

    c.send({ type: "input", data: "echo laplink-secret-marker-42\n" });
    const echoed = await c.waitFrame((f) => f.type === "output" && String(f.data).includes("laplink-secret-marker-42"), 3000);
    expect(echoed).not.toBeNull();

    c.send({ type: "resize", cols: 40, rows: 12 });
    await Bun.sleep(120);
    c.send({ type: "input", data: "echo after-resize\n" });
    const afterResize = await c.waitFrame((f) => f.type === "output" && String(f.data).includes("after-resize"), 3000);
    expect(afterResize).not.toBeNull();

    c.send({ type: "close" });
    const exited = await c.waitFrame((f) => f.type === "exited", 2000);
    expect(exited?.reason).toBe("closed_by_user");

    const exported = await (await fetch(`${base}/audit/export`, { headers: auth(device.token) })).text();
    expect(exported).not.toContain("laplink-secret-marker-42");
    expect(exported).not.toContain("after-resize");
    expect(exported).toContain("terminal_open");
    expect(exported).toContain("terminal_close");
    const rows = store.listTerminalSessions();
    expect(rows.length).toBe(1);
    expect(rows[0].close_reason).toBe("closed_by_user");
    expect(rows[0].input_bytes).toBeGreaterThan(0);
    expect(rows[0].output_bytes).toBeGreaterThan(0);
  } finally { agent.stop(); cleanup(dir); }
});

test("terminal caps: one session per device and three agent-wide", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  const open: ReturnType<typeof openTerminal>[] = [];
  try {
    const devices = [0, 1, 2, 3].map((i) => seedDevice(store, ["control"], `phone-${i}`));
    for (let i = 0; i < 3; i++) {
      const c = openTerminal(agent.server.port, devices[i].token);
      await c.ready;
      open.push(c);
    }
    const fourth = connect(agent.server.port, "/ws/terminal");
    await fourth.opened;
    fourth.send({ type: "auth", token: devices[3].token });
    fourth.send({ type: "open", cols: 80, rows: 24 });
    expect((await fourth.waitFrame((f) => f.type === "error" && f.code === "terminal_limit", 1500))).not.toBeNull();
    fourth.ws.close();

    const duplicate = connect(agent.server.port, "/ws/terminal");
    await duplicate.opened;
    duplicate.send({ type: "auth", token: devices[0].token });
    duplicate.send({ type: "open", cols: 80, rows: 24 });
    expect((await duplicate.waitFrame((f) => f.type === "error" && f.code === "terminal_limit", 1500))).not.toBeNull();
    duplicate.ws.close();

    for (const c of open) {
      c.send({ type: "close" });
      await c.waitFrame((f) => f.type === "exited", 2000);
    }
  } finally { agent.stop(); cleanup(dir); }
});

test("reattach inside the window replays the ring; an expired session is refused", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"]);
    const first = openTerminal(agent.server.port, device.token);
    const session = await first.ready;
    first.send({ type: "input", data: "echo reattach-marker\n" });
    expect(await first.waitFrame((f) => f.type === "output" && String(f.data).includes("reattach-marker"), 3000)).not.toBeNull();
    first.ws.close();
    await Bun.sleep(80);

    const again = connect(agent.server.port, "/ws/terminal");
    await again.opened;
    again.send({ type: "auth", token: device.token, session });
    const opened = await again.waitFrame((f) => f.type === "opened", 1500);
    expect(opened?.session).toBe(session);
    expect(await again.waitFrame((f) => f.type === "output" && String(f.data).includes("reattach-marker"), 1500)).not.toBeNull();

    again.ws.close();
    await Bun.sleep(80);
    const live = agent.hub.sessions.get(session);
    expect(live).toBeDefined();
    live!.disconnectedAt = Date.now() - 121_000;
    const expired = connect(agent.server.port, "/ws/terminal");
    await expired.opened;
    expired.send({ type: "auth", token: device.token, session });
    expect((await expired.waitFrame((f) => f.type === "error" && f.code === "session_expired", 1500))).not.toBeNull();
    expect(await expired.closeCode()).toBe(4403);
  } finally { agent.stop(); cleanup(dir); }
});

test("idle timeout closes the terminal at the configured limit", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir, { terminal_idle_seconds: 1 }));
  try {
    const device = seedDevice(store, ["control"]);
    const c = openTerminal(agent.server.port, device.token);
    await c.ready;
    const exited = await c.waitFrame((f) => f.type === "exited", 3500);
    expect(exited?.reason).toBe("idle_timeout");
    expect(store.listTerminalSessions()[0].close_reason).toBe("idle_timeout");
  } finally { agent.stop(); cleanup(dir); }
});

test("revoking a device mid-session closes the terminal within a tick", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"]);
    const c = openTerminal(agent.server.port, device.token);
    await c.ready;
    store.revokeDevice(device.id);
    const exited = await c.waitFrame((f) => f.type === "exited", 2500);
    expect(exited?.reason).toBe("revoked");
    expect(store.listTerminalSessions()[0].close_reason).toBe("revoked");
    await waitFor(() => c.closeEvents.length > 0, 1000);
    expect(c.closeEvents.length).toBeGreaterThan(0);
  } finally { agent.stop(); cleanup(dir); }
});

test("power endpoints default to dry run with exact argv, confirm word and audit rows", async () => {
  const dir = tempDir();
  const { agent, store, base } = start(makeConfig(dir));
  try {
    const control = seedDevice(store, ["control"]);
    const read = seedDevice(store, ["read"]);
    const post = (path: string, token: string, body?: unknown) => fetch(`${base}${path}`, {
      method: "POST",
      headers: { ...auth(token), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const sleep = await post("/power/sleep", control.token);
    expect(sleep.status).toBe(200);
    const sleepBody = await sleep.json();
    expect(sleepBody.command).toEqual(["systemctl", "suspend"]);
    expect(sleepBody).toMatchObject({ spawned: false, dry_run: true });

    const missingConfirm = await post("/power/reboot", control.token);
    expect(missingConfirm.status).toBe(400);
    expect((await missingConfirm.json()).error).toBe("confirm_required");
    const wrongConfirm = await post("/power/shutdown", control.token, { confirm: "yes" });
    expect(wrongConfirm.status).toBe(400);

    const reboot = await post("/power/reboot", control.token, { confirm: "confirm" });
    expect(reboot.status).toBe(200);
    expect((await reboot.json()).command).toEqual(["systemctl", "reboot"]);
    const shutdown = await post("/power/shutdown", control.token, { confirm: "confirm" });
    expect((await shutdown.json()).command).toEqual(["systemctl", "poweroff"]);

    const lock = await post("/power/lock", control.token);
    if (lock.status === 503) expect((await lock.json()).error).toBe("power_lock_unavailable");
    else {
      expect(lock.status).toBe(200);
      const command = (await lock.json()).command as string[];
      expect(["loginctl", "xdg-screensaver"]).toContain(command[0]);
    }
    expect((await post("/power/sleep", read.token)).status).toBe(403);

    const exported = await (await fetch(`${base}/audit/export`, { headers: auth(control.token) })).text();
    for (const action of ["power_sleep", "power_reboot", "power_shutdown"]) {
      expect(exported).toContain(`"action":"${action}"`);
      expect(exported).toContain(`"result":"dry_run"`);
    }
    expect(exported).not.toContain("systemctl reboot");
  } finally { agent.stop(); cleanup(dir); }
});

test("speedtest runs the injected program, stores a result and broadcasts an event", async () => {
  const dir = tempDir();
  const program = join(dir, "fake-speedtest.sh");
  writeFile(program, "#!/usr/bin/env bash\nprintf '%s\\n' '{\"download_mbps\":94.5,\"upload_mbps\":41.2,\"ping_ms\":12.3}'\nexit 0\n");
  chmodSync(program, 0o755);
  const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }));
  try {
    const control = seedDevice(store, ["control"]);
    const read = seedDevice(store, ["read"]);
    const metrics = connect(agent.server.port, "/ws/metrics");
    await metrics.opened;
    metrics.send({ type: "auth", token: read.token });
    await waitFor(() => metrics.frames.some((f) => typeof f.seq === "number"), 1500);

    const started = await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) });
    expect(started.status).toBe(200);
    expect((await started.json()).started).toBe(true);
    const event = await metrics.waitFrame((f) => f.type === "event" && f.event === "speedtest_result", 3000);
    expect(event?.download_mbps).toBe(94.5);
    expect(event?.upload_mbps).toBe(41.2);
    expect(event?.ping_ms).toBe(12.3);
    expect(event?.error).toBeUndefined();

    expect(await waitFor(() => store.latestSpeedtestResult() !== null, 2000)).toBe(true);
    const row = store.latestSpeedtestResult()!;
    expect(row.tool).toBe(program);
    expect(row.download_mbps).toBe(94.5);
    expect(row.error).toBeNull();
    const readBack = await fetch(`${base}/speedtest`, { headers: auth(read.token) });
    expect(readBack.status).toBe(200);
    expect((await readBack.json()).upload_mbps).toBe(41.2);
    metrics.ws.close();
  } finally { agent.stop(); cleanup(dir); }
});

test("speedtest busy and unavailable paths", async () => {
  const dir = tempDir();
  const program = join(dir, "slow-speedtest.sh");
  writeFile(program, "#!/usr/bin/env bash\nsleep 0.6\nprintf '%s\\n' '{\"download_mbps\":10,\"upload_mbps\":5,\"ping_ms\":20}'\nexit 0\n");
  chmodSync(program, 0o755);
  const firstAgent = start(makeConfig(dir, { speedtest_program: program }));
  try {
    const control = seedDevice(firstAgent.store, ["control"]);
    expect((await fetch(`${firstAgent.base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
    const busy = await fetch(`${firstAgent.base}/speedtest`, { method: "POST", headers: auth(control.token) });
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toBe("speedtest_busy");
    expect(await waitFor(() => firstAgent.store.latestSpeedtestResult() !== null, 4000)).toBe(true);
  } finally { firstAgent.agent.stop(); cleanup(dir); }

  const other = tempDir();
  const secondAgent = start(makeConfig(other), { speedtestProgram: "" });
  try {
    const control = seedDevice(secondAgent.store, ["control"]);
    const read = seedDevice(secondAgent.store, ["read"]);
    const unavailable = await fetch(`${secondAgent.base}/speedtest`, { method: "POST", headers: auth(control.token) });
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toBe("speedtest_unavailable");
    const lowScope = await fetch(`${secondAgent.base}/speedtest`, { method: "POST", headers: auth(read.token) });
    expect(lowScope.status).toBe(403);
    const none = await fetch(`${secondAgent.base}/speedtest`, { headers: auth(read.token) });
    expect(none.status).toBe(404);
    expect((await none.json()).error).toBe("speedtest_no_result");
  } finally { secondAgent.agent.stop(); cleanup(other); }
});


test("agent shutdown broadcasts agent_restarting and ends live terminal sessions", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    const control = seedDevice(store, ["control"]);
    const metrics = connect(agent.server.port, "/ws/metrics");
    await metrics.opened;
    metrics.send({ type: "auth", token: control.token });
    await waitFor(() => metrics.frames.some((f) => typeof f.seq === "number"), 1500);
    const terminal = openTerminal(agent.server.port, control.token);
    await terminal.ready;
    agent.stop();
    expect(await metrics.waitFrame((f) => f.type === "event" && f.event === "agent_restarting", 1500)).not.toBeNull();
    expect(await terminal.waitFrame((f) => f.type === "exited" && f.reason === "agent_shutdown", 1500)).not.toBeNull();
  } finally { agent.stop(); cleanup(dir); }
});

test("a failing audit insert refuses terminal spawn and power actions", async () => {
  const dir = tempDir();
  const { agent, store, base } = start(makeConfig(dir), { auditFailure: true });
  try {
    const control = seedDevice(store, ["control"]);
    const c = connect(agent.server.port, "/ws/terminal");
    await c.opened;
    c.send({ type: "auth", token: control.token });
    c.send({ type: "open", cols: 80, rows: 24 });
    expect(await c.waitFrame((f) => f.type === "error" && f.code === "audit_unavailable", 1500)).not.toBeNull();
    expect(agent.hub.sessions.size).toBe(0);
    const power = await fetch(`${base}/power/sleep`, { method: "POST", headers: auth(control.token) });
    expect(power.status).toBe(503);
    expect((await power.json()).error).toBe("audit_unavailable");
  } finally { agent.stop(); cleanup(dir); }
});

test("speedtest text fallback parses the plain Ookla report", () => {
  expect(parseSpeedtest("Download: 93.50 Mbit/s\nUpload: 41.25 Mbit/s\nPing: 11.200 ms\n"))
    .toEqual({ download_mbps: 93.5, upload_mbps: 41.25, ping_ms: 11.2 });
  expect(parseSpeedtest("nothing useful here")).toBeNull();
});
test("CLI power toggle flips the config default", () => {
  const dir = tempDir();
  try {
    makeConfig(dir);
    expect(cliJson(dir, ["power", "status"]).power_enabled).toBe(false);
    expect(cliJson(dir, ["power", "enable"]).power_enabled).toBe(true);
    expect(loadConfig(join(dir, "laplink.json")).power_enabled).toBe(true);
    expect(cliJson(dir, ["power", "disable"]).power_enabled).toBe(false);
  } finally { cleanup(dir); }
});

test("route allowlist matches the full architecture table", () => {
  const task4 = [
    "WS /ws/terminal", "POST /power/sleep", "POST /power/lock", "POST /power/reboot",
    "POST /power/shutdown", "POST /speedtest", "GET /speedtest",
  ];
  const full = [
    "GET /", "GET /status", "WS /ws/metrics", "WS /ws/terminal",
    "POST /power/sleep", "POST /power/lock", "POST /power/reboot", "POST /power/shutdown",
    "POST /speedtest", "GET /speedtest",
    "GET /files", "GET /files/stat", "GET /files/download", "GET /files/thumbnail", "GET /files/preview",
    "POST /files/uploads", "PUT /files/uploads/:id/chunks/:index", "GET /files/uploads/:id",
    "POST /files/uploads/:id/complete", "POST /files/mkdir", "POST /files/rename", "POST /files/trash", "POST /files/restore",
    "POST /devices/pair/start", "POST /devices/pair/submit", "GET /devices/pair/:session",
    "GET /devices", "POST /devices/:id/rotate", "POST /devices/:id/revoke", "GET /audit/export",
  ];
  expect([...TASK4_ROUTES].sort() as string[]).toEqual(task4.sort() as string[]);
  expect([...ARCHITECTURE_ROUTES].sort() as string[]).toEqual(full.sort() as string[]);
  expect(ARCHITECTURE_ROUTES.some((r) => r.includes("admin") || r.includes("shell"))).toBe(false);
});