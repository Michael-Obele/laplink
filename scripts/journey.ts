#!/usr/bin/env bun
// Laplink local acceptance journey (Task 9, M9 no-human-safe parts).
// Run from repo root: bun scripts/journey.ts
// Boots the real agent (bun agent/src/index.ts) on an ephemeral loopback
// port with temp config/DB/roots under os.tmpdir(), drives the real APIs
// and the real admin CLI (bun agent/src/cli.ts admin ...), prints one
// PASS/FAIL line per step, kills the server in finally, exits non-zero
// on any FAIL. Never spawns a real power or speedtest binary: power is
// dry-run (power_enabled=false) and speedtest uses a fake program.

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MARKER = "laplink-journey-marker-9";
const FAKE_SPEED = { download_mbps: 94.5, upload_mbps: 41.2, ping_ms: 12.3 };

let failures = 0;
let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let tempDir = "";
const sockets: WebSocket[] = [];

function step(name: string, ok: boolean, detail: string): void {
  console.log((ok ? "PASS" : "FAIL") + " " + name + ": " + detail);
  if (!ok) failures += 1;
}
async function runStep(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const detail = await fn();
    step(name, true, detail);
  } catch (error) {
    step(name, false, error instanceof Error ? error.message : String(error));
  }
}
function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const sleep = (ms: number) => Bun.sleep(ms);

async function waitFor(predicate: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(20);
  }
  return predicate();
}

function freePort(): number {
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {}, open() {}, close() {} },
  });
  const port = probe.port;
  probe.stop();
  return port;
}

async function stopServer(): Promise<void> {
  const proc = serverProc;
  serverProc = null;
  if (!proc) return;
  try { proc.kill("SIGTERM"); } catch { /* already gone */ }
  const exited = await Promise.race([
    proc.exited.then(() => true),
    sleep(5000).then(() => false),
  ]);
  if (!exited) {
    try { proc.kill("SIGKILL"); } catch { /* already gone */ }
    await Promise.race([proc.exited.catch(() => undefined), sleep(3000)]);
  }
}

async function startServer(configPath: string, port: number): Promise<string> {
  serverProc = Bun.spawn(["bun", "agent/src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, LAPLINK_CONFIG: configPath, LAPLINK_PORT: String(port) },
    stdout: "pipe",
    stderr: "pipe",
  });
  const proc = serverProc;
  const base = "http://127.0.0.1:" + port;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error("agent exited early with code " + proc.exitCode);
    try {
      const res = await fetch(base + "/status");
      if (res.status === 401) { await res.text(); return base; }
      await res.text();
    } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error("agent did not answer on " + base + " within 15s");
}

