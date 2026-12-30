import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { auth, cliJson, cleanup, makeConfig, runCli, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { loadConfig, saveConfig } from "../src/config.ts";
import { AgentStore } from "../src/store.ts";
import { HostHintResolver, SFTP_META } from "../src/sftp.ts";

async function statusBody(base: string, token: string): Promise<Record<string, any>> {
  const response = await fetch(`${base}/status`, { headers: auth(token) });
  expect(response.status).toBe(200);
  return response.json();
}
async function sftpBlock(base: string, token: string): Promise<Record<string, any>> {
  const body = await statusBody(base, token);
  expect(body.agent.sftp).toEqual(body.sftp);
  return body.sftp;
}

test("sftp sync writes one mount per root with read-only flags and is byte-idempotent", () => {
  const dir = tempDir();
  try {
    const docs = join(dir, "docs"), media = join(dir, "media"), drop = join(dir, "drop");
    mkdirSync(docs); mkdirSync(media); mkdirSync(drop);
    makeConfig(dir, {
      roots: [{ id: "docs", path: docs }, { id: "media", path: media }],
      write_roots: [{ id: "drop", path: drop }],
    });
    const first = cliJson(dir, ["sftp", "sync"]);
    expect(first.changed).toBe(true);
    expect(first.state).toBe("synced");
    expect(first.port).toBe(2222);
    expect(first.user).toBe("laplink");
    expect(first.sidecar).toBe("sftpgo");

    const out = join(dir, "sftpgo.json");
    const bytes = readFileSync(out);
    const generated = JSON.parse(bytes.toString());
    expect(generated._generated).toBe(true);
    expect(generated._notice).toContain("overwritten");
    expect(generated.bind.port).toBe(2222);
    expect(generated.user).toBe("laplink");
    expect(generated.auth.key_only).toBe(true);
    expect(generated.auth.password_enabled).toBe(false);
    expect(generated.web_admin.enabled).toBe(false);
    expect(generated.folders).toEqual([
      { id: "docs", mount: "/docs", path: docs, read_only: true },
      { id: "drop", mount: "/drop", path: drop, read_only: false },
      { id: "media", mount: "/media", path: media, read_only: true },
    ]);

    // A hand edit is overwritten on the next sync, not preserved.
    writeFile(out, "hand edit\n");
    const repaired = cliJson(dir, ["sftp", "sync"]);
    expect(repaired.changed).toBe(true);
    expect(readFileSync(out).equals(bytes)).toBe(true);
    const unchanged = cliJson(dir, ["sftp", "sync"]);
    expect(unchanged.changed).toBe(false);
    expect(readFileSync(out).equals(bytes)).toBe(true);
  } finally { cleanup(dir); }
});

test("sftp drift appears after a roots change and clears after sync", async () => {
  const dir = tempDir();
  try {
    const a = join(dir, "a"), b = join(dir, "b");
    mkdirSync(a); mkdirSync(b);
    const config = makeConfig(dir, { roots: [{ id: "a", path: a }] });
    cliJson(dir, ["sftp", "sync"]);

    const synced = start(config, { tailscaleProgram: null });
    try {
      const device = seedDevice(synced.store, ["read"]);
      expect((await sftpBlock(synced.base, device.token)).state).toBe("synced");
    } finally { synced.agent.stop(); }

    saveConfig({ ...config, roots: [{ id: "a", path: a }, { id: "b", path: b }] }, join(dir, "laplink.json"));
    const changed = loadConfig(join(dir, "laplink.json"));
    const drifted = start(changed, { tailscaleProgram: null });
    try {
      const device = seedDevice(drifted.store, ["read"]);
      expect((await sftpBlock(drifted.base, device.token)).state).toBe("drifted");
    } finally { drifted.agent.stop(); }

    cliJson(dir, ["sftp", "sync"]);
    const cleared = start(changed, { tailscaleProgram: null });
    try {
      const device = seedDevice(cleared.store, ["read"]);
      expect((await sftpBlock(cleared.base, device.token)).state).toBe("synced");
    } finally { cleared.agent.stop(); }
  } finally { cleanup(dir); }
});

test("key show generates a 0700 dir and 0600 key, sync embeds the public key, rotate changes it", () => {
  const dir = tempDir();
  try {
    const docs = join(dir, "docs");
    mkdirSync(docs);
    makeConfig(dir, { roots: [{ id: "docs", path: docs }] });

    const shown = runCli(dir, ["sftp", "key", "show"]);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout.toString().includes("WARNING")).toBe(true);
    const firstStore = new AgentStore(join(dir, "agent.db"));
    const privatePath = firstStore.getMeta(SFTP_META.privateKeyPath)!;
    expect(typeof privatePath).toBe("string");
    expect(statSync(privatePath).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "sftp-keys")).mode & 0o777).toBe(0o700);
    const oldPub = readFileSync(`${privatePath}.pub`, "utf8").trim();
    expect(oldPub.startsWith("ssh-ed25519 ")).toBe(true);
    firstStore.close();

    cliJson(dir, ["sftp", "sync"]);
    const out = join(dir, "sftpgo.json");
    expect(JSON.parse(readFileSync(out, "utf8")).auth.public_keys).toEqual([oldPub]);

    const rotated = cliJson(dir, ["sftp", "key", "rotate"]);
    expect(rotated.rotated).toBe(true);
    const newPub = String(rotated.public_key);
    expect(newPub).not.toBe(oldPub);
    // Rotation alone never rewrites the sidecar config: sync is what invalidates the old key.
    expect(JSON.parse(readFileSync(out, "utf8")).auth.public_keys).toEqual([oldPub]);
    // Rotation replaces the fixed filename in place; the old key is gone
    // from disk because the public key at that path has changed.
    expect(readFileSync(`${privatePath}.pub`, "utf8").trim()).toBe(newPub);
    cliJson(dir, ["sftp", "sync"]);
    expect(JSON.parse(readFileSync(out, "utf8")).auth.public_keys).toEqual([newPub]);

    const secondStore = new AgentStore(join(dir, "agent.db"));
    const newPrivatePath = secondStore.getMeta(SFTP_META.privateKeyPath)!;
    expect(newPrivatePath).toBe(privatePath);
    expect(statSync(newPrivatePath).mode & 0o777).toBe(0o600);
    expect(readFileSync(`${newPrivatePath}.pub`, "utf8").trim()).toBe(newPub);
    const actions = secondStore.exportAudit().rows.map((row) => row.action);
    expect(actions).toContain("sftp_sync");
    expect(actions).toContain("sftp_key_rotate");
    secondStore.close();
  } finally { cleanup(dir); }
});

