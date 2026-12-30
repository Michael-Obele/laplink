import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";

export type DeviceState = "pending" | "enabled" | "revoked";
export interface DeviceRow {
  id: string; name: string; token_hash: string; state: DeviceState; scopes: string;
  created_at: number; last_seen_at: number | null; revoked_at: number | null;
}
export interface PairingRow {
  id: string; session_id: string; secret_hash: string; code_hash: string;
  device_id: string | null; state: string; attempts: number;
  created_at: number; expires_at: number; used_at: number | null;
}
export interface AuditRow {
  id?: number; device_id: string | null; path: string; action: string;
  bytes: number; result: string; created_at: number;
}
export interface UploadRow {
  id: string; device_id: string; root_id: string; relative_path: string;
  total_bytes: number; sha256: string; received_ranges: string; overwrite: boolean;
  created_at: number; expires_at: number;
}
export interface TrashRow {
  id: string; root_id: string; origin_path: string; trash_path: string;
  device_id: string; size_bytes: number; created_at: number;
}
export interface TerminalSessionRow {
  id: string; device_id: string; started_at: number; ended_at: number | null;
  close_reason: string | null; output_bytes: number; input_bytes: number;
}
export interface SpeedtestResultRow {
  id?: number; tool: string; download_mbps: number | null; upload_mbps: number | null;
  ping_ms: number | null; started_at: number; finished_at: number; error: string | null;
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
export function mintToken(): string {
  return "llp_" + randomBytes(32).toString("base64url");
}
export function randomId(): string {
  return randomBytes(16).toString("hex");
}
export function parseScopes(value: string | null | undefined): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}
export function formatScopes(scopes: string[]): string {
  return [...new Set(scopes)].join(",");
}

