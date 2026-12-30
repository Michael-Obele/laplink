import type { ServerWebSocket } from "bun";
import { authorizeToken } from "./auth.ts";
import { resolveLoginShell } from "./programs.ts";
import { AuditUnavailable, randomId, sha256Hex, type AgentStore } from "./store.ts";

export interface TerminalWsData {
  kind: "metrics" | "terminal";
  authenticated: boolean;
  authTimer?: ReturnType<typeof setTimeout>;
  sessionId?: string;
  deviceId?: string;
  tokenHash?: string;
}
export type TerminalSocket = ServerWebSocket<TerminalWsData>;

const RING_BYTES = 256 * 1024;
const REATTACH_MS = 120_000;

type OutFrame = { type: "gap"; dropped_bytes: number } | { type: "output"; data: string };

// Memory only. A gap marker stands in for bytes dropped on wrap.
class OutputRing {
  private chunks: Uint8Array[] = [];
  private bytes = 0;
  dropped = 0;
  constructor(private readonly capacity = RING_BYTES) {}

  push(data: Uint8Array): number {
    let newlyDropped = 0;
    let rest = data;
    if (rest.byteLength > this.capacity) {
      const cut = rest.byteLength - this.capacity;
      rest = rest.subarray(cut);
      this.dropped += cut;
      newlyDropped += cut;
    }
    while (this.bytes + rest.byteLength > this.capacity) {
      const oldest = this.chunks.shift()!;
      this.bytes -= oldest.byteLength;
      this.dropped += oldest.byteLength;
      newlyDropped += oldest.byteLength;
    }
    if (rest.byteLength > 0) {
      this.chunks.push(Uint8Array.from(rest));
      this.bytes += rest.byteLength;
    }
    return newlyDropped;
  }

  // Newest retained bytes only, used after a live gap frame.
  tail(): string {
    const total = this.chunks.reduce((n, chunk) => n + chunk.byteLength, 0);
    const joined = new Uint8Array(total);
    let at = 0;
    for (const chunk of this.chunks) { joined.set(chunk, at); at += chunk.byteLength; }
    return new TextDecoder().decode(joined);
  }

  frames(): OutFrame[] {
    const decoder = new TextDecoder();
    const result: OutFrame[] = [];
    if (this.dropped > 0) result.push({ type: "gap", dropped_bytes: this.dropped });
    for (const chunk of this.chunks) result.push({ type: "output", data: decoder.decode(chunk) });
    return result;
  }
}

interface Session {
  id: string;
  deviceId: string;
  tokenHash: string;
  socket: TerminalSocket | null;
  term: Bun.Terminal;
  proc: ReturnType<typeof Bun.spawn>;
  ring: OutputRing;
  cols: number;
  rows: number;
  startedAt: number;
  lastActivityAt: number;
  disconnectedAt: number | null;
  inputBytes: number;
  outputBytes: number;
  ended: boolean;
}

export interface TerminalHubOptions {
  store: AgentStore;
  maxSessions: number;
  idleMs: number;
  now: () => number;
  ringBytes?: number;
}

function dimension(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? Math.floor(value) : fallback;
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : fallback;
}

// Owns the session map, PTYs, rings and audit metadata. Never sees a password field.
export class TerminalHub {
  readonly sessions = new Map<string, Session>();
  constructor(private readonly opts: TerminalHubOptions) {}

  private now(): number { return this.opts.now(); }

