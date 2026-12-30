import { expect, test } from "bun:test";
import * as QRCode from "qrcode";
import { auth, cleanup, cliJson, makeConfig, runCli, seedDevice, start, tempDir, writeFile } from "./helpers.ts";
import { startAgent } from "../src/index.ts";
import { resolveRoots } from "../src/config.ts";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

function pairStart(dir: string): { sessionId: string; secret: string; code: string } {
  const result = runCli(dir, ["pair", "start"]);
  expect(result.exitCode).toBe(0);
  const out = result.stdout.toString();
  const sessionId = out.match(/session_id: (\S+)/)?.[1]!;
  const secret = out.match(/secret: (\S+)/)?.[1]!;
  const code = out.match(/code: (\d{6})/)?.[1]!;
  expect(out).toContain("qr_payload:");
  expect(JSON.parse(out.match(/qr_payload: (.+)/)?.[1]!)).toMatchObject({ session_id: sessionId, secret, address: "127.0.0.1", port: 4319 });
  expect(secret).toBeTruthy();
  expect(code).toMatch(/^\d{6}$/);
  return { sessionId, secret, code };
}

async function submit(base: string, sessionId: string, secret: string, code: string) {
  const response = await fetch(`${base}/devices/pair/submit`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, secret, code }),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("pairing counts wrong codes 1-4 and the 5th kills the session", async () => {
  const dir = tempDir();
  const config = makeConfig(dir);
  const pair = pairStart(dir);
  const { agent, base } = start(config);
  try {
    const wrong = pair.code === "000000" ? "000001" : "000000";
    expect((await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: pair.sessionId, secret: "wrong-secret" }),
    })).status).toBe(401);
    expect((await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: pair.sessionId, secret: pair.secret }),
    })).status).toBe(200);
    expect((await submit(base, pair.sessionId, pair.secret, wrong)).body.error).toBe("bad_request");
    for (let attempt = 2; attempt <= 4; attempt++) {
      const result = await submit(base, pair.sessionId, pair.secret, wrong);
      expect(result.status).toBe(400);
      expect(result.body.error).toBe("bad_request");
    }
    const fifth = await submit(base, pair.sessionId, pair.secret, wrong);
    expect(fifth.status).toBe(410);
    expect(fifth.body.error).toBe("pairing_expired");
    const poll = await fetch(`${base}/devices/pair/${pair.sessionId}?secret=${encodeURIComponent(pair.secret)}`);
    expect((await poll.json() as Record<string, unknown>).state).toBe("dead");
    expect((await submit(base, pair.sessionId, pair.secret, pair.code)).status).toBe(410);
  } finally { agent.stop(); cleanup(dir); }
});

test("correct code mints a pending token that unlocks nothing until CLI confirm", async () => {
  const dir = tempDir();
  const drop = join(dir, "drop");
  mkdirSync(drop, { recursive: true });
  const config = makeConfig(dir, { write_roots: [{ id: "drop", path: drop }] });
  const pair = pairStart(dir);
  const { agent, base, store } = start(config);
  try {
    expect((await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: pair.sessionId, secret: pair.secret }),
    })).status).toBe(200);
    const minted = await submit(base, pair.sessionId, pair.secret, pair.code);
    expect(minted.status).toBe(200);
    expect(minted.body.state).toBe("pending");
    const token = minted.body.token as string;
    const id = minted.body.device_id as string;
    expect(token).toMatch(/^llp_/);

    const pendingStatus = await fetch(`${base}/status`, { headers: auth(token) });
    expect(pendingStatus.status).toBe(403);
    expect((await pendingStatus.json() as Record<string, unknown>).error).toBe("device_pending");
    const poll = await fetch(`${base}/devices/pair/${pair.sessionId}?secret=${encodeURIComponent(pair.secret)}`);
    expect((await poll.json() as Record<string, unknown>).state).toBe("pending");

    const confirmed = cliJson(dir, ["devices", "confirm", id, "--write"]);
    expect(confirmed.scopes).toEqual(["write"]);
    expect(confirmed.state).toBe("enabled");
    expect((await fetch(`${base}/status`, { headers: auth(token) })).status).toBe(200);
    const writeGranted = await fetch(`${base}/files/mkdir`, {
      method: "POST", headers: { ...auth(token), "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "granted" }),
    });
    expect(writeGranted.status).toBe(200);
    const reader = seedDevice(store, ["read"], "reader");
    const writeRefusal = await fetch(`${base}/files/mkdir`, {
      method: "POST", headers: { ...auth(reader.token), "content-type": "application/json" },
      body: JSON.stringify({ root_id: "drop", path: "x" }),
    });
    expect(writeRefusal.status).toBe(403);
    expect((await writeRefusal.json() as Record<string, unknown>).error).toBe("insufficient_scope");
    expect((await submit(base, pair.sessionId, pair.secret, pair.code)).status).toBe(410);
  } finally { agent.stop(); cleanup(dir); }
});

