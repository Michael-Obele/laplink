import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { auth, cleanup, makeConfig, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { resolveLoginShell } from "../src/programs.ts";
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

function writeProgram(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFile(path, "#!/usr/bin/env bash\n" + body + "\n");
  chmodSync(path, 0o755);
  return path;
}

test("1. terminal sockets receive no metrics sample frames", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir, { metrics_tick_seconds: 0.05 }));
  try {
    const device = seedDevice(store, ["control"]);
    const c = openTerminal(agent.server.port, device.token);
    await c.ready;
    await Bun.sleep(1500);
    expect(c.frames.length).toBeGreaterThan(0);
    for (const frame of c.frames) {
      expect(["opened", "output", "gap", "exited", "error"]).toContain(frame.type);
      expect(frame).not.toHaveProperty("seq");
      expect(frame).not.toHaveProperty("ts");
    }
  } finally { agent.stop(); cleanup(dir); }
});

test("2. login shell resolution: env wins, passwd fills the gap, /bin/bash is the last resort", () => {
  const dir = tempDir();
  try {
    const passwd = join(dir, "passwd");
    writeFile(passwd, "tester:x:4242:4242:Test:/home/tester:/bin/dash\n");
    expect(resolveLoginShell({ env: { SHELL: "/bin/bash", USER: "tester", HOME: "/home/x" }, passwdPath: passwd }).shell)
      .toBe("/bin/bash");
    expect(resolveLoginShell({ env: { SHELL: "", USER: "tester", HOME: "/home/x" }, passwdPath: passwd }).shell)
      .toBe("/bin/dash");
    expect(resolveLoginShell({ env: { USER: "tester", HOME: "/home/x" }, passwdPath: passwd }).shell)
      .toBe("/bin/dash");
    expect(resolveLoginShell({ env: { USER: "nobody", HOME: "/home/x" }, passwdPath: join(dir, "missing") }).shell)
      .toBe("/bin/bash");
    expect(resolveLoginShell({ env: { SHELL: "/bin/bash", USER: "tester" }, passwdPath: passwd }).home)
      .toBe("/home/tester");
  } finally { cleanup(dir); }
});

test("3. speedtest refuses to spawn when the start audit fails", async () => {
  const dir = tempDir();
  const marker = join(dir, "spawned.marker");
  const program = writeProgram(dir, "fake-speedtest.sh",
    `printf 'spawned' > "$SPEED_MARKER"\nprintf '%s\\n' '{"download_mbps":1,"upload_mbps":1,"ping_ms":1}'`);
  const before = process.env.SPEED_MARKER;
  process.env.SPEED_MARKER = marker;
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }), { auditFailure: true });
    try {
      const control = seedDevice(store, ["control"]);
      const response = await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) });
      expect(response.status).toBe(503);
      expect((await response.json()).error).toBe("audit_unavailable");
      await Bun.sleep(200);
      expect(existsSync(marker)).toBe(false);
      expect(store.latestSpeedtestResult()).toBeNull();
    } finally { agent.stop(); }
  } finally {
    if (before === undefined) delete process.env.SPEED_MARKER; else process.env.SPEED_MARKER = before;
    cleanup(dir);
  }
});

test("4. a failing finish audit still stores the result and flags the event", async () => {
  const dir = tempDir();
  const program = writeProgram(dir, "fake-speedtest.sh",
    `printf '%s\\n' '{"download_mbps":55.5,"upload_mbps":22.2,"ping_ms":7.7}'`);
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }), { speedtestFinishAuditFailure: true });
    try {
      const control = seedDevice(store, ["control"]);
      const read = seedDevice(store, ["read"]);
      const metrics = connect(agent.server.port, "/ws/metrics");
      await metrics.opened;
      metrics.send({ type: "auth", token: read.token });
      await waitFor(() => metrics.frames.some((f) => typeof f.seq === "number"), 1500);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      const event = await metrics.waitFrame((f) => f.type === "event" && f.event === "speedtest_result", 3000);
      expect(event?.audit).toBe("failed");
      expect(event?.download_mbps).toBe(55.5);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 2000)).toBe(true);
      const readBack = await fetch(`${base}/speedtest`, { headers: auth(read.token) });
      expect(readBack.status).toBe(200);
      expect((await readBack.json()).upload_mbps).toBe(22.2);
      metrics.ws.close();
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("5. a session-row failure spawns no shell and leaves no socket open", async () => {
  const dir = tempDir();
  const shell = writeProgram(dir, "fake-shell.sh", `printf 'spawned' > "$FAKE_SHELL_MARKER"\nexec sleep 30`);
  const positiveMarker = join(dir, "positive.marker");
  const failedMarker = join(dir, "failed.marker");
  const beforeShell = process.env.SHELL;
  const beforeMarker = process.env.FAKE_SHELL_MARKER;
  process.env.SHELL = shell;
  try {
    process.env.FAKE_SHELL_MARKER = positiveMarker;
    const good = start(makeConfig(dir));
    try {
      const device = seedDevice(good.store, ["control"]);
      const c = openTerminal(good.agent.server.port, device.token);
      await c.ready;
      expect(await waitFor(() => existsSync(positiveMarker), 2000)).toBe(true);
      c.send({ type: "close" });
      await c.waitFrame((f) => f.type === "exited", 2000);
    } finally { good.agent.stop(); }

    process.env.FAKE_SHELL_MARKER = failedMarker;
    const bad = start(makeConfig(dir, { db_path: join(dir, "bad.db") }), { terminalSessionFailure: true });
    try {
      const device = seedDevice(bad.store, ["control"]);
      const c = connect(bad.agent.server.port, "/ws/terminal");
      await c.opened;
      c.send({ type: "auth", token: device.token });
      c.send({ type: "open", cols: 80, rows: 24 });
      expect(await c.waitFrame((f) => f.type === "error", 2000)).not.toBeNull();
      expect(bad.agent.hub.sessions.size).toBe(0);
      expect(existsSync(failedMarker)).toBe(false);
      expect(bad.store.listTerminalSessions().length).toBe(0);
      expect(await c.closeCode()).toBeGreaterThan(0);
    } finally { bad.agent.stop(); }
  } finally {
    if (beforeShell === undefined) delete process.env.SHELL; else process.env.SHELL = beforeShell;
    if (beforeMarker === undefined) delete process.env.FAKE_SHELL_MARKER; else process.env.FAKE_SHELL_MARKER = beforeMarker;
    cleanup(dir);
  }
});

