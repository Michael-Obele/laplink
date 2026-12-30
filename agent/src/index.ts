import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Server, ServerWebSocket } from "bun";
import { loadConfig, resolveRoots, type AgentConfig } from "./config.ts";
import { SampleAssembler, type Sample } from "./sample.ts";
import { AgentStore, mintToken, randomId, sha256Hex, parseScopes, type DeviceRow } from "./store.ts";
import { authorizeToken, type AuthorizeResult } from "./auth.ts";
import { handleFiles } from "./files.ts";
import { TerminalHub, type TerminalSocket, type TerminalWsData } from "./terminal.ts";
import { needsConfirm, POWER_ACTIONS, resolvePowerCommand, type PowerAction } from "./power.ts";
import { SpeedtestRunner } from "./speedtest.ts";
import { resolveProgram } from "./programs.ts";
import { HostHintResolver, rootsFingerprint, sftpSettings, sftpState } from "./sftp.ts";
import { within } from "./pathjail.ts";

export type { AuthorizeResult };

let activeStore: AgentStore | null = null;

// Task 2 seam, now backed by the device table. Every protected route uses it.
export function authorize(token?: string | null, requiredScope?: string): AuthorizeResult {
  return authorizeToken(activeStore, token, requiredScope);
}

export interface InhibitorState { enabled: boolean; active: boolean; reason?: string }

export interface StartOptions {
  port?: number;
  config?: AgentConfig;
  tickSeconds?: number;
  dbPath?: string;
  now?: () => number;
  auditFailure?: boolean;
  auditSink?: (row: import("./store.ts").AuditRow) => void;
  pairRateLimit?: number;
  pairRateWindowMs?: number;
  commitRename?: (from: string, to: string) => void;
  freeBytes?: (path: string) => number;
  speedtestProgram?: string;
  lockSession?: boolean;
  terminalRingBytes?: number;
  terminalSessionFailure?: boolean;
  speedtestFinishAuditFailure?: boolean;
  speedtestTimeoutMs?: number;
  tailscaleProgram?: string | null;
  inhibitorProgram?: string;
  staticDir?: string;
}

type WsData = TerminalWsData;

const checkoutStaticDir = fileURLToPath(new URL("../static", import.meta.url));

// Static resolution (first candidate whose directory contains index.html
// wins): explicit StartOptions.staticDir for tests, then
// LAPLINK_STATIC_DIR, then static beside the executable, then static
// beside the executable's directory (the ~/.local/static install
// layout for a binary in ~/.local/bin), then the checkout layout
// relative to this entry. In a source run process.execPath is the bun
// binary, so those first candidates normally have no index.html and
// fall through to the checkout directory. No candidate with an
// index.html keeps the last (checkout) path so serving returns the
// existing visible 503 shell_missing; /status is unaffected.
function hasIndexHtml(dir: string): boolean {
  try { return statSync(join(dir, "index.html")).isFile(); } catch { return false; }
}
function resolveStaticDir(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const candidates = [
    ...(process.env.LAPLINK_STATIC_DIR ? [resolve(process.env.LAPLINK_STATIC_DIR)] : []),
    resolve(join(dirname(process.execPath), "static")),
    resolve(join(dirname(process.execPath), "..", "static")),
    resolve(checkoutStaticDir),
  ];
  for (const dir of candidates) if (hasIndexHtml(dir)) return dir;
  return candidates[candidates.length - 1]!;
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

const API_PREFIXES = new Set(["status", "files", "devices", "ws", "power", "speedtest", "audit"]);

// The Capacitor Android WebView defaults to androidScheme="https" with
// hostname="localhost", so its bundled UI loads from https://localhost
// (http://localhost for custom HTTP schemes, capacitor://localhost on iOS)
// while calling the agent on 127.0.0.1:4319 or https://<tailnet>:443.
// CORS is limited to those WebView origins.
const CORS_ALLOWED_ORIGINS = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);
const CORS_ALLOW_METHODS = "GET, POST, PUT, OPTIONS";
const CORS_PREFLIGHT_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "600",
};
function allowedCorsOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  return origin && CORS_ALLOWED_ORIGINS.has(origin) ? origin : null;
}
function withCors(response: Response, request: Request): Response {
  if (response.status === 101) return response; // WebSocket upgrades are not governed by CORS.
  const headers = new Headers(response.headers);
  headers.set("Vary", "Origin");
  const origin = allowedCorsOrigin(request);
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
function fail(code: string, status: number, message: string, headers: Record<string, string> = {}): Response {
  return json({ error: code, message }, status, headers);
}
function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  return header.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
}
async function bodyObject(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    if (typeof value !== "object" || value === null) throw new Error("not an object");
    return value as Record<string, unknown>;
  } catch { throw new Error("bad_json"); }
}
function str(value: unknown): string | null { return typeof value === "string" ? value : null; }
function safeDevice(device: DeviceRow): Record<string, unknown> {
  return { id: device.id, name: device.name, state: device.state, scopes: parseScopes(device.scopes), created_at: device.created_at, last_seen_at: device.last_seen_at, revoked_at: device.revoked_at };
}