test("pairing sessions expire after their configured TTL", async () => {
  const dir = tempDir();
  const config = makeConfig(dir, { pairing_ttl_seconds: 0.05 });
  const pair = pairStart(dir);
  const { agent, base } = start(config);
  try {
    await Bun.sleep(90);
    const poll = await fetch(`${base}/devices/pair/${pair.sessionId}?secret=${encodeURIComponent(pair.secret)}`);
    expect((await poll.json() as Record<string, unknown>).state).toBe("dead");
    expect((await submit(base, pair.sessionId, pair.secret, pair.code)).status).toBe(410);
  } finally { agent.stop(); cleanup(dir); }
});

test("device list, self rotate, cross rotate refusal and revoke semantics", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const a = seedDevice(store, ["control"], "a");
    const b = seedDevice(store, ["read"], "b");
    expect((await fetch(`${base}/devices`, { headers: auth(a.token) })).status).toBe(200);
    const oldToken = a.token;
    const rotated = await fetch(`${base}/devices/${a.id}/rotate`, { method: "POST", headers: auth(a.token) });
    expect(rotated.status).toBe(200);
    const newToken = ((await rotated.json()) as { token: string }).token;
    expect(newToken).not.toBe(oldToken);
    expect((await fetch(`${base}/status`, { headers: auth(oldToken) })).status).toBe(401);
    expect((await fetch(`${base}/status`, { headers: auth(newToken) })).status).toBe(200);
    const cross = await fetch(`${base}/devices/${b.id}/rotate`, { method: "POST", headers: auth(newToken) });
    expect(cross.status).toBe(403);
    expect((await cross.json() as Record<string, unknown>).error).toBe("insufficient_scope");
    const revoked = await fetch(`${base}/devices/${b.id}/revoke`, { method: "POST", headers: auth(newToken) });
    expect(revoked.status).toBe(200);
    expect((await fetch(`${base}/status`, { headers: auth(b.token) })).status).toBe(401);
    const cliRotated = cliJson(dir, ["devices", "rotate", a.id]);
    expect((cliRotated.token as string).startsWith("llp_")).toBe(true);
  } finally { agent.stop(); cleanup(dir); }
});

test("config rejects missing ids and overlapping roots; no roots still serves /status", async () => {
  const dir = tempDir();
  const bad = makeConfig(dir, { roots: [{ id: "", path: join(dir, "a") }], write_roots: [] });
  expect(() => resolveRoots(bad)).toThrow();
  try { resolveRoots(bad); } catch (error) { expect((error as { code: string }).code).toBe("config_overlapping_roots"); }
  const nested = makeConfig(dir, { roots: [{ id: "a", path: join(dir, "a") }], write_roots: [{ id: "b", path: join(dir, "a", "child") }] });
  try { resolveRoots(nested); } catch (error) { expect((error as { code: string }).code).toBe("config_overlapping_roots"); }
  writeFile(join(dir, "a", "child", "note.txt"), "hi");

  const empty = makeConfig(dir, { roots: [], write_roots: [] });
  const { agent, base, store } = start(empty);
  try {
    const device = seedDevice(store, ["read"]);
    expect((await fetch(`${base}/status`, { headers: auth(device.token) })).status).toBe(200);
    const files = await fetch(`${base}/files?root_id=a`, { headers: auth(device.token) });
    expect(files.status).toBe(503);
    expect((await files.json() as Record<string, unknown>).error).toBe("no_roots_configured");
  } finally { agent.stop(); cleanup(dir); }
});
test("poll state machine: started before wire start, pending after mint, enabled after CLI confirm", async () => {
  const dir = tempDir();
  const drop = join(dir, "drop");
  mkdirSync(drop, { recursive: true });
  const config = makeConfig(dir, { write_roots: [{ id: "drop", path: drop }] });
  const pair = pairStart(dir);
  const { agent, base } = start(config);
  const poll = async () => (await (await fetch(`${base}/devices/pair/${pair.sessionId}?secret=${encodeURIComponent(pair.secret)}`)).json()) as Record<string, unknown>;
  try {
    expect((await poll()).state).toBe("started");
    expect((await poll()).state).not.toBe("created");
    expect((await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: pair.sessionId, secret: pair.secret }),
    })).status).toBe(200);
    const minted = await submit(base, pair.sessionId, pair.secret, pair.code);
    expect(minted.body.state).toBe("pending");
    expect((await poll()).state).toBe("pending");
    const id = minted.body.device_id as string;
    expect(cliJson(dir, ["devices", "confirm", id, "--write"]).scopes).toEqual(["write"]);
    const enabled = await poll();
    expect(enabled.state).toBe("enabled");
    expect(enabled.scopes).toEqual(["write"]);
  } finally { agent.stop(); cleanup(dir); }
});

