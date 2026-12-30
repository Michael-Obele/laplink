import { existsSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

export interface RootEntry { id: string; path: string }

export interface AgentConfig {
  roots: RootEntry[];
  write_roots: RootEntry[];
  scopes_at_confirm: string[];
  db_path: string;
  pairing_ttl_seconds: number;
  metrics_tick_seconds: number;
  metrics_ring_samples: number;
  inhibit_sleep: boolean;
  terminal_max_sessions: number;
  terminal_idle_seconds: number;
  power_enabled: boolean;
  speedtest_program: string;
  // SFTP keys are optional so callers that build a config by hand (tests,
  // embedded use) inherit the documented defaults through sftpSettings().
  sftp_enabled?: boolean;
  sftp_port?: number;
  sftp_user?: string;
  sftp_sidecar?: string;
  sftp_config_path?: string;
  sftp_key_dir?: string;
}

export const DEFAULT_CONFIG: AgentConfig = {
  roots: [],
  write_roots: [],
  scopes_at_confirm: ["read"],
  db_path: "./laplink.db",
  pairing_ttl_seconds: 300,
  metrics_tick_seconds: 1,
  metrics_ring_samples: 3600,
  inhibit_sleep: false,
  terminal_max_sessions: 3,
  terminal_idle_seconds: 1800,
  power_enabled: false,
  speedtest_program: "",
  sftp_enabled: false,
  sftp_port: 2222,
  sftp_user: "laplink",
  sftp_sidecar: "sftpgo",
  sftp_config_path: "./sftpgo.json",
  sftp_key_dir: "./sftp-keys",
};

export interface ResolvedRoot { id: string; path: string; writable: boolean }

export class ConfigError extends Error {
  readonly code = "config_overlapping_roots";
  constructor(message: string) { super(message); this.name = "ConfigError"; }
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function roots(value: unknown): RootEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
    .map((e) => ({ id: typeof e.id === "string" ? e.id : "", path: typeof e.path === "string" ? e.path : "" }))
    .filter((e) => e.path !== "");
}

function configFile(path?: string): string {
  return path ?? process.env.LAPLINK_CONFIG ?? "./laplink.json";
}

function freshConfig(): AgentConfig {
  return { ...DEFAULT_CONFIG, roots: [], write_roots: [], scopes_at_confirm: ["read"] };
}

// Unknown keys are ignored on purpose. Config is hand/CLI owned, never token owned.
export function loadConfig(path?: string): AgentConfig {
  const file = configFile(path);
  if (!existsSync(file)) return freshConfig();
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return freshConfig();
    const raw = parsed as Record<string, unknown>;
    const scopes = Array.isArray(raw.scopes_at_confirm)
      ? raw.scopes_at_confirm.filter((s): s is string => typeof s === "string")
      : ["read"];
    return {
      roots: roots(raw.roots),
      write_roots: roots(raw.write_roots),
      scopes_at_confirm: scopes.length ? scopes : ["read"],
      db_path: typeof raw.db_path === "string" && raw.db_path ? raw.db_path : DEFAULT_CONFIG.db_path,
      pairing_ttl_seconds: positive(raw.pairing_ttl_seconds, DEFAULT_CONFIG.pairing_ttl_seconds),
      metrics_tick_seconds: positive(raw.metrics_tick_seconds, DEFAULT_CONFIG.metrics_tick_seconds),
      metrics_ring_samples: Math.floor(positive(raw.metrics_ring_samples, DEFAULT_CONFIG.metrics_ring_samples)),
      inhibit_sleep: typeof raw.inhibit_sleep === "boolean" ? raw.inhibit_sleep : false,
      terminal_max_sessions: Math.floor(positive(raw.terminal_max_sessions, DEFAULT_CONFIG.terminal_max_sessions)),
      terminal_idle_seconds: positive(raw.terminal_idle_seconds, DEFAULT_CONFIG.terminal_idle_seconds),
      power_enabled: typeof raw.power_enabled === "boolean" ? raw.power_enabled : false,
      speedtest_program: typeof raw.speedtest_program === "string" ? raw.speedtest_program : "",
      sftp_enabled: typeof raw.sftp_enabled === "boolean" ? raw.sftp_enabled : false,
      sftp_port: Math.floor(positive(raw.sftp_port, DEFAULT_CONFIG.sftp_port!)),
      sftp_user: typeof raw.sftp_user === "string" && raw.sftp_user ? raw.sftp_user : DEFAULT_CONFIG.sftp_user!,
      sftp_sidecar: typeof raw.sftp_sidecar === "string" && raw.sftp_sidecar ? raw.sftp_sidecar : DEFAULT_CONFIG.sftp_sidecar!,
      sftp_config_path: typeof raw.sftp_config_path === "string" && raw.sftp_config_path ? raw.sftp_config_path : DEFAULT_CONFIG.sftp_config_path!,
      sftp_key_dir: typeof raw.sftp_key_dir === "string" && raw.sftp_key_dir ? raw.sftp_key_dir : DEFAULT_CONFIG.sftp_key_dir!,
    };
  } catch {
    return freshConfig();
  }
}

export function saveConfig(config: AgentConfig, path?: string): void {
  writeFileSync(configFile(path), JSON.stringify(config, null, 2) + "\n", "utf8");
}

function canonical(path: string): string {
  const abs = resolve(path);
  try { return realpathSync.native(abs); } catch { return abs; }
}

// Canonicalise roots and reject missing ids or overlapping/nested roots at startup.
export function resolveRoots(config: AgentConfig): Map<string, ResolvedRoot> {
  const map = new Map<string, ResolvedRoot>();
  const all = [...config.roots.map((r) => ({ ...r, writable: false })), ...config.write_roots.map((r) => ({ ...r, writable: true }))];
  const paths: Array<{ id: string; path: string }> = [];
  for (const entry of all) {
    if (!entry.id || !entry.path) throw new ConfigError("root entry is missing a stable id or path");
    if (map.has(entry.id)) throw new ConfigError(`duplicate root id: ${entry.id}`);
    const path = canonical(entry.path);
    map.set(entry.id, { id: entry.id, path, writable: entry.writable });
    paths.push({ id: entry.id, path });
  }
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      const a = paths[i].path, b = paths[j].path;
      if (a === b || a.startsWith(b + sep) || b.startsWith(a + sep)) {
        throw new ConfigError(`overlapping roots: ${paths[i].id} and ${paths[j].id}`);
      }
    }
  }
  return map;
}