test("status exposes the sftp block with a null host hint when tailscale is absent", async () => {
  const dir = tempDir();
  try {
    const config = makeConfig(dir);
    const { agent, base, store } = start(config, { tailscaleProgram: null });
    try {
      const device = seedDevice(store, ["read"]);
      expect(await sftpBlock(base, device.token)).toMatchObject({
        enabled: false,
        state: "not_configured",
        port: 2222,
        user: "laplink",
        sidecar: "sftpgo",
        host_hint: null,
        host_hint_reason: "tailscale_absent",
      });
      expect(typeof (await sftpBlock(base, device.token)).fingerprint).toBe("string");
    } finally { agent.stop(); }
  } finally { cleanup(dir); }
});

test("host hint reads MagicDNS via argv and caches it for 60 seconds", () => {
  const dir = tempDir();
  try {
    const script = join(dir, "fake-tailscale");
    const writeStatus = (name: string) => writeFile(
      script,
      `#!/usr/bin/env bash\nprintf '%s\\n' '{"Self":{"DNSName":"${name}."}}'\n`,
    );
    writeStatus("laplink.ts.net");
    chmodSync(script, 0o755);
    let now = 1_000;
    const resolver = new HostHintResolver(script, () => now, 60_000);
    expect(resolver.resolve()).toEqual({ host: "laplink.ts.net" });
    writeStatus("other.ts.net");
    expect(resolver.resolve()).toEqual({ host: "laplink.ts.net" });
    now += 60_001;
    expect(resolver.resolve()).toEqual({ host: "other.ts.net" });
    expect(new HostHintResolver(null).resolve()).toEqual({ host: null, reason: "tailscale_absent" });
  } finally { cleanup(dir); }
});

test("config keys keep their documented defaults when absent", () => {
  const dir = tempDir();
  try {
    const config = loadConfig(join(dir, "missing.json"));
    expect(config.sftp_enabled).toBe(false);
    expect(config.sftp_port).toBe(2222);
    expect(config.sftp_user).toBe("laplink");
    expect(config.sftp_sidecar).toBe("sftpgo");
    expect(config.sftp_config_path).toBe("./sftpgo.json");
    expect(config.sftp_key_dir).toBe("./sftp-keys");
  } finally { cleanup(dir); }
});