export class AuditUnavailable extends Error {
  readonly code = "audit_unavailable";
  constructor() { super("audit insert failed; mutation refused"); this.name = "AuditUnavailable"; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, scopes TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
  last_seen_at INTEGER, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS pairing_sessions (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, secret_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL, device_id TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT, path TEXT NOT NULL, action TEXT NOT NULL,
  bytes INTEGER NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS upload_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, root_id TEXT NOT NULL, relative_path TEXT NOT NULL,
  total_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, received_ranges TEXT NOT NULL,
  overwrite INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS trash_entries (
  id TEXT PRIMARY KEY, root_id TEXT NOT NULL, origin_path TEXT NOT NULL, trash_path TEXT NOT NULL,
  device_id TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hash_cache (
  root_id TEXT NOT NULL, path TEXT NOT NULL, size_bytes INTEGER NOT NULL, mtime_ms INTEGER NOT NULL,
  sha256 TEXT NOT NULL, computed_at INTEGER NOT NULL,
  PRIMARY KEY (root_id, path, size_bytes, mtime_ms)
);
CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
  close_reason TEXT, output_bytes INTEGER NOT NULL DEFAULT 0, input_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS speedtest_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tool TEXT NOT NULL, download_mbps REAL, upload_mbps REAL,
  ping_ms REAL, started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY, value TEXT NOT NULL
);
`;

export interface StoreOptions {
  auditSink?: (row: AuditRow) => void;
  now?: () => number;
  auditFailure?: boolean;
  terminalSessionFailure?: boolean;
}

export class AgentStore {
  readonly db: Database;
  readonly now: () => number;
  private readonly auditSink?: (row: AuditRow) => void;
  private readonly auditFailure: boolean;
  private readonly terminalSessionFailure: boolean;

  constructor(readonly dbPath: string, options: StoreOptions = {}) {
    this.db = new Database(dbPath);
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec(SCHEMA);
    this.now = options.now ?? (() => Date.now());
    this.auditSink = options.auditSink;
    this.auditFailure = options.auditFailure ?? false;
    this.terminalSessionFailure = options.terminalSessionFailure ?? false;
  }

  close(): void { this.db.close(); }

  insertAudit(row: AuditRow): void {
    if (this.auditFailure) throw new AuditUnavailable();
    const createdAt = row.created_at ?? this.now();
    this.db.prepare("INSERT INTO audit_log (device_id,path,action,bytes,result,created_at) VALUES (?,?,?,?,?,?)")
      .run(row.device_id, row.path, row.action, row.bytes, row.result, createdAt);
    // The sink observes committed rows only; its failures never change the mutation.
    if (this.auditSink) { try { this.auditSink({ ...row, created_at: createdAt }); } catch { /* observer only */ } }
  }

  // Fail-closed: audit row first, inside the same transaction as the mutation.
  auditMutation<T>(row: AuditRow, mutation: () => T): T {
    this.db.exec("BEGIN");
    try {
      this.insertAudit(row);
      const result = mutation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* no transaction left */ }
      throw error;
    }
  }

  exportAudit(): { rows: AuditRow[]; total: number } {
    const rows = this.db.prepare("SELECT id,device_id,path,action,bytes,result,created_at FROM audit_log ORDER BY created_at,id").all() as AuditRow[];
    return { rows, total: rows.length };
  }

  // Devices -------------------------------------------------------------
  findDeviceByToken(token: string): DeviceRow | undefined {
    return this.db.prepare("SELECT * FROM devices WHERE token_hash=?").get(sha256Hex(token)) as DeviceRow | undefined;
  }
  getDevice(id: string): DeviceRow | undefined {
    return this.db.prepare("SELECT * FROM devices WHERE id=?").get(id) as DeviceRow | undefined;
  }
  listDevices(): DeviceRow[] {
    return this.db.prepare("SELECT * FROM devices ORDER BY created_at,id").all() as DeviceRow[];
  }
  createDevice(id: string, name: string, token: string, scopes = ""): DeviceRow {
    this.db.prepare("INSERT INTO devices (id,name,token_hash,state,scopes,created_at) VALUES (?,?,?,'pending',?,?)")
      .run(id, name, sha256Hex(token), scopes, this.now());
    return this.getDevice(id)!;
  }
  confirmDevice(id: string, scopes: string[]): void {
    this.db.prepare("UPDATE devices SET state='enabled', scopes=?, revoked_at=NULL WHERE id=?").run(formatScopes(scopes), id);
  }
  revokeDevice(id: string): void {
    this.db.prepare("UPDATE devices SET state='revoked', revoked_at=? WHERE id=?").run(this.now(), id);
  }
  rotateDevice(id: string, token: string): void {
    this.db.prepare("UPDATE devices SET token_hash=?, revoked_at=NULL WHERE id=?").run(sha256Hex(token), id);
  }
  touchDevice(id: string): void {
    const row = this.getDevice(id);
    if (!row) return;
    if (row.last_seen_at === null || this.now() - row.last_seen_at >= 60_000) {
      this.db.prepare("UPDATE devices SET last_seen_at=? WHERE id=?").run(this.now(), id);
    }
  }

  // Pairing -------------------------------------------------------------
  createPairing(sessionId: string, secret: string, code: string, ttlMs: number): PairingRow {
    this.db.prepare("INSERT INTO pairing_sessions (id,session_id,secret_hash,code_hash,state,attempts,created_at,expires_at) VALUES (?,?,?,?,'created',0,?,?)")
      .run(randomId(), sessionId, sha256Hex(secret), sha256Hex(code), this.now(), this.now() + ttlMs);
    return this.getPairing(sessionId)!;
  }
  getPairing(sessionId: string): PairingRow | undefined {
    return this.db.prepare("SELECT * FROM pairing_sessions WHERE session_id=?").get(sessionId) as PairingRow | undefined;
  }
  setPairing(sessionId: string, patch: Partial<Pick<PairingRow, "state" | "attempts" | "device_id" | "used_at">>): void {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      fields.push(`${key}=?`);
      values.push(value as string | number | null);
    }
    if (fields.length) this.db.prepare(`UPDATE pairing_sessions SET ${fields.join(",")} WHERE session_id=?`).run(...values, sessionId);
  }

  // Hash cache ----------------------------------------------------------
  getHash(rootId: string, path: string, size: number, mtime: number): string | null {
    const row = this.db.prepare("SELECT sha256 FROM hash_cache WHERE root_id=? AND path=? AND size_bytes=? AND mtime_ms=?")
      .get(rootId, path, size, mtime) as { sha256: string } | undefined;
    return row?.sha256 ?? null;
  }
  putHash(rootId: string, path: string, size: number, mtime: number, sha256: string): void {
    this.db.prepare("INSERT OR REPLACE INTO hash_cache (root_id,path,size_bytes,mtime_ms,sha256,computed_at) VALUES (?,?,?,?,?,?)")
      .run(rootId, path, size, mtime, sha256, this.now());
  }

  // Uploads -------------------------------------------------------------
  createUpload(row: UploadRow): void {
    this.db.prepare("INSERT INTO upload_sessions (id,device_id,root_id,relative_path,total_bytes,sha256,received_ranges,overwrite,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(row.id, row.device_id, row.root_id, row.relative_path, row.total_bytes, row.sha256, row.received_ranges, row.overwrite ? 1 : 0, row.created_at, row.expires_at);
  }
  getUpload(id: string): UploadRow | undefined {
    return this.db.prepare("SELECT * FROM upload_sessions WHERE id=?").get(id) as UploadRow | undefined;
  }
  setUploadRanges(id: string, received: number[]): void {
    this.db.prepare("UPDATE upload_sessions SET received_ranges=? WHERE id=?").run(JSON.stringify(received), id);
  }
  deleteUpload(id: string): void {
    this.db.prepare("DELETE FROM upload_sessions WHERE id=?").run(id);
  }

  // Trash ---------------------------------------------------------------
  createTrash(row: TrashRow): void {
    this.db.prepare("INSERT INTO trash_entries (id,root_id,origin_path,trash_path,device_id,size_bytes,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(row.id, row.root_id, row.origin_path, row.trash_path, row.device_id, row.size_bytes, row.created_at);
  }
  getTrash(id: string): TrashRow | undefined {
    return this.db.prepare("SELECT * FROM trash_entries WHERE id=?").get(id) as TrashRow | undefined;
  }
  listTrash(): TrashRow[] {
    return this.db.prepare("SELECT * FROM trash_entries ORDER BY created_at,id").all() as TrashRow[];
  }
  deleteTrash(id: string): void {
    this.db.prepare("DELETE FROM trash_entries WHERE id=?").run(id);
  }
  clearTrash(): void {
    this.db.prepare("DELETE FROM trash_entries").run();
  }

  // Terminal sessions ---------------------------------------------------
  // Metadata only. Frame content is never written here.
  createTerminalSession(row: TerminalSessionRow): void {
    if (this.terminalSessionFailure) throw new Error("terminal_session_insert_failed");
    this.db.prepare("INSERT INTO terminal_sessions (id,device_id,started_at,ended_at,close_reason,output_bytes,input_bytes) VALUES (?,?,?,?,?,?,?)")
      .run(row.id, row.device_id, row.started_at, row.ended_at, row.close_reason, row.output_bytes, row.input_bytes);
  }
  endTerminalSession(id: string, patch: Pick<TerminalSessionRow, "ended_at" | "close_reason" | "output_bytes" | "input_bytes">): void {
    this.db.prepare("UPDATE terminal_sessions SET ended_at=?, close_reason=?, output_bytes=?, input_bytes=? WHERE id=?")
      .run(patch.ended_at, patch.close_reason, patch.output_bytes, patch.input_bytes, id);
  }
  listTerminalSessions(): TerminalSessionRow[] {
    return this.db.prepare("SELECT * FROM terminal_sessions ORDER BY started_at,id").all() as TerminalSessionRow[];
  }

  // Speed test ----------------------------------------------------------
  createSpeedtestResult(row: SpeedtestResultRow): void {
    this.db.prepare("INSERT INTO speedtest_results (tool,download_mbps,upload_mbps,ping_ms,started_at,finished_at,error) VALUES (?,?,?,?,?,?,?)")
      .run(row.tool, row.download_mbps, row.upload_mbps, row.ping_ms, row.started_at, row.finished_at, row.error);
  }
  latestSpeedtestResult(): SpeedtestResultRow | null {
    return (this.db.prepare("SELECT * FROM speedtest_results ORDER BY finished_at DESC,id DESC LIMIT 1").get() as SpeedtestResultRow | undefined) ?? null;
  }

  // Meta ----------------------------------------------------------------
  // Small key/value seam shared by the PC CLI and the agent. SFTP sync state
  // and key paths live here; no secret value is ever written to this table.
  getMeta(key: string): string | null {
    return (this.db.prepare("SELECT value FROM meta WHERE key=?").get(key) as { value: string } | undefined)?.value ?? null;
  }
  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
}
