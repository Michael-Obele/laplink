import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { ConfigError, loadConfig, resolveRoots, saveConfig, type AgentConfig } from "./config.ts";
import { AgentStore, mintToken, randomId, parseScopes, type AuditRow } from "./store.ts";
import { SFTP_KEY_WARNING, SftpError, ensureKeypair, rotateKeypair, sftpPaths, sftpSettings, sftpState, syncSidecar, type SyncResult } from "./sftp.ts";
import { resolveProgram } from "./programs.ts";
import * as QRCode from "qrcode";

const USAGE = `Usage: bun src/cli.ts admin <command> [args]

  roots add <id> <path> [--write]   Add an allowlisted root (--write makes it writable)
  roots list                        List roots with id, path and writable flag
  roots remove <id>                 Remove a root by id
  pair start                        Print QR payload, 6-digit code and pairing secret
  devices list                      List paired devices and scopes
  devices confirm <id> [--read] [--write] [--control]
                                    Enable a pending device and grant scopes (default read)
  devices revoke <id>               Revoke a device locally
  devices rotate <id>               Rotate a device token locally; print the new token once
  power enable                      Allow real power spawns (dry run is the default)
  power disable                     Restore the safe dry-run default
  power status                      Print power_enabled
  trash list                        List trashed items
  trash purge                       Delete all trashed items and their rows
  sftp sync                         Generate the sidecar config from roots (idempotent)
  sftp key show                     Generate a keypair if needed, then print the private key once
  sftp key rotate                   Replace the keypair; the old key dies at the next sync
  doctor                            Print PASS/WARN/FAIL health checks (local; never prints secrets)
`;

function die(code: string, message: string): never {
  console.error(`${code}: ${message}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
if (argv[0] !== "admin") { console.error(USAGE); process.exit(2); }
let configPath = process.env.LAPLINK_CONFIG ?? "./laplink.json";
const configIndex = argv.indexOf("--config");
if (configIndex >= 0) {
  configPath = argv[configIndex + 1] ?? die("bad_request", "--config needs a path");
  argv.splice(configIndex, 2);
}
const config = loadConfig(configPath);
const configDir = dirname(resolve(configPath));
// Doctor opens its own store inside a try/catch so a broken DB path reports
// a FAIL line instead of crashing before any check can print.
const isDoctor = argv[1] === "doctor";
let store!: AgentStore;
if (!isDoctor) store = new AgentStore(config.db_path, { auditFailure: process.env.LAPLINK_CLI_AUDIT_FAILURE === "1" });
const args = argv.slice(1);
const has = (flag: string) => args.includes(flag);
const positional = args.filter((a) => !a.startsWith("--"));
const now = () => Date.now();

function audit(action: string, path: string, result: string, deviceId: string | null = null): void {
  try { store.insertAudit({ device_id: deviceId, path, action, bytes: 0, result, created_at: now() }); } catch { /* non-mutating CLI commands are best effort */ }
}
function failClosed(row: AuditRow, mutation: () => void): void {
  try { store.auditMutation(row, mutation); }
  catch { die("audit_unavailable", "audit insert failed; command made no change"); }
}

// Strict MagicDNS host[:port] from `tailscale serve status --json`: lowercase
// labels ending in .ts.net and an optional integer port in 1..65535.
const SERVE_HOST_PORT = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ts\.net)(?::([1-9]\d{0,4}))?$/;
function validServeHostPort(key: string): boolean {
  const match = SERVE_HOST_PORT.exec(key);
  if (!match) return false;
  const port = match[2] === undefined ? 443 : Number(match[2]);
  return port >= 1 && port <= 65535;
}

// Private Tailscale Serve entry pointing at the agent's loopback listener.
// `tailscale serve status --json` keys Web by "<host>:<port>" (no port means
// 443); AllowFunnel marks public Funnel entries as true. Any probe failure is
// non-fatal: app_url is simply omitted with a Serve hint.
function serveAppUrl(program: string | null, port: number): string | null {
  if (!program) return null;
  try {
    const proc = Bun.spawnSync([program, "serve", "status", "--json"], {
      stdout: "pipe", stderr: "pipe", timeout: 2_000,
    });
    if (proc.exitCode !== 0) return null;
    const parsed: unknown = JSON.parse(new TextDecoder().decode(proc.stdout));
    const status = parsed as {
      Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>;
      AllowFunnel?: Record<string, unknown>;
    };
    const web = status?.Web;
    if (!web || typeof web !== "object") return null;
    const allowFunnel = status.AllowFunnel && typeof status.AllowFunnel === "object" ? status.AllowFunnel : {};
    const targets = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    const matches = Object.keys(web)
      .filter((key) => allowFunnel[key] !== true && validServeHostPort(key))
      .filter((key) => {
        const proxy = web[key]?.Handlers?.["/"]?.Proxy;
        return typeof proxy === "string" && targets.has(proxy);
      })
      .sort();
    return matches.length ? `https://${matches[0]}` : null;
  } catch {
    return null;
  }
}