function serveStaticFile(absPath: string, segments: string[]): Response {
  const ext = extname(absPath).toLowerCase();
  const name = segments[segments.length - 1] ?? "";
  const cache = segments[0] === "_app" && segments[1] === "immutable"
    ? "public, max-age=31536000, immutable"
    : ext === ".html" || name === "sw.js"
      ? "no-cache"
      : "public, max-age=3600";
  try {
    return new Response(readFileSync(absPath), { headers: { "content-type": STATIC_MIME[ext] ?? "application/octet-stream", "cache-control": cache } });
  } catch { return fail("not_found", 404, "no such route"); }
}

export function startAgent(options: StartOptions = {}) {
  const config = options.config ?? loadConfig();
  const staticRoot = resolveStaticDir(options.staticDir);
  // Startup refuses invalid roots before any socket is bound.
  const roots = resolveRoots(config);
  const store = new AgentStore(options.dbPath ?? config.db_path, {
    now: options.now, auditFailure: options.auditFailure, auditSink: options.auditSink,
    terminalSessionFailure: options.terminalSessionFailure,
  });
  activeStore = store;
  const now = store.now;
  const envTick = Number(process.env.LAPLINK_TICK_SECONDS);
  const tickSeconds = options.tickSeconds ?? (Number.isFinite(envTick) && envTick > 0 ? envTick : config.metrics_tick_seconds);
  const assembler = new SampleAssembler({ tickSeconds, capacity: config.metrics_ring_samples });
  assembler.tick(now());

  const hub = new TerminalHub({
    store, maxSessions: config.terminal_max_sessions, idleMs: config.terminal_idle_seconds * 1000, now,
    ringBytes: options.terminalRingBytes,
  });
  const sweepTimer = setInterval(() => hub.sweep(), 1000);
  const clients = new Set<ServerWebSocket<WsData>>();
  // Revocation ends a live metrics stream within one tick. Token rotation
  // does not: it only refuses new authentications (see terminal.ts).
  function metricsClientValid(ws: ServerWebSocket<WsData>): boolean {
    if (!ws.data.deviceId) return false;
    const device = store.getDevice(ws.data.deviceId);
    return !!device && device.state === "enabled";
  }
  function broadcast(frame: Record<string, unknown>): void {
    const payload = JSON.stringify(frame);
    for (const ws of clients) {
      if (ws.data.kind !== "metrics" || !ws.data.authenticated || ws.readyState !== 1) continue;
      if (!metricsClientValid(ws)) { try { ws.close(4401, "revoked"); } catch { /* already closed */ } continue; }
      try { ws.send(payload); } catch { /* socket died */ }
    }
  }
  const hintResolver = new HostHintResolver(
    options.tailscaleProgram !== undefined ? options.tailscaleProgram : resolveProgram("tailscale"),
  );
  const program = options.speedtestProgram !== undefined ? (options.speedtestProgram || null)
    : (config.speedtest_program || resolveProgram("speedtest"));
  const speedtest = new SpeedtestRunner({
    store, now, program, broadcast, finishAuditFailure: options.speedtestFinishAuditFailure,
    timeoutMs: options.speedtestTimeoutMs,
  });

  const inhibitor: InhibitorState = { enabled: config.inhibit_sleep, active: false, reason: config.inhibit_sleep ? undefined : "disabled_by_config" };
  let inhibitorProc: ReturnType<typeof Bun.spawn> | null = null;
  if (config.inhibit_sleep) {
    // Fail-closed like every other action: the audit row for inhibitor_on
    // lands before the spawn, and a failed insert means no inhibitor at
    // all (the agent itself keeps running and reports the reason).
    let inhibitorAuditOk = true;
    try {
      store.auditMutation(
        { device_id: null, path: "", action: "inhibitor_on", bytes: 0, result: "ok", created_at: now() },
        () => {},
      );
    } catch { inhibitorAuditOk = false; }
    if (!inhibitorAuditOk) {
      inhibitor.reason = "audit_unavailable";
    } else try {
      inhibitorProc = Bun.spawn([options.inhibitorProgram ?? "systemd-inhibit", "--what=idle:sleep", "--mode=block", "sleep", "infinity"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      inhibitor.active = true;
      void inhibitorProc.exited.then((code) => { inhibitor.active = false; inhibitor.reason = `inhibitor_exited_${code}`; });
    } catch { inhibitor.active = false; inhibitor.reason = "inhibitor_spawn_failed"; }
  }

  const tickTimer = setInterval(() => {
    const sample = assembler.tick();
    for (const ws of clients) {
      if (ws.data.kind !== "metrics" || !ws.data.authenticated) continue;
      if (!metricsClientValid(ws)) { try { ws.close(4401, "revoked"); } catch { /* already closed */ } continue; }
      try { ws.send(JSON.stringify(sample)); } catch { /* socket died */ }
    }
  }, tickSeconds * 1000);
  const pingTimer = setInterval(() => {
    for (const ws of clients) {
      if (ws.readyState === 1) { try { ws.ping(); } catch { /* socket died */ } }
    }
  }, 20_000);

  function trustedSecret(row: { secret_hash: string }, secret: string | null): boolean {
    return !!secret && sha256Hex(secret) === row.secret_hash;
  }
  function pairingGuard(sessionId: string | null, secret: string | null): { error?: Response; row?: ReturnType<AgentStore["getPairing"]> } {
    if (!sessionId) return { error: fail("bad_request", 400, "session_id is required.") };
    const row = store.getPairing(sessionId);
    if (!row || !trustedSecret(row, secret)) return { error: fail("unauthenticated", 401, "Unknown session or wrong pairing secret.") };
    // TTL only governs the pre-mint code window. Once a token is minted the
    // device is pending until the owner confirms it at the PC terminal.
    const preMint = row.state === "created" || row.state === "started";
    if (row.state === "dead" || (preMint && now() > row.expires_at)) {
      if (row.state !== "dead") store.setPairing(sessionId, { state: "dead" });
      return { error: fail("pairing_expired", 410, "Pairing session is expired or dead.") };
    }
    return { row };
  }
  function auditPair(action: string, path: string, result: string, deviceId: string | null = null): void {
    try { store.insertAudit({ device_id: deviceId, path, action, bytes: 0, result, created_at: now() }); } catch { /* best effort */ }
  }
  const pairLimit = options.pairRateLimit ?? 20;
  const pairWindowMs = options.pairRateWindowMs ?? 300_000;
  const pairAttempts = new Map<string, number[]>();
  function rateAllowed(source: string): boolean {
    const cutoff = now() - pairWindowMs;
    const times = (pairAttempts.get(source) ?? []).filter((t) => t > cutoff);
    if (times.length >= pairLimit) { pairAttempts.set(source, times); return false; }
    times.push(now());
    pairAttempts.set(source, times);
    return true;
  }

  async function pairingStart(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try { body = await bodyObject(request); } catch { return fail("bad_request", 400, "Malformed JSON body."); }
    const sessionId = str(body.session_id);
    const secret = str(body.secret);
    const guard = pairingGuard(sessionId, secret);
    if (guard.error || !guard.row) return guard.error!;
    if (guard.row.state !== "created" && guard.row.state !== "started") return fail("pairing_expired", 410, "Pairing session is already used or dead.");
    try {
      store.auditMutation(
        { device_id: null, path: sessionId!, action: "pair_start", bytes: 0, result: "ok", created_at: now() },
        () => store.setPairing(sessionId!, { state: "started" }),
      );
    } catch { return fail("audit_unavailable", 503, "Audit insert failed; mutation was refused before it happened."); }
    return json({ session_id: sessionId, state: "started" });
  }

  async function pairingSubmit(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try { body = await bodyObject(request); } catch { return fail("bad_request", 400, "Malformed JSON body."); }
    const sessionId = str(body.session_id);
    const secret = str(body.secret);
    const code = str(body.code);
    const guard = pairingGuard(sessionId, secret);
    if (guard.error || !guard.row) return guard.error!;
    const row = guard.row;
    if (row.state !== "started") return fail("pairing_expired", 410, "Pairing session is already used or dead.");
    if (sha256Hex(code ?? "") === row.code_hash) {
      const deviceId = "dev_" + randomId();
      const token = mintToken();
      try {
        store.auditMutation({ device_id: null, path: sessionId!, action: "pair_submit", bytes: 0, result: "ok", created_at: now() }, () => {
          store.createDevice(deviceId, str(body.name) ?? "device", token, "");
          store.setPairing(sessionId!, { state: "pending", device_id: deviceId, used_at: now() });
        });
      } catch { return fail("audit_unavailable", 503, "Audit insert failed; mutation was refused before it happened."); }
      return json({ state: "pending", device_id: deviceId, token });
    }
    const attempts = row.attempts + 1;
    if (attempts >= 5) {
      store.setPairing(sessionId!, { state: "dead", attempts });
      auditPair("pair_submit", sessionId!, "pairing_expired");
      return fail("pairing_expired", 410, "Fifth wrong code killed the pairing session.");
    }
    store.setPairing(sessionId!, { attempts });
    auditPair("pair_submit", sessionId!, "bad_request");
    return fail("bad_request", 400, `Wrong code; ${5 - attempts} attempt(s) remain.`);
  }

  function pairingPoll(sessionId: string, request: Request): Response {
    const secret = new URL(request.url).searchParams.get("secret") ?? request.headers.get("x-pairing-secret");
    if (!secret) return fail("bad_request", 400, "pairing secret is required.");
    const row = store.getPairing(sessionId);
    if (!row || !trustedSecret(row, secret)) return fail("unauthenticated", 401, "Unknown session or wrong pairing secret.");
    let state: string;
    if (row.state === "dead") state = "dead";
    else if (row.device_id) {
      const device = store.getDevice(row.device_id);
      state = device?.state === "enabled" ? "enabled" : "pending";
    } else if (now() > row.expires_at) {
      store.setPairing(sessionId, { state: "dead" });
      state = "dead";
    } else {
      // "created" is internal; the controller never sees it.
      state = "started";
    }
    const body: Record<string, unknown> = { state };
    if (row.device_id) {
      const device = store.getDevice(row.device_id);
      if (device) { body.device_id = device.id; body.scopes = parseScopes(device.scopes); }
    }
    auditPair("pair_poll", sessionId, "ok");
    return json(body);
  }

  function requireScope(request: Request, scope: string): { device?: DeviceRow; error?: Response } {
    const auth = authorize(bearer(request), scope);
    if (!auth.ok) return { error: fail(auth.reason ?? "unauthenticated", auth.status ?? 401, auth.message ?? "refused") };
    return { device: auth.device };
  }

  function serveStatic(request: Request, url: URL): Response | null {
    if (request.method !== "GET") return null;
    let decoded: string;
    try { decoded = decodeURIComponent(url.pathname); } catch { return fail("bad_request", 400, "Malformed path."); }
    if (decoded.includes("\\") || decoded.includes("\0")) return fail("path_outside_root", 403, "Path escapes the static directory.");
    const segments = decoded.split("/").filter((s) => s !== "" && s !== ".");
    if (segments.includes("..")) return fail("path_outside_root", 403, "Path escapes the static directory.");
    if (segments[0] && API_PREFIXES.has(segments[0])) return null;
    const rootAbs = existsSync(staticRoot) ? realpathSync(staticRoot) : resolve(staticRoot);
    function fileResponse(absPath: string, cacheSegments: string[]): Response | null {
      let canon: string;
      try { canon = realpathSync(absPath); } catch { return null; }
      if (!within(rootAbs, canon)) return fail("path_outside_root", 403, "Path escapes the static directory.");
      try { if (!statSync(canon).isFile()) return null; } catch { return null; }
      return serveStaticFile(canon, cacheSegments);
    }
    if (segments.length === 0) {
      return fileResponse(join(rootAbs, "index.html"), ["index.html"])
        ?? fail("shell_missing", 503, "Static shell is missing; copy the controller build into agent/static.");
    }
    const target = join(rootAbs, ...segments);
    if (!within(rootAbs, target)) return fail("path_outside_root", 403, "Path escapes the static directory.");
    if (existsSync(target)) {
      let canon: string;
      try { canon = realpathSync(target); } catch { return fail("not_found", 404, "no such route"); }
      if (!within(rootAbs, canon)) return fail("path_outside_root", 403, "Path escapes the static directory.");
      let isDir = false;
      try { isDir = statSync(canon).isDirectory(); } catch { return fail("not_found", 404, "no such route"); }
      if (isDir) {
        return fileResponse(join(canon, "index.html"), [...segments, "index.html"])
          ?? fail("not_found", 404, "no such route");
      }
      return fileResponse(canon, segments) ?? fail("not_found", 404, "no such route");
    }
    const last = segments[segments.length - 1] ?? "";
    if (last.includes(".")) return null;
    const accept = request.headers.get("accept") ?? "";
    if (accept && !accept.includes("text/html") && !accept.includes("*/*")) return null;
    const candidate = fileResponse(target + ".html", [...segments, last + ".html"]);
    if (candidate) return candidate;
    return fileResponse(join(rootAbs, "index.html"), ["index.html"])
      ?? fail("shell_missing", 503, "Static shell is missing; copy the controller build into agent/static.");
  }

  async function route(request: Request, serve: Server<WsData>): Promise<Response> {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;
      if (method === "POST" && (path === "/devices/pair/start" || path === "/devices/pair/submit")) {
        const source = serve.requestIP(request)?.address ?? "unknown";
        if (!rateAllowed(source)) return fail("rate_limited", 429, "Too many pairing attempts; wait for the window to pass.", { "retry-after": String(Math.ceil(pairWindowMs / 1000)) });
        return path === "/devices/pair/start" ? pairingStart(request) : pairingSubmit(request);
      }
      const poll = path.match(/^\/devices\/pair\/([^/]+)$/);
      if (method === "GET" && poll) return pairingPoll(decodeURIComponent(poll[1]), request);

      if (path === "/ws/metrics" || path === "/ws/terminal") {
        const kind = path === "/ws/metrics" ? "metrics" : "terminal";
        if (serve.upgrade(request, { data: { kind, authenticated: false } })) return new Response(null, { status: 101 });
        return fail("upgrade_failed", 400, "websocket upgrade failed");
      }

      const powerMatch = path.match(/^\/power\/(sleep|lock|reboot|shutdown)$/);
      if (method === "POST" && powerMatch && POWER_ACTIONS.includes(powerMatch[1] as PowerAction)) {
        const action = powerMatch[1] as PowerAction;
        const auth = requireScope(request, "control");
        if (auth.error) return auth.error;
        if (needsConfirm(action)) {
          let body: Record<string, unknown>;
          try { body = await bodyObject(request); } catch { return fail("confirm_required", 400, "Type the word confirm to run this action."); }
          if (body.confirm !== "confirm") return fail("confirm_required", 400, "Type the word confirm to run this action.");
        }
        const { command, unavailable } = resolvePowerCommand(action, options.lockSession);
        if (unavailable) return fail(unavailable, 503, `Power action ${action} is unavailable on this machine.`);
        const dryRun = !config.power_enabled;
        try {
          store.auditMutation({
            device_id: auth.device!.id, path: action, action: `power_${action}`,
            bytes: 0, result: dryRun ? "dry_run" : "ok", created_at: now(),
          }, () => {});
        } catch { return fail("audit_unavailable", 503, "Audit insert failed; nothing was spawned."); }
        if (dryRun) return json({ action, command, spawned: false, dry_run: true });
        if (action === "reboot" || action === "shutdown") speedtest.cancel("power_action");
        try {
          Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
        } catch {
          return fail("power_spawn_failed", 500, "The power command could not be started.");
        }
        return json({ action, command, spawned: true }, 202);
      }

      if (method === "POST" && path === "/speedtest") {
        const auth = requireScope(request, "control");
        if (auth.error) return auth.error;
        const result = speedtest.start(auth.device!.id);
        return json(result.body, result.status);
      }
      if (method === "GET" && path === "/speedtest") {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        const row = store.latestSpeedtestResult();
        if (!row) return fail("speedtest_no_result", 404, "No speed test has completed yet.");
        return json(row);
      }
      if (method === "GET" && path === "/status") {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        const sample: Sample = assembler.latest() ?? assembler.tick();
        const sftp = sftpSettings(config);
        const hint = hintResolver.resolve();
        const sftpBlock = {
          enabled: sftp.enabled,
          state: sftpState(config, store),
          port: sftp.port,
          user: sftp.user,
          sidecar: sftp.sidecar,
          fingerprint: rootsFingerprint(config),
          host_hint: hint.host,
          ...(hint.reason ? { host_hint_reason: hint.reason } : {}),
        };
        // The agent block carries it for settings data; the top level keeps
        // the one-shot snapshot shape flat for clients that read it directly.
        return json({ ...sample, agent: { ...sample.agent, inhibitor, sftp: sftpBlock }, sftp: sftpBlock });
      }

      if (path.startsWith("/files")) {
        const scope = path.startsWith("/files/uploads") ? "write" : method === "GET" ? "read" : "write";
        const auth = requireScope(request, scope);
        if (auth.error) return auth.error;
        return handleFiles(request, path, { store, roots, now, freeBytes: options.freeBytes, commitRename: options.commitRename }, auth.device!);
      }

      if (method === "GET" && path === "/devices") {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        return json({ devices: store.listDevices().map(safeDevice) });
      }
      const rotate = path.match(/^\/devices\/([^/]+)\/rotate$/);
      if (method === "POST" && rotate) {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        const id = decodeURIComponent(rotate[1]);
        if (auth.device!.id !== id) return fail("insufficient_scope", 403, "A device may rotate only itself.");
        if (!store.getDevice(id)) return fail("not_found", 404, "Device does not exist.");
        const token = mintToken();
        try {
          store.auditMutation({ device_id: id, path: id, action: "rotate", bytes: 0, result: "ok", created_at: now() }, () => store.rotateDevice(id, token));
        } catch { return fail("audit_unavailable", 503, "Audit insert failed; mutation was refused before it happened."); }
        return json({ id, token });
      }
      const revoke = path.match(/^\/devices\/([^/]+)\/revoke$/);
      if (method === "POST" && revoke) {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        const id = decodeURIComponent(revoke[1]);
        const isControl = parseScopes(auth.device!.scopes).includes("control");
        if (!isControl && auth.device!.id !== id) return fail("insufficient_scope", 403, "A read-scoped device may revoke only itself.");
        if (!store.getDevice(id)) return fail("not_found", 404, "Device does not exist.");
        try {
          store.auditMutation({ device_id: id, path: id, action: "revoke", bytes: 0, result: "ok", created_at: now() }, () => store.revokeDevice(id));
        } catch { return fail("audit_unavailable", 503, "Audit insert failed; mutation was refused before it happened."); }
        return json({ id, revoked: true });
      }

      if (method === "GET" && path === "/audit/export") {
        const auth = requireScope(request, "read");
        if (auth.error) return auth.error;
        const { rows, total } = store.exportAudit();
        try { store.insertAudit({ device_id: auth.device!.id, path: "", action: "export", bytes: total, result: "ok", created_at: now() }); } catch { /* best effort */ }
        const ndjson = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
        return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson", "x-total-count": String(total), "x-homelink-audit-total": String(total) } });
      }

      if (method === "GET") {
        const staticResponse = serveStatic(request, url);
        if (staticResponse) return staticResponse;
      }

      return fail("not_found", 404, "no such route");
  }

  const server = Bun.serve<WsData>({
    hostname: "127.0.0.1",
    port: options.port ?? (Number(process.env.LAPLINK_PORT) || 4319),
    idleTimeout: 0,
    websocket: {
      perMessageDeflate: false,
      open(ws) {
        clients.add(ws);
        ws.data.authTimer = setTimeout(() => { if (!ws.data.authenticated) ws.close(4401, "auth_timeout"); }, 5000);
      },
      message(ws, message) {
        if (ws.data.kind === "terminal") {
          hub.handleRaw(ws as TerminalSocket, message as string | Uint8Array);
          return;
        }
        if (ws.data.authenticated) return;
        let frame: unknown;
        try { frame = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)); }
        catch { ws.close(4401, "bad_auth_frame"); return; }
        if (typeof frame !== "object" || frame === null) { ws.close(4401, "bad_auth_frame"); return; }
        const authFrame = frame as { type?: unknown; token?: unknown };
        if (authFrame.type !== "auth" || typeof authFrame.token !== "string") { ws.close(4401, "bad_auth_frame"); return; }
        const auth = authorize(authFrame.token, "read");
        if (!auth.ok) { ws.close(4401, auth.reason ?? "unauthenticated"); return; }
        ws.data.authenticated = true;
        ws.data.deviceId = auth.device!.id;
        ws.data.tokenHash = sha256Hex(authFrame.token);
        if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
        for (const sample of assembler.all()) ws.send(JSON.stringify(sample));
      },
      close(ws) {
        clients.delete(ws);
        if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
        if (ws.data.kind === "terminal") hub.detach(ws as TerminalSocket);
      },
    },
    async fetch(request, serve) {
      const origin = allowedCorsOrigin(request);
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: origin
            ? { Vary: "Origin", "Access-Control-Allow-Origin": origin, ...CORS_PREFLIGHT_HEADERS }
            : { Vary: "Origin" },
        });
      }
      return withCors(await route(request, serve), request);
    },
  });

  let stopped = false;
  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(tickTimer);
    clearInterval(pingTimer);
    clearInterval(sweepTimer);
    broadcast({ type: "event", event: "agent_restarting" });
    speedtest.cancel("agent_shutdown");
    hub.closeAll("agent_shutdown");
    for (const ws of clients) {
      if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
      try { ws.close(1001, "agent_shutdown"); } catch { /* already closed */ }
    }
    if (inhibitorProc) {
      const proc = inhibitorProc;
      inhibitorProc = null;
      try { proc.kill(); } catch { /* already gone */ }
      // Best effort only: shutdown cannot fail-closed, and the inhibitor
      // is already stopped if this audit insert fails.
      try {
        store.insertAudit({ device_id: null, path: "", action: "inhibitor_off", bytes: 0, result: "ok", created_at: now() });
      } catch { /* documented best effort */ }
    }
    inhibitor.active = false;
    server.stop(true);
    store.close();
    if (activeStore === store) activeStore = null;
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  return { server, assembler, inhibitor, store, roots, hub, speedtest, broadcast, stop };
}

if (import.meta.main) startAgent();