function runCli(args: string[], configPath: string, port: number) {
  const result = Bun.spawnSync(["bun", "agent/src/cli.ts", "admin", ...args, "--config", configPath], {
    cwd: REPO,
    env: { ...process.env, LAPLINK_CONFIG: configPath, LAPLINK_PORT: String(port) },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

type Frame = Record<string, any>;

function connectWs(base: string, path: string) {
  const frames: Frame[] = [];
  const ws = new WebSocket(base.replace(/^http/, "ws") + path);
  sockets.push(ws);
  ws.onmessage = (event) => {
    try { frames.push(JSON.parse(String(event.data))); } catch { /* ignore */ }
  };
  const opened = new Promise<void>((resolveP, rejectP) => {
    ws.onopen = () => resolveP();
    ws.onerror = () => rejectP(new Error("websocket " + path + " open failed"));
  });
  const send = (frame: Frame) => ws.send(JSON.stringify(frame));
  const waitFrame = async (predicate: (f: Frame) => boolean, ms: number): Promise<Frame | null> => {
    const found = await waitFor(() => frames.some(predicate), ms);
    return found ? (frames.find(predicate) ?? null) : null;
  };
  return { ws, frames, opened, send, waitFrame };
}

async function main(): Promise<void> {
  const startedAt = Date.now();

  let token = "";
  let deviceId = "";
  let base = "";
  let metrics: ReturnType<typeof connectWs> | null = null;

  const auth = () => ({ authorization: "Bearer " + token });
  const api = async (method: string, path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { method, ...init, headers: { ...auth(), ...(init.headers ?? {}) } });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body, text, headers: res.headers };
  };
  const status = async () => {
    const r = await api("GET", "/status");
    check(r.status === 200, "GET /status -> " + r.status + " " + r.text.slice(0, 200));
    return r.body as any;
  };

  try {
    tempDir = mkdtempSync(join(tmpdir(), "laplink-journey-"));
    const docsRoot = join(tempDir, "docs");
    const dropRoot = join(tempDir, "drop");
    const mediaRoot = join(tempDir, "media");
    mkdirSync(docsRoot, { recursive: true });
    mkdirSync(dropRoot, { recursive: true });
    mkdirSync(mediaRoot, { recursive: true });
    writeFileSync(join(docsRoot, "hello.txt"), "laplink journey seed\n");

    const fakeSpeedtest = join(tempDir, "fake-speedtest.sh");
    const fakeJson = "{\"download_mbps\":" + FAKE_SPEED.download_mbps + ",\"upload_mbps\":" + FAKE_SPEED.upload_mbps + ",\"ping_ms\":" + FAKE_SPEED.ping_ms + "}";
    writeFileSync(fakeSpeedtest, "#!/usr/bin/env bash\nprintf '%s\\n' '" + fakeJson + "'\nexit 0\n");
    chmodSync(fakeSpeedtest, 0o755);

    const configPath = join(tempDir, "laplink.json");
    const config = {
      roots: [{ id: "docs", path: docsRoot }],
      write_roots: [{ id: "drop", path: dropRoot }],
      scopes_at_confirm: ["read"],
      db_path: join(tempDir, "agent.db"),
      pairing_ttl_seconds: 300,
      metrics_tick_seconds: 1,
      metrics_ring_samples: 3600,
      inhibit_sleep: false,
      terminal_max_sessions: 3,
      terminal_idle_seconds: 1800,
      power_enabled: false,
      speedtest_program: fakeSpeedtest,
      sftp_enabled: false,
      sftp_port: 2222,
      sftp_user: "laplink",
      sftp_sidecar: "sftpgo",
      sftp_config_path: join(tempDir, "sftpgo.json"),
      sftp_key_dir: join(tempDir, "sftp-keys"),
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
    const port1 = freePort();
    const pairCli = runCli(["pair", "start"], configPath, port1);
    check(pairCli.exitCode === 0, "setup CLI pair start failed: " + pairCli.stderr.trim());
    const pairSession = pairCli.stdout.match(/session_id: (\S+)/)?.[1] ?? "";
    const pairSecret = pairCli.stdout.match(/secret: (\S+)/)?.[1] ?? "";
    const pairCode = pairCli.stdout.match(/code: (\d{6})/)?.[1] ?? "";
    check(pairSession && pairSecret && pairCode, "setup CLI pair start output missing session/secret/code");
    const syncCli = runCli(["sftp", "sync"], configPath, port1);
    check(syncCli.exitCode === 0, "setup CLI sftp sync failed: " + syncCli.stderr.trim());

    base = await startServer(configPath, port1);

    await runStep("pair", async () => {
      const started = await fetch(base + "/devices/pair/start", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: pairSession, secret: pairSecret }),
      });
      check(started.status === 200, "POST /devices/pair/start -> " + started.status);
      await started.text();
      const submitted = await fetch(base + "/devices/pair/submit", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: pairSession, secret: pairSecret, code: pairCode, name: "journey" }),
      });
      const minted = await submitted.json().catch(() => ({})) as any;
      check(submitted.status === 200 && minted.state === "pending" && typeof minted.token === "string",
        "POST /devices/pair/submit -> " + submitted.status + " state=" + String(minted.state ?? "") + " error=" + String(minted.error ?? ""));
      token = minted.token;
      deviceId = minted.device_id;
      const pending = await fetch(base + "/status", { headers: auth() });
      const pendingBody = await pending.json().catch(() => ({})) as any;
      check(pending.status === 403 && pendingBody.error === "device_pending",
        "pending token /status -> " + pending.status + " " + JSON.stringify(pendingBody).slice(0, 120));
      const confirmed = runCli(["devices", "confirm", deviceId, "--read", "--write", "--control"], configPath, port1);
      check(confirmed.exitCode === 0, "CLI devices confirm failed: " + confirmed.stderr.trim());
      const confirmBody = JSON.parse(confirmed.stdout) as any;
      check(JSON.stringify(confirmBody.scopes) === JSON.stringify(["read", "write", "control"]),
        "confirm scopes " + JSON.stringify(confirmBody.scopes));
      const after = await fetch(base + "/status", { headers: auth() });
      check(after.status === 200, "confirmed token /status -> " + after.status);
      await after.text();
      return "CLI pair start + API submit minted pending token; CLI confirm granted read,write,control; pending /status 403 device_pending, confirmed /status 200 (device " + deviceId + ")";
    });

    await runStep("doctor", async () => {
      const doctor = runCli(["doctor"], configPath, port1);
      const joined = doctor.stdout.trim().split("\n").join(" | ");
      check(doctor.exitCode === 0, "CLI doctor exit " + doctor.exitCode + ": " + joined + " " + doctor.stderr.trim());
      check(doctor.stdout.includes("PASS config") && doctor.stdout.includes("PASS db"),
        "doctor output missing PASS config/db: " + joined);
      const lines = doctor.stdout.trim().split("\n");
      const counts = ["PASS", "WARN", "FAIL"].map((k) => k + "=" + lines.filter((l) => l.startsWith(k)).length).join(" ");
      return "CLI doctor exit 0 (" + counts + ")";
    });

    await runStep("status-battery", async () => {
      const t0 = Date.now();
      const body = await status();
      const elapsed = Date.now() - t0;
      const pct = body.battery?.percent;
      check(typeof pct === "number" && pct >= 0 && pct <= 100,
        "battery.percent=" + JSON.stringify(pct) + " reasons=" + JSON.stringify(body.battery?.reasons));
      check(elapsed < 1000, "/status took " + elapsed + "ms (>=1000ms)");
      check(body.agent?.sftp?.state === "synced", "initial sftp state=" + JSON.stringify(body.agent?.sftp?.state) + " (expected synced after setup sync)");
      const shell = await fetch(base + "/");
      const shellText = await shell.text();
      check(shell.status === 200 && (shell.headers.get("content-type") ?? "").includes("text/html") && shellText.includes("<html"),
        "GET / -> " + shell.status + " " + (shell.headers.get("content-type") ?? "") + " (expected 200 text/html shell from agent/static)");
      return "GET /status 200 in " + elapsed + "ms; battery.percent=" + pct + " state=" + body.battery.state + "; agent.sftp.state=synced; GET / 200 text/html app shell";
    });

    await runStep("metrics-ws", async () => {
      metrics = connectWs(base, "/ws/metrics");
      await metrics.opened;
      metrics.send({ type: "auth", token });
      const t0 = Date.now();
      await sleep(5000);
      const seqs = metrics.frames.filter((f) => typeof f.seq === "number").map((f) => f.seq as number);
      const elapsed = Date.now() - t0;
      check(seqs.length >= 4, "only " + seqs.length + " samples in " + elapsed + "ms");
      for (let i = 1; i < seqs.length; i++) {
        check(seqs[i] === seqs[i - 1] + 1, "seq gap: " + seqs[i - 1] + " -> " + seqs[i] + " at index " + i);
      }
      check(seqs[seqs.length - 1] - seqs[0] >= 3, "seq span " + seqs[0] + ".." + seqs[seqs.length - 1] + " too small (no live ticks)");
      return "collected " + seqs.length + " samples over ~" + elapsed + "ms, seq " + seqs[0] + ".." + seqs[seqs.length - 1] + ", zero gaps";
    });

    const content = new Uint8Array(1024 * 1024);
    for (let i = 0; i < content.length; i++) content[i] = i % 251;
    const expectedHash = sha256(content);

    await runStep("files-upload-download", async () => {
      const opened = await api("POST", "/files/uploads", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_id: "drop", path: "journey.bin", total_bytes: content.length, sha256: expectedHash, overwrite: false }),
      });
      check(opened.status === 200 && typeof opened.body?.id === "string", "POST /files/uploads -> " + opened.status + " " + opened.text.slice(0, 200));
      const uploadId = opened.body.id as string;
      const chunk = await api("PUT", "/files/uploads/" + uploadId + "/chunks/0", { body: content as unknown as BodyInit });
      check(chunk.status === 200, "PUT chunk 0 -> " + chunk.status + " " + chunk.text.slice(0, 200));
      const completed = await api("POST", "/files/uploads/" + uploadId + "/complete");
      check(completed.status === 200 && completed.body?.sha256 === expectedHash,
        "POST complete -> " + completed.status + " " + completed.text.slice(0, 200));
      const down = await fetch(base + "/files/download?root_id=drop&path=journey.bin", { headers: auth() });
      check(down.status === 200, "GET download -> " + down.status);
      const downloaded = new Uint8Array(await down.arrayBuffer());
      check(downloaded.length === content.length, "downloaded " + downloaded.length + " bytes, expected " + content.length);
      check(sha256(downloaded) === expectedHash, "download sha256 " + sha256(downloaded) + " != " + expectedHash);
      return "1MiB chunked upload (1 chunk) + complete + download; sha256 match " + expectedHash.slice(0, 16) + "...";
    });

    await runStep("files-trash-restore", async () => {
      const trashed = await api("POST", "/files/trash", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_id: "drop", path: "journey.bin" }),
      });
      check(trashed.status === 200 && typeof trashed.body?.id === "string", "POST /files/trash -> " + trashed.status + " " + trashed.text.slice(0, 200));
      check(!existsSync(join(dropRoot, "journey.bin")), "file still present after trash");
      const restored = await api("POST", "/files/restore", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: trashed.body.id }),
      });
      check(restored.status === 200, "POST /files/restore -> " + restored.status + " " + restored.text.slice(0, 200));
      const onDisk = new Uint8Array(readFileSync(join(dropRoot, "journey.bin")));
      check(sha256(onDisk) === expectedHash, "restored bytes sha256 mismatch");
      return "trash removed journey.bin, restore returned it byte-identical (sha256 match)";
    });

    await runStep("terminal", async () => {
      const term = connectWs(base, "/ws/terminal");
      await term.opened;
      term.send({ type: "auth", token });
      term.send({ type: "open", cols: 80, rows: 24 });
      const openedFrame = await term.waitFrame((f) => f.type === "opened", 5000);
      check(openedFrame !== null, "terminal did not open (no opened frame in 5s)");
      term.send({ type: "input", data: "echo " + MARKER + "\n" });
      const echoed = await term.waitFrame((f) => f.type === "output" && String(f.data).includes(MARKER), 5000);
      check(echoed !== null, "echo marker did not round-trip in 5s");
      term.send({ type: "close" });
      const exited = await term.waitFrame((f) => f.type === "exited", 5000);
      check(exited !== null, "terminal did not exit after close frame");
      term.ws.close();
      const exported = await api("GET", "/audit/export");
      check(exported.status === 200, "GET /audit/export -> " + exported.status);
      check(exported.text.includes("terminal_open") && exported.text.includes("terminal_close"),
        "audit export missing terminal_open/terminal_close rows");
      check(!exported.text.includes(MARKER), "audit export leaked terminal marker content");
      return "echo marker round-tripped in PTY; audit export has terminal_open/terminal_close and NOT the marker";
    });

    await runStep("power-dry-run", async () => {
      const res = await fetch(base + "/power/lock", { method: "POST", headers: auth() });
      const body = await res.json().catch(() => ({})) as any;
      check(res.status === 200, "POST /power/lock -> " + res.status + " " + JSON.stringify(body).slice(0, 200));
      check(body.dry_run === true && body.spawned === false, "expected dry_run:true spawned:false, got " + JSON.stringify(body));
      check(Array.isArray(body.command) && body.command.length >= 1 && body.command.every((c: unknown) => typeof c === "string"),
        "command is not a non-empty argv array: " + JSON.stringify(body.command));
      return "POST /power/lock dry-run returned argv " + JSON.stringify(body.command) + " spawned=false";
    });

    await runStep("speedtest-fake", async () => {
      check(metrics !== null, "metrics socket closed before speedtest step");
      const startedRes = await fetch(base + "/speedtest", { method: "POST", headers: auth() });
      const startedBody = await startedRes.json().catch(() => ({})) as any;
      check(startedRes.status === 200 && startedBody.started === true,
        "POST /speedtest -> " + startedRes.status + " " + JSON.stringify(startedBody).slice(0, 200));
      const event = await metrics.waitFrame((f) => f.type === "event" && f.event === "speedtest_result", 8000);
      check(event !== null, "no speedtest_result event on /ws/metrics in 8s");
      check(event.download_mbps === FAKE_SPEED.download_mbps && event.upload_mbps === FAKE_SPEED.upload_mbps && event.ping_ms === FAKE_SPEED.ping_ms,
        "event " + JSON.stringify(event) + " != fake " + JSON.stringify(FAKE_SPEED));
      const readBack = await api("GET", "/speedtest");
      check(readBack.status === 200 && readBack.body?.download_mbps === FAKE_SPEED.download_mbps,
        "GET /speedtest read-back -> " + readBack.status + " " + readBack.text.slice(0, 200));
      metrics.ws.close();
      metrics = null;
      return "fake program event speedtest_result download=" + event.download_mbps + " upload=" + event.upload_mbps + " ping=" + event.ping_ms + " matches; GET /speedtest read-back matches";
    });

    await runStep("sftp-drift", async () => {
      const cfg = JSON.parse(readFileSync(configPath, "utf8")) as any;
      cfg.roots.push({ id: "media", path: mediaRoot });
      writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n");
      await stopServer();
      const port2 = freePort();
      base = await startServer(configPath, port2);
      const drifted = await status();
      check(drifted.agent?.sftp?.state === "drifted" && drifted.sftp?.state === "drifted",
        "agent.sftp.state=" + JSON.stringify(drifted.agent?.sftp?.state) + " sftp.state=" + JSON.stringify(drifted.sftp?.state) + " (expected drifted after roots change + restart)");
      const sync2 = runCli(["sftp", "sync"], configPath, port2);
      check(sync2.exitCode === 0, "CLI sftp sync after drift failed: " + sync2.stderr.trim());
      const cleared = await status();
      check(cleared.agent?.sftp?.state === "synced", "after sync agent.sftp.state=" + JSON.stringify(cleared.agent?.sftp?.state) + " (expected synced)");
      return "roots change + restart -> agent.sftp.state=drifted; CLI sftp sync -> synced";
    });

    await runStep("rotate", async () => {
      const oldToken = token;
      const rotated = await api("POST", "/devices/" + deviceId + "/rotate");
      check(rotated.status === 200 && typeof rotated.body?.token === "string" && rotated.body.token !== oldToken,
        "POST rotate -> " + rotated.status + " state=" + String(rotated.body?.state ?? "") + " error=" + String(rotated.body?.error ?? ""));
      token = rotated.body.token;
      const oldStatus = await fetch(base + "/status", { headers: { authorization: "Bearer " + oldToken } });
      check(oldStatus.status === 401, "old token /status -> " + oldStatus.status + " (expected 401)");
      await oldStatus.text();
      const newStatus = await fetch(base + "/status", { headers: auth() });
      check(newStatus.status === 200, "new token /status -> " + newStatus.status + " (expected 200)");
      await newStatus.text();
      return "self-rotate minted new token; old token 401, new token 200";
    });

    await runStep("revoke", async () => {
      const revoked = await api("POST", "/devices/" + deviceId + "/revoke");
      check(revoked.status === 200 && revoked.body?.revoked === true, "POST revoke -> " + revoked.status + " " + revoked.text.slice(0, 200));
      const after = await fetch(base + "/status", { headers: auth() });
      const body = await after.json().catch(() => ({})) as any;
      check(after.status === 401, "revoked token /status -> " + after.status + " " + JSON.stringify(body).slice(0, 120) + " (expected 401)");
      return "revoke ok; next /status with revoked token 401 (" + (body.error ?? "unauthenticated") + ")";
    });
  } catch (error) {
    step("setup", false, error instanceof Error ? error.message : String(error));
  } finally {
    for (const ws of sockets) { try { ws.close(); } catch { /* already closed */ } }
    await stopServer();
    const elapsed = Date.now() - startedAt;
    if (process.env.LAPLINK_JOURNEY_KEEP === "1") {
      console.log("kept temp dir " + tempDir + " (LAPLINK_JOURNEY_KEEP=1)");
    } else if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
    console.log("JOURNEY " + (failures === 0 ? "PASS" : "FAIL") + ": " + failures + " failed step(s) in " + elapsed + "ms");
  }
  process.exitCode = failures > 0 ? 1 : 0;
}

await main();