  private send(ws: TerminalSocket, frame: Record<string, unknown>): void {
    if (ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(frame)); } catch { /* socket died */ }
  }
  private error(ws: TerminalSocket, code: string, message: string): void {
    this.send(ws, { type: "error", code, message });
  }

  handleRaw(ws: TerminalSocket, message: string | Uint8Array): void {
    let frame: unknown;
    try {
      frame = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      if (ws.data.authenticated) this.error(ws, "bad_frame", "Malformed frame.");
      else ws.close(4401, "bad_auth_frame");
      return;
    }
    if (typeof frame !== "object" || frame === null) {
      if (ws.data.authenticated) this.error(ws, "bad_frame", "Malformed frame.");
      else ws.close(4401, "bad_auth_frame");
      return;
    }
    const value = frame as Record<string, unknown>;
    if (!ws.data.authenticated) { this.authenticate(ws, value); return; }
    switch (value.type) {
      case "open": this.open(ws, value); break;
      case "input": this.input(ws, value); break;
      case "resize": this.resize(ws, value); break;
      case "close": this.endSession(ws); break;
      default: this.error(ws, "bad_frame", "Unknown frame type.");
    }
  }

  private authenticate(ws: TerminalSocket, frame: Record<string, unknown>): void {
    if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
    if (frame.type !== "auth" || typeof frame.token !== "string") { ws.close(4401, "bad_auth_frame"); return; }
    const token = frame.token;
    const auth = authorizeToken(this.opts.store, token, "control");
    if (!auth.ok) {
      if (auth.reason === "insufficient_scope") {
        this.error(ws, "control_required", "The control scope is required for a terminal.");
        ws.close(4403, "control_required");
      } else ws.close(4401, auth.reason ?? "unauthenticated");
      return;
    }
    ws.data.authenticated = true;
    ws.data.deviceId = auth.device!.id;
    ws.data.tokenHash = sha256Hex(token);
    const sessionId = typeof frame.session === "string" ? frame.session : null;
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    // Rotation does not strand a live session: the old token was already
    // refused by authorizeToken above, and a reattach with the new token
    // adopts it as the session token below.
    if (!session || session.deviceId !== auth.device!.id
      || session.disconnectedAt === null || this.now() - session.disconnectedAt > REATTACH_MS) {
      this.error(ws, "session_expired", "Session is unknown or past the 120 second reattach window.");
      ws.close(4403, "session_expired");
      return;
    }
    session.socket = ws;
    session.tokenHash = ws.data.tokenHash!;
    session.disconnectedAt = null;
    session.lastActivityAt = this.now();
    ws.data.sessionId = sessionId;
    this.send(ws, { type: "opened", session: sessionId, cols: session.cols, rows: session.rows });
    for (const out of session.ring.frames()) this.send(ws, out);
  }

  private open(ws: TerminalSocket, frame: Record<string, unknown>): void {
    if (ws.data.sessionId) { this.error(ws, "bad_frame", "A session is already attached."); return; }
    const already = [...this.sessions.values()].some((s) => s.deviceId === ws.data.deviceId);
    if (already || this.sessions.size >= this.opts.maxSessions) {
      this.error(ws, "terminal_limit", "The terminal session limit was reached.");
      return;
    }
    const cols = dimension(frame.cols, 80);
    const rows = dimension(frame.rows, 24);
    const { shell, home } = resolveLoginShell();
    const id = "sess_" + randomId();
    const startedAt = this.now();
    const session: Session = {
      id, deviceId: ws.data.deviceId!, tokenHash: ws.data.tokenHash!, socket: ws,
      term: undefined!, proc: undefined!, ring: new OutputRing(this.opts.ringBytes), cols, rows,
      startedAt, lastActivityAt: startedAt, disconnectedAt: null,
      inputBytes: 0, outputBytes: 0, ended: false,
    };
    let term: Bun.Terminal | null = null;
    let proc: ReturnType<typeof Bun.spawn> | null = null;
    let rowCreated = false;
    try {
      term = new Bun.Terminal({ cols, rows, data: (_t, data) => this.onOutput(session, data) });
      session.term = term;
      this.opts.store.auditMutation({
        device_id: session.deviceId, path: id, action: "terminal_open", bytes: 0, result: "ok", created_at: startedAt,
      }, () => this.opts.store.createTerminalSession({
        id, device_id: session.deviceId, started_at: startedAt, ended_at: null,
        close_reason: null, output_bytes: 0, input_bytes: 0,
      }));
      rowCreated = true;
      proc = Bun.spawn([shell, "-l"], { terminal: term, cwd: home, env: this.scrubbedEnv() });
      session.proc = proc;
      void proc.exited.then((code) => this.end(session, "shell_exited", typeof code === "number" ? code : null));
      this.sessions.set(id, session);
      ws.data.sessionId = id;
      this.send(ws, { type: "opened", session: id, cols, rows });
    } catch (err) {
      if (proc) { try { proc.kill(); } catch { /* already exited */ } }
      if (term) { try { term.close(); } catch { /* already gone */ } }
      if (rowCreated) {
        // Best effort: the audit attempt may fail too, but the row must not stay open.
        try {
          this.opts.store.auditMutation({
            device_id: session.deviceId, path: id, action: "terminal_close",
            bytes: 0, result: "spawn_failed", created_at: this.now(),
          }, () => this.opts.store.endTerminalSession(id, {
            ended_at: this.now(), close_reason: "spawn_failed", output_bytes: 0, input_bytes: 0,
          }));
        } catch { /* best effort documented */ }
      }
      const code = err instanceof AuditUnavailable ? "audit_unavailable"
        : err instanceof Error && err.message === "terminal_session_insert_failed" ? "terminal_session_failed"
        : "terminal_spawn_failed";
      this.error(ws, code, `The shell could not be started (${code}).`);
      try { ws.close(4403, code); } catch { /* already closed */ }
    }
  }

  private scrubbedEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      const upper = key.toUpperCase();
      if (upper.startsWith("LAPLINK_") || upper.includes("TOKEN") || upper.includes("SECRET") || upper.includes("PASSWORD")) continue;
      env[key] = value;
    }
    env.TERM = env.TERM || "xterm-256color";
    return env;
  }

  private onOutput(session: Session, data: Uint8Array): void {
    if (session.ended) return;
    session.outputBytes += data.byteLength;
    session.lastActivityAt = this.now();
    const dropped = session.ring.push(data);
    const ws = session.socket;
    if (!ws) return;
    if (dropped > 0) {
      this.send(ws, { type: "gap", dropped_bytes: dropped });
      this.send(ws, { type: "output", data: session.ring.tail() });
    } else this.send(ws, { type: "output", data: new TextDecoder().decode(data) });
  }

  private input(ws: TerminalSocket, frame: Record<string, unknown>): void {
    const session = ws.data.sessionId ? this.sessions.get(ws.data.sessionId) : undefined;
    if (!session || session.socket !== ws) { this.error(ws, "bad_frame", "No session is attached."); return; }
    if (!this.deviceValid(session)) { this.end(session, "revoked", null); return; }
    if (typeof frame.data !== "string" || frame.data.length === 0) return;
    try {
      session.term.write(frame.data);
      session.inputBytes += new TextEncoder().encode(frame.data).byteLength;
      session.lastActivityAt = this.now();
    } catch { this.end(session, "shell_exited", null); }
  }

  private resize(ws: TerminalSocket, frame: Record<string, unknown>): void {
    const session = ws.data.sessionId ? this.sessions.get(ws.data.sessionId) : undefined;
    if (!session || session.socket !== ws) { this.error(ws, "bad_frame", "No session is attached."); return; }
    if (!this.deviceValid(session)) { this.end(session, "revoked", null); return; }
    session.cols = dimension(frame.cols, session.cols);
    session.rows = dimension(frame.rows, session.rows);
    try { session.term.resize(session.cols, session.rows); } catch { /* closed PTY */ }
    session.lastActivityAt = this.now();
  }

  private endSession(ws: TerminalSocket): void {
    const session = ws.data.sessionId ? this.sessions.get(ws.data.sessionId) : undefined;
    if (!session || session.socket !== ws) { this.error(ws, "bad_frame", "No session is attached."); return; }
    this.end(session, "closed_by_user", null);
  }

  // Revocation (or any non-enabled state) ends the session. A rotated token
  // hash does not: the live socket keeps its own session, while every new
  // authentication with the old token is refused by authorizeToken.
  private deviceValid(session: Session): boolean {
    const device = this.opts.store.getDevice(session.deviceId);
    return !!device && device.state === "enabled";
  }

  private end(session: Session, reason: string, code: number | null): void {
    if (session.ended) return;
    session.ended = true;
    const endedAt = this.now();
    try {
      this.opts.store.auditMutation({
        device_id: session.deviceId, path: session.id, action: "terminal_close",
        bytes: 0, result: reason, created_at: endedAt,
      }, () => this.opts.store.endTerminalSession(session.id, {
        ended_at: endedAt, close_reason: reason,
        output_bytes: session.outputBytes, input_bytes: session.inputBytes,
      }));
    } catch { /* a dead audit sink must not keep a shell alive */ }
    this.sessions.delete(session.id);
    try { session.term.close(); } catch { /* already closed */ }
    try { session.proc.kill(); } catch { /* already exited */ }
    const ws = session.socket;
    if (ws) {
      this.send(ws, { type: "exited", code, reason });
      try { ws.close(1000, reason); } catch { /* already closed */ }
      if (ws.data.sessionId === session.id) ws.data.sessionId = undefined;
    }
  }

  detach(ws: TerminalSocket): void {
    const session = ws.data.sessionId ? this.sessions.get(ws.data.sessionId) : undefined;
    if (!session || session.socket !== ws) return;
    session.socket = null;
    session.disconnectedAt = this.now();
    ws.data.sessionId = undefined;
  }

  sweep(): void {
    for (const session of [...this.sessions.values()]) {
      const age = this.now() - session.lastActivityAt;
      if (!this.deviceValid(session)) this.end(session, "revoked", null);
      else if (age >= this.opts.idleMs) this.end(session, "idle_timeout", null);
      else if (session.disconnectedAt !== null && this.now() - session.disconnectedAt >= REATTACH_MS) {
        this.end(session, "disconnected_expired", null);
      }
    }
  }

  closeAll(reason: string): void {
    for (const session of [...this.sessions.values()]) this.end(session, reason, null);
  }
}
