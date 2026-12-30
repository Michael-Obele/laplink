import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startAgent } from "../src/index.ts";
import { saveConfig, type AgentConfig } from "../src/config.ts";
import { AgentStore, mintToken, randomId } from "../src/store.ts";

process.setMaxListeners(0);

export const AGENT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function tempDir(prefix = "laplink-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function makeConfig(dir: string, overrides: Partial<AgentConfig> = {}): AgentConfig {
  const dbPath = join(dir, "agent.db");
  const defined: Partial<AgentConfig> = {};
  for (const [key, value] of Object.entries(overrides)) if (value !== undefined) (defined as Record<string, unknown>)[key] = value;
  const config: AgentConfig = {
    roots: [], write_roots: [], scopes_at_confirm: ["read"], db_path: dbPath,
    pairing_ttl_seconds: 300, metrics_tick_seconds: 1, metrics_ring_samples: 50, inhibit_sleep: false,
    terminal_max_sessions: 3, terminal_idle_seconds: 1800, power_enabled: false, speedtest_program: "",
    ...defined,
  };
  if (overrides.db_path) config.db_path = overrides.db_path;
  saveConfig(config, join(dir, "laplink.json"));
  return config;
}

export function start(config: AgentConfig, options: Parameters<typeof startAgent>[0] = {}) {
  const agent = startAgent({ port: 0, config, ...options });
  return { agent, base: `http://127.0.0.1:${agent.server.port}`, store: agent.store };
}

export function seedDevice(store: AgentStore, scopes: string[], name = "phone"): { token: string; id: string } {
  const token = mintToken();
  const id = "dev_" + randomId();
  store.createDevice(id, name, token, "");
  store.confirmDevice(id, scopes);
  return { token, id };
}

export function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

export function runCli(dir: string, args: string[], extraEnv: Record<string, string> = {}) {
  const configPath = join(dir, "laplink.json");
  return Bun.spawnSync(["bun", "src/cli.ts", "admin", ...args, "--config", configPath], {
    cwd: AGENT_ROOT,
    env: { ...process.env, LAPLINK_CONFIG: configPath, ...extraEnv },
    stdout: "pipe", stderr: "pipe",
  });
}

export function cliJson(dir: string, args: string[]): Record<string, unknown> {
  const result = runCli(dir, args);
  if (result.exitCode !== 0) throw new Error(`cli ${args.join(" ")} failed: ${result.stderr.toString()}`);
  return JSON.parse(result.stdout.toString().trim()) as Record<string, unknown>;
}

export function cleanup(...dirs: string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

export function writeFile(path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}