test("6. a live gap sends only the retained tail of the ring", async () => {
  const dir = tempDir();
  const shell = writeProgram(dir, "flood-shell.sh",
    `printf 'A%.0s' {1..4000}\nprintf '%s' "$FLOOD_MARKER"\nexec sleep 30`);
  const marker = "NEWEST-TAIL-MARKER";
  const beforeShell = process.env.SHELL;
  const beforeMarker = process.env.FLOOD_MARKER;
  process.env.SHELL = shell;
  process.env.FLOOD_MARKER = marker;
  try {
    const { agent, store } = start(makeConfig(dir), { terminalRingBytes: 256 });
    try {
      const device = seedDevice(store, ["control"]);
      const c = openTerminal(agent.server.port, device.token);
      const session = await c.ready;
      expect(await c.waitFrame((f) => f.type === "gap", 3000)).not.toBeNull();
      await Bun.sleep(120);
      for (let i = 0; i < c.frames.length; i++) {
        if (c.frames[i].type !== "gap") continue;
        const next = c.frames.slice(i + 1).find((f) => f.type === "output");
        expect(next).toBeDefined();
        expect(String(next!.data).length).toBeLessThanOrEqual(256);
      }
      c.ws.close();
      await Bun.sleep(80);
      const again = connect(agent.server.port, "/ws/terminal");
      await again.opened;
      again.send({ type: "auth", token: device.token, session });
      await again.waitFrame((f) => f.type === "opened", 1500);
      await Bun.sleep(120);
      const outputs = again.frames.filter((f) => f.type === "output");
      expect(outputs.length).toBeGreaterThan(0);
      expect(String(outputs[outputs.length - 1].data).endsWith(marker)).toBe(true);
    } finally { agent.stop(); }
  } finally {
    if (beforeShell === undefined) delete process.env.SHELL; else process.env.SHELL = beforeShell;
    if (beforeMarker === undefined) delete process.env.FLOOD_MARKER; else process.env.FLOOD_MARKER = beforeMarker;
    cleanup(dir);
  }
});

test("7. speedtest retries without --format=json after a nonzero exit and parses text", async () => {
  const dir = tempDir();
  const program = writeProgram(dir, "fallback-speedtest.sh",
    `if [ "$1" = "--format=json" ]; then exit 1; fi\nprintf 'Download: 88.80 Mbit/s\\nUpload: 33.20 Mbit/s\\nPing: 9.500 ms\\n'`);
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }));
    try {
      const control = seedDevice(store, ["control"]);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 3000)).toBe(true);
      const row = store.latestSpeedtestResult()!;
      expect(row.error).toBeNull();
      expect(row.download_mbps).toBe(88.8);
      expect(row.upload_mbps).toBe(33.2);
      expect(row.ping_ms).toBe(9.5);
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("8. a pure text speedtest program works end to end", async () => {
  const dir = tempDir();
  const program = writeProgram(dir, "text-speedtest.sh",
    `printf 'Download: 12.50 Mbit/s\\nUpload: 6.25 Mbit/s\\nPing: 21.0 ms\\n'`);
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }));
    try {
      const control = seedDevice(store, ["control"]);
      const read = seedDevice(store, ["read"]);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 3000)).toBe(true);
      const result = await fetch(`${base}/speedtest`, { headers: auth(read.token) });
      expect(result.status).toBe(200);
      const row = await result.json();
      expect(row.download_mbps).toBe(12.5);
      expect(row.upload_mbps).toBe(6.25);
      expect(row.ping_ms).toBe(21);
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});