try {
  const group = positional[0] ?? "help";
  const command = positional[1] ?? "help";

  if (group === "help") console.log(USAGE);

  else if (group === "roots" && command === "add") {
    const id = positional[2], path = positional[3];
    if (!id || !path) die("bad_request", "roots add needs <id> <path>");
    const writable = has("--write");
    const candidate: AgentConfig = {
      ...config,
      roots: [...config.roots.filter((r) => r.id !== id), ...(writable ? [] : [{ id, path }])],
      write_roots: [...config.write_roots.filter((r) => r.id !== id), ...(writable ? [{ id, path }] : [])],
    };
    try { resolveRoots(candidate); } catch { die("config_overlapping_roots", "root ids must be unique and canonical roots must not overlap or nest"); }
    saveConfig(candidate, configPath);
    console.log(JSON.stringify({ id, path, writable }));
  }

  else if (group === "roots" && command === "list") {
    console.log(JSON.stringify(resolveRoots(config) && [
      ...config.roots.map((r) => ({ ...r, writable: false })),
      ...config.write_roots.map((r) => ({ ...r, writable: true })),
    ]));
  }

  else if (group === "roots" && command === "remove") {
    const id = positional[2];
    if (!id) die("bad_request", "roots remove needs <id>");
    const candidate: AgentConfig = { ...config, roots: config.roots.filter((r) => r.id !== id), write_roots: config.write_roots.filter((r) => r.id !== id) };
    resolveRoots(candidate);
    saveConfig(candidate, configPath);
    console.log(JSON.stringify({ removed: id }));
  }

  else if (group === "pair" && command === "start") {
    const sessionId = "ses_" + randomId();
    const secret = randomBytes(32).toString("base64url");
    const code = String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0");
    failClosed(
      { device_id: null, path: sessionId, action: "pair_start", bytes: 0, result: "ok", created_at: now() },
      () => store.createPairing(sessionId, secret, code, config.pairing_ttl_seconds * 1000),
    );
    // Only a verified private Serve entry to the agent's loopback listener
    // becomes app_url: port 443 may be an unrelated public Funnel. Never
    // hardcoded or guessed. LAPLINK_TAILSCALE_PROGRAM is the injectable seam.
    const port = Number(process.env.LAPLINK_PORT) || 4319;
    const tailscaleProgram = process.env.LAPLINK_TAILSCALE_PROGRAM !== undefined
      ? (process.env.LAPLINK_TAILSCALE_PROGRAM || null)
      : resolveProgram("tailscale");
    const appUrl = serveAppUrl(tailscaleProgram, port);
    const payload: Record<string, unknown> = { session_id: sessionId, secret, address: "127.0.0.1", port };
    if (appUrl) payload.app_url = appUrl;
    const payloadJson = JSON.stringify(payload);
    console.log(`session_id: ${sessionId}`);
    console.log(`code: ${code}`);
    console.log(`secret: ${secret}`);
    if (appUrl) console.log(`app_url: ${appUrl}`);
    else console.error("hint: Tailscale Serve is needed for remote pairing (serve the local agent over HTTPS with tailscale serve)");
    console.log(`qr_payload: ${payloadJson}`);
    // Scannable terminal QR for the exact qr_payload string above.
    try {
      const qr = await QRCode.toString(payloadJson, { type: "terminal", small: true, margin: 1 });
      console.log("");
      console.log(qr);
    } catch {
      console.error("warning: terminal QR rendering failed; use qr_payload above");
    }
  }

  else if (group === "devices" && command === "list") {
    console.log(JSON.stringify({ devices: store.listDevices().map((d) => ({ id: d.id, name: d.name, state: d.state, scopes: parseScopes(d.scopes), created_at: d.created_at })) }));
  }

  else if (group === "devices" && command === "confirm") {
    const id = positional[2];
    const device = id ? store.getDevice(id) : undefined;
    if (!device) die("not_found", "device does not exist");
    const flags = ["--read", "--write", "--control"].filter((f) => has(f)).map((f) => f.slice(2));
    const scopes = flags.length && !has("--read") ? flags : flags.length ? flags : ["read"];
    failClosed({ device_id: id!, path: id!, action: "confirm", bytes: 0, result: "ok", created_at: now() }, () => store.confirmDevice(id!, scopes));
    console.log(JSON.stringify({ id, state: "enabled", scopes }));
  }

  else if (group === "devices" && command === "revoke") {
    const id = positional[2];
    if (!id || !store.getDevice(id)) die("not_found", "device does not exist");
    failClosed({ device_id: id, path: id, action: "revoke", bytes: 0, result: "ok", created_at: now() }, () => store.revokeDevice(id));
    console.log(JSON.stringify({ id, revoked: true }));
  }

  else if (group === "devices" && command === "rotate") {
    const id = positional[2];
    if (!id || !store.getDevice(id)) die("not_found", "device does not exist");
    const token = mintToken();
    failClosed({ device_id: id, path: id, action: "rotate", bytes: 0, result: "ok", created_at: now() }, () => store.rotateDevice(id, token));
    console.log(JSON.stringify({ id, token }));
  }

  else if (group === "power" && (command === "enable" || command === "disable")) {
    const powerEnabled = command === "enable";
    failClosed(
      { device_id: null, path: "power", action: powerEnabled ? "power_enable" : "power_disable", bytes: 0, result: "ok", created_at: now() },
      () => saveConfig({ ...config, power_enabled: powerEnabled }, configPath),
    );
    console.log(JSON.stringify({ power_enabled: powerEnabled }));
  }

  else if (group === "power" && command === "status") {
    console.log(JSON.stringify({ power_enabled: config.power_enabled }));
  }

  else if (group === "trash" && command === "list") {
    console.log(JSON.stringify({ entries: store.listTrash() }));
  }

  else if (group === "trash" && command === "purge") {
    for (const entry of store.listTrash()) {
      if (existsSync(entry.trash_path)) rmSync(entry.trash_path, { recursive: true, force: true });
    }
    store.clearTrash();
    console.log(JSON.stringify({ purged: true }));
  }

  else if (group === "sftp" && command === "sync") {
    // Local terminal only. No bind, no network call, no sidecar binary needed.
    const paths = sftpPaths(config, configDir);
    // Refuse a bad root map with the same named error agent startup uses,
    // before any audit row or generated file is touched.
    try { resolveRoots(config); }
    catch (error) {
      if (error instanceof ConfigError) die(error.code, error.message);
      throw error;
    }
    let result!: SyncResult;
    failClosed({ device_id: null, path: paths.configPath, action: "sftp_sync", bytes: 0, result: "ok", created_at: now() }, () => {
      result = syncSidecar(config, store, paths);
    });
    console.log(JSON.stringify(result));
    if (!result.changed) console.error("sftp sync: sidecar config unchanged; hand edits are always overwritten");
  }

  else if (group === "sftp" && command === "key" && positional[2] === "show") {
    const paths = sftpPaths(config, configDir);
    let keypair!: ReturnType<typeof ensureKeypair>;
    try { keypair = ensureKeypair(paths.keyDir, store); }
    catch (error) {
      const code = error instanceof SftpError ? error.code : "sftp_error";
      die(code, error instanceof Error ? error.message : String(error));
    }
    console.log(SFTP_KEY_WARNING);
    console.log(readFileSync(keypair.privateKeyPath, "utf8"));
  }

  else if (group === "sftp" && command === "key" && positional[2] === "rotate") {
    const paths = sftpPaths(config, configDir);
    let keypair!: ReturnType<typeof rotateKeypair>;
    failClosed({ device_id: null, path: paths.keyDir, action: "sftp_key_rotate", bytes: 0, result: "ok", created_at: now() }, () => {
      keypair = rotateKeypair(paths.keyDir, store);
    });
    console.log(JSON.stringify({
      rotated: true,
      public_key: keypair.publicKey,
      note: "the old private key stops working after the next sftp sync",
    }));
  }


  else if (group === "doctor") {
    // Local health checks only. Reasons name paths, ids and programs, never
    // a token, pairing secret or key. Exit 0 unless a check is FAIL.
    const rows: Array<{ name: string; status: "PASS" | "WARN" | "FAIL"; reason: string }> = [];
    const add = (name: string, status: "PASS" | "WARN" | "FAIL", reason: string) => rows.push({ name, status, reason });
    const named = (error: unknown) => {
      const code = (error as { code?: unknown })?.code;
      const message = error instanceof Error ? error.message : String(error);
      return typeof code === "string" && code ? `${code}: ${message}` : message;
    };

    let configUsable = true;
    if (!existsSync(configPath)) {
      configUsable = false;
      add("config", "WARN", "config_missing: no config file; documented defaults in use");
    } else {
      try {
        JSON.parse(readFileSync(configPath, "utf8"));
        add("config", "PASS", "valid");
      } catch (error) {
        configUsable = false;
        add("config", "FAIL", `config_invalid: ${named(error)}`);
      }
    }

    // With no usable config the db check must not open a store: the
    // forgiving loader would otherwise probe-write a default
    // ./laplink.db into the caller's working directory.
    let doctorStore: AgentStore | null = null;
    if (!configUsable) {
      add("db", "WARN", "skipped: config missing or invalid");
    } else {
      try {
        doctorStore = new AgentStore(config.db_path);
        doctorStore.setMeta("doctor.probe", "1");
        doctorStore.db.query("DELETE FROM meta WHERE key = ?").run("doctor.probe");
        add("db", "PASS", "writable");
      } catch (error) {
        add("db", "FAIL", `db_unwritable: ${named(error)}`);
      }
    }

    const port = Number(process.env.LAPLINK_PORT) || 4319;
    try {
      Bun.listen({
        hostname: "127.0.0.1",
        port,
        socket: { data() {}, open() {}, close() {} },
      }).stop();
      add("port", "PASS", `127.0.0.1:${port} bindable`);
    } catch {
      add("port", "WARN", `127.0.0.1:${port} in use or not bindable (agent may be running)`);
    }

    if (!configUsable) {
      add("roots", "WARN", "skipped: config missing or invalid");
    } else {
      try {
        const resolved = resolveRoots(config);
        if (resolved.size === 0) add("roots", "WARN", "no_roots_configured: file routes refuse until a root is added");
        else {
          const missing = [...resolved.values()].filter((root) => !existsSync(root.path)).map((root) => root.id);
          if (missing.length) add("roots", "FAIL", `roots_missing: ${missing.join(",")}`);
          else add("roots", "PASS", `${resolved.size} root(s) exist`);
        }
      } catch (error) {
        add("roots", "FAIL", named(error));
      }
    }

    const speedtestProgram = config.speedtest_program || resolveProgram("speedtest");
    if (speedtestProgram && resolveProgram(speedtestProgram)) add("speedtest", "PASS", `found ${speedtestProgram}`);
    else add("speedtest", "WARN", "speedtest_unavailable: no speed test program found");

    if (!configUsable) add("sftp", "WARN", "skipped: config missing or invalid");
    else if (!doctorStore) add("sftp", "WARN", "db_unavailable: cannot read sync state");
    else {
      try {
        const state = sftpState(config, doctorStore);
        if (state === "synced") add("sftp", "PASS", "synced");
        else if (state === "drifted") add("sftp", "WARN", "sftp_roots_drifted: run laplink admin sftp sync");
        else if (sftpSettings(config).enabled) add("sftp", "WARN", "not_configured: run laplink admin sftp sync");
        else add("sftp", "PASS", "disabled");
      } catch (error) {
        add("sftp", "WARN", `unknown: ${named(error)}`);
      }
    }

    if (resolveProgram("tailscale")) add("tailscale", "PASS", "found tailscale");
    else add("tailscale", "WARN", "tailscale_absent: host hint unavailable");

    try { doctorStore?.close(); } catch { /* already closed */ }
    for (const row of rows) console.log(`${row.status} ${row.name}: ${row.reason}`);
    if (rows.some((row) => row.status === "FAIL")) process.exit(1);
  }

  else { console.error(USAGE); process.exit(2); }
} finally {
  if (!isDoctor) store.close();
}