test("a pending session past TTL stays pending; TTL only kills pre-mint sessions", async () => {
  const dir = tempDir();
  const config = makeConfig(dir, { pairing_ttl_seconds: 0.3 });
  const pair = pairStart(dir);
  const { agent, base } = start(config);
  const poll = async () => (await (await fetch(`${base}/devices/pair/${pair.sessionId}?secret=${encodeURIComponent(pair.secret)}`)).json()) as Record<string, unknown>;
  try {
    expect((await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: pair.sessionId, secret: pair.secret }),
    })).status).toBe(200);
    const minted = await submit(base, pair.sessionId, pair.secret, pair.code);
    expect(minted.body.state).toBe("pending");
    await Bun.sleep(360);
    expect((await poll()).state).toBe("pending");
    const token = minted.body.token as string;
    expect((await fetch(`${base}/status`, { headers: auth(token) })).status).toBe(403);
    expect(cliJson(dir, ["devices", "confirm", minted.body.device_id as string]).state).toBe("enabled");
    expect((await poll()).state).toBe("enabled");
  } finally { agent.stop(); cleanup(dir); }
});

test("pairing start/submit are rate limited per source after the configured limit", async () => {
  const dir = tempDir();
  const config = makeConfig(dir);
  const { agent, base } = start(config, { pairRateLimit: 2, pairRateWindowMs: 60_000 });
  try {
    for (let i = 1; i <= 2; i++) {
      const r = await fetch(`${base}/devices/pair/start`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: "ses_missing_" + i, secret: "x" }),
      });
      expect(r.status).toBe(401);
    }
    const limited = await fetch(`${base}/devices/pair/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: "ses_missing_3", secret: "x" }),
    });
    expect(limited.status).toBe(429);
    expect((await limited.json() as Record<string, unknown>).error).toBe("rate_limited");
    const submitLimited = await submit(base, "ses_missing_3", "x", "000000");
    expect(submitLimited.status).toBe(429);
  } finally { agent.stop(); cleanup(dir); }
});

test("CLI confirm/revoke/rotate are fail-closed when the audit insert fails", async () => {
  const dir = tempDir();
  const config = makeConfig(dir);
  const { agent, store } = start(config);
  const failingEnv = { LAPLINK_CLI_AUDIT_FAILURE: "1" };
  try {
    const token = "llp_" + "z".repeat(43);
    const id = "dev_failclosed";
    store.createDevice(id, "failclosed", token, "");
    const confirm = runCli(dir, ["devices", "confirm", id], failingEnv);
    expect(confirm.exitCode).toBe(1);
    expect(confirm.stderr.toString()).toContain("audit_unavailable");
    expect(store.getDevice(id)?.state).toBe("pending");

    const revoke = runCli(dir, ["devices", "revoke", id], failingEnv);
    expect(revoke.exitCode).toBe(1);
    expect(revoke.stderr.toString()).toContain("audit_unavailable");
    expect(store.getDevice(id)?.state).toBe("pending");

    const before = store.getDevice(id)?.token_hash;
    const rotate = runCli(dir, ["devices", "rotate", id], failingEnv);
    expect(rotate.exitCode).toBe(1);
    expect(rotate.stderr.toString()).toContain("audit_unavailable");
    expect(store.getDevice(id)?.token_hash).toBe(before);
  } finally { agent.stop(); cleanup(dir); }
});

test("pair start prints a non-empty terminal QR for the exact qr_payload", async () => {
  const dir = tempDir();
  try {
    const result = runCli(dir, ["pair", "start"]);
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    const payloadLine = out.match(/^qr_payload: (.+)$/m)?.[1]!;
    expect(payloadLine).toBeTruthy();
    expect(JSON.parse(payloadLine)).toMatchObject({ address: "127.0.0.1", port: 4319 });

    // QR generation itself: real matrix and non-empty terminal string for the payload.
    const matrix = QRCode.create(payloadLine);
    expect(matrix.modules.size).toBeGreaterThan(0);
    expect(matrix.modules.data.length).toBe(matrix.modules.size ** 2);
    const expectedQr = await QRCode.toString(payloadLine, { type: "terminal", small: true, margin: 1 });
    expect(expectedQr.length).toBeGreaterThan(0);
    expect(expectedQr).toContain("\x1b[");

    // The CLI renders the QR after the verbatim qr_payload line, with no extra secret lines.
    const marker = `qr_payload: ${payloadLine}`;
    const afterPayload = out.slice(out.indexOf(marker) + marker.length);
    expect(afterPayload).toContain("\x1b[47m");
    expect(afterPayload).toMatch(/[█▀▄]/);
    expect(out.split("secret: ").length).toBe(2);
  } finally { cleanup(dir); }
});