test("10. watchdog during attempt 1 ends the run, clears busy and records the timeout", async () => {
  const dir = tempDir();
  const countFile = join(dir, "count");
  const pidFile = join(dir, "pid");
  const program = writeProgram(dir, "hang-json-speedtest.sh", [
    "count=0",
    `if [ -f "${countFile}" ]; then count=$(cat "${countFile}"); fi`,
    "count=$((count+1))",
    `printf "%s" "$count" > "${countFile}"`,
    'if [ "$1" = "--format=json" ] && [ "$count" -eq 1 ]; then',
    `  printf "%s" "$$" > "${pidFile}"`,
    "  exec sleep 60",
    "fi",
    `printf '%s\\n' '{"download_mbps":1,"upload_mbps":1,"ping_ms":1}'`,
  ].join("\n"));
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }), { speedtestTimeoutMs: 1000 });
    try {
      const control = seedDevice(store, ["control"]);
      const read = seedDevice(store, ["read"]);
      const metrics = connect(agent.server.port, "/ws/metrics");
      await metrics.opened;
      metrics.send({ type: "auth", token: read.token });
      await waitFor(() => metrics.frames.some((f) => typeof f.seq === "number"), 1500);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 3000)).toBe(true);
      const row = store.latestSpeedtestResult()!;
      expect(row.error).toBe("speedtest_timeout");
      const event = await metrics.waitFrame((f) => f.type === "event" && f.event === "speedtest_result", 2000);
      expect(event?.error).toBe("speedtest_timeout");
      metrics.ws.close();
      const pid = readFileSync(pidFile, "utf8").trim();
      expect(pid).not.toBe("");
      await waitFor(() => !existsSync(`/proc/${pid}`), 500);
      expect(existsSync(`/proc/${pid}`)).toBe(false);
      // The timed-out fake only hangs on its first call, so this POST also proves busy cleared.
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult()?.error === null, 2000)).toBe(true);
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("11. a fast JSON failure still falls back to text under the short watchdog", async () => {
  const dir = tempDir();
  const program = writeProgram(dir, "fallback-short-speedtest.sh",
    `if [ "$1" = "--format=json" ]; then exit 1; fi\nprintf 'Download: 77.70 Mbit/s\\nUpload: 44.40 Mbit/s\\nPing: 6.600 ms\\n'`);
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }), { speedtestTimeoutMs: 1000 });
    try {
      const control = seedDevice(store, ["control"]);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 3000)).toBe(true);
      const row = store.latestSpeedtestResult()!;
      expect(row.error).toBeNull();
      expect(row.download_mbps).toBe(77.7);
      expect(row.upload_mbps).toBe(44.4);
      expect(row.ping_ms).toBe(6.6);
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("12. watchdog during the no-flag retry also ends the run", async () => {
  const dir = tempDir();
  const pidFile = join(dir, "retry-pid");
  const program = writeProgram(dir, "hang-retry-speedtest.sh", [
    'if [ "$1" = "--format=json" ]; then',
    "  printf '%s\\n' 'not-json'",
    "  exit 0",
    "fi",
    `printf "%s" "$$" > "${pidFile}"`,
    "exec sleep 60",
  ].join("\n"));
  try {
    const { agent, store, base } = start(makeConfig(dir, { speedtest_program: program }), { speedtestTimeoutMs: 1000 });
    try {
      const control = seedDevice(store, ["control"]);
      expect((await fetch(`${base}/speedtest`, { method: "POST", headers: auth(control.token) })).status).toBe(200);
      expect(await waitFor(() => store.latestSpeedtestResult() !== null, 3000)).toBe(true);
      const row = store.latestSpeedtestResult()!;
      expect(row.error).toBe("speedtest_timeout");
      expect(row.download_mbps).toBeNull();
      const pid = readFileSync(pidFile, "utf8").trim();
      expect(pid).not.toBe("");
      await waitFor(() => !existsSync(`/proc/${pid}`), 500);
      expect(existsSync(`/proc/${pid}`)).toBe(false);
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});
test("9. text parser accepts Ookla bandwidth fields as bytes per second", () => {
  expect(parseSpeedtest('{"download":{"bandwidth":12500000},"upload":{"bandwidth":5000000},"ping":{"latency":15}}'))
    .toEqual({ download_mbps: 100, upload_mbps: 40, ping_ms: 15 });
  expect(parseSpeedtest("Download: 1.25 Mbps\nUpload: 0.50 Mbps\nPing: 3 ms"))
    .toEqual({ download_mbps: 1.25, upload_mbps: 0.5, ping_ms: 3 });
});