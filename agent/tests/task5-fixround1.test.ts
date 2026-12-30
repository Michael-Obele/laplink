import { expect, test } from "bun:test";
import {
  chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { AGENT_ROOT, auth, cleanup, cliJson, makeConfig, runCli, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { loadConfig, saveConfig } from "../src/config.ts";
import { AgentStore } from "../src/store.ts";
import { SftpError, ensureKeypair } from "../src/sftp.ts";

async function sftpBlock(base: string, token: string): Promise<Record<string, any>> {
  const response = await fetch(`${base}/status`, { headers: auth(token) });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.agent.sftp).toEqual(body.sftp);
  return body.sftp;
}

test("fix1: a pre-existing keypair has 0700/0600 re-enforced; chmod failure is named", () => {
  const dir = tempDir();
  try {
    const keyDir = join(dir, "keys");
    const store = new AgentStore(join(dir, "agent.db"));
    try {
      const created = ensureKeypair(keyDir, store);
      expect(statSync(keyDir).mode & 0o777).toBe(0o700);
      expect(statSync(created.privateKeyPath).mode & 0o777).toBe(0o600);
      chmodSync(created.privateKeyPath, 0o644);
      chmodSync(keyDir, 0o755);
      const restored = ensureKeypair(keyDir, store);
      expect(restored.privateKeyPath).toBe(created.privateKeyPath);
      expect(statSync(keyDir).mode & 0o777).toBe(0o700);
      expect(statSync(restored.privateKeyPath).mode & 0o777).toBe(0o600);
      expect(restored.publicKey).toBe(created.publicKey);
      let code = "";
      try {
        ensureKeypair(keyDir, store, () => { throw new SftpError("chmod_failed", "denied"); });
      } catch (error) { code = (error as SftpError).code; }
      expect(code).toBe("chmod_failed");
    } finally { store.close(); }
  } finally { cleanup(dir); }
});

test("fix2: retargeting a symlinked root produces drift; sync clears it", async () => {
  const dir = tempDir();
  try {
    const targetA = join(dir, "target-a"), targetB = join(dir, "target-b"), link = join(dir, "link");
    mkdirSync(targetA); mkdirSync(targetB);
    symlinkSync(targetA, link);
    const config = makeConfig(dir, { roots: [{ id: "docs", path: link }] });
    const synced = cliJson(dir, ["sftp", "sync"]);
    expect(synced.folders).toEqual([{ id: "docs", mount: "/docs", path: targetA, read_only: true }]);

    const first = start(config, { tailscaleProgram: null });
    try {
      const device = seedDevice(first.store, ["read"]);
      expect((await sftpBlock(first.base, device.token)).state).toBe("synced");
    } finally { first.agent.stop(); }

    unlinkSync(link);
    symlinkSync(targetB, link);
    const second = start(config, { tailscaleProgram: null });
    try {
      const device = seedDevice(second.store, ["read"]);
      expect((await sftpBlock(second.base, device.token)).state).toBe("drifted");
    } finally { second.agent.stop(); }

    cliJson(dir, ["sftp", "sync"]);
    const generated = JSON.parse(readFileSync(join(dir, "sftpgo.json"), "utf8"));
    expect(generated.folders[0].path).toBe(targetB);
    const third = start(config, { tailscaleProgram: null });
    try {
      const device = seedDevice(third.store, ["read"]);
      expect((await sftpBlock(third.base, device.token)).state).toBe("synced");
    } finally { third.agent.stop(); }
  } finally { cleanup(dir); }
});

test("fix2: sftp sync refuses duplicate and overlapping roots with config_overlapping_roots", () => {
  const dir = tempDir();
  try {
    const parent = join(dir, "parent"), child = join(parent, "child"), other = join(dir, "other");
    mkdirSync(child, { recursive: true }); mkdirSync(other);
    makeConfig(dir, { roots: [{ id: "a", path: parent }], write_roots: [{ id: "b", path: child }] });
    const nested = runCli(dir, ["sftp", "sync"]);
    expect(nested.exitCode).not.toBe(0);
    expect(nested.stderr.toString()).toContain("config_overlapping_roots");
    expect(existsSync(join(dir, "sftpgo.json"))).toBe(false);

    const dupDir = join(dir, "dup");
    mkdirSync(dupDir);
    const dup = makeConfig(dupDir, { roots: [{ id: "x", path: other }, { id: "x", path: parent }] });
    expect(dup.roots.length).toBe(2);
    const duplicate = runCli(dupDir, ["sftp", "sync"]);
    expect(duplicate.exitCode).not.toBe(0);
    expect(duplicate.stderr.toString()).toContain("config_overlapping_roots");
    expect(existsSync(join(dupDir, "sftpgo.json"))).toBe(false);
  } finally { cleanup(dir); }
});

test("fix2: a relative root path is canonical and absolute in generated folders", () => {
  const dir = tempDir();
  const rel = "laplink-task5-fixround1-relative-root";
  const abs = join(AGENT_ROOT, rel);
  mkdirSync(abs, { recursive: true });
  try {
    makeConfig(dir, { roots: [{ id: "rel", path: rel }] });
    cliJson(dir, ["sftp", "sync"]);
    const generated = JSON.parse(readFileSync(join(dir, "sftpgo.json"), "utf8"));
    expect(generated.folders.length).toBe(1);
    expect(isAbsolute(generated.folders[0].path)).toBe(true);
    expect(generated.folders[0].path).toBe(realpathSync.native(abs));
  } finally {
    rmSync(abs, { recursive: true, force: true });
    cleanup(dir);
  }
});

test("fix3: a hung tailscale probe is killed at 2s and status reports the named reason", async () => {
  const dir = tempDir();
  try {
    const script = join(dir, "hung-tailscale");
    writeFile(script, "#!/usr/bin/env bash\nexec -a laplink-fix1-sleeper sleep 10\n");
    chmodSync(script, 0o755);
    const { agent, base, store } = start(makeConfig(dir), { tailscaleProgram: script });
    try {
      const device = seedDevice(store, ["read"]);
      const started = Date.now();
      const response = await fetch(`${base}/status`, { headers: auth(device.token) });
      const elapsed = Date.now() - started;
      const block = (await response.json()).sftp;
      expect(elapsed).toBeLessThan(5000);
      expect(block.host_hint).toBeNull();
      expect(block.host_hint_reason).toBe("tailscale_status_failed");
      await Bun.sleep(150);
      const ps = Bun.spawnSync(["ps", "-eo", "cmd"], { stdout: "pipe", stderr: "ignore" });
      expect(new TextDecoder().decode(ps.stdout)).not.toContain("laplink-fix1-sleeper");
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("fix4: audit failure refuses sync and rotate without changing files or key", () => {
  const dir = tempDir();
  try {
    const docs = join(dir, "docs"), other = join(dir, "other");
    mkdirSync(docs); mkdirSync(other);
    makeConfig(dir, { roots: [{ id: "docs", path: docs }] });
    expect(runCli(dir, ["sftp", "key", "show"]).exitCode).toBe(0);
    cliJson(dir, ["sftp", "sync"]);
    const out = join(dir, "sftpgo.json");
    const before = readFileSync(out);
    const pubPath = join(dir, "sftp-keys", "id_ed25519.pub");
    const pubBefore = readFileSync(pubPath, "utf8");
    const failingEnv = { LAPLINK_CLI_AUDIT_FAILURE: "1" };

    saveConfig({ ...loadConfig(join(dir, "laplink.json")), roots: [{ id: "other", path: other }] }, join(dir, "laplink.json"));
    const syncFail = runCli(dir, ["sftp", "sync"], failingEnv);
    expect(syncFail.exitCode).not.toBe(0);
    expect(syncFail.stderr.toString()).toContain("audit_unavailable");
    expect(readFileSync(out).equals(before)).toBe(true);

    const rotateFail = runCli(dir, ["sftp", "key", "rotate"], failingEnv);
    expect(rotateFail.exitCode).not.toBe(0);
    expect(rotateFail.stderr.toString()).toContain("audit_unavailable");
    expect(readFileSync(pubPath, "utf8")).toBe(pubBefore);
    expect(rotateFail.stdout.toString()).not.toContain("BEGIN OPENSSH PRIVATE KEY");
  } finally { cleanup(dir); }
});