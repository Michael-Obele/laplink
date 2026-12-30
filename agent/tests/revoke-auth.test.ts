import { expect, test } from "bun:test";
import { auth, cleanup, makeConfig, seedDevice, start, tempDir } from "./helpers.ts";

test("F18: a read-scoped device cannot revoke another device", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const reader = seedDevice(store, ["read"], "reader");
    const owner = seedDevice(store, ["control"], "owner-control-phone");

    const response = await fetch(`${base}/devices/${owner.id}/revoke`, {
      method: "POST",
      headers: auth(reader.token),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as Record<string, unknown>).error).toBe("insufficient_scope");

    expect(store.getDevice(owner.id)?.state).toBe("enabled");
    expect((await fetch(`${base}/status`, { headers: auth(owner.token) })).status).toBe(200);
    expect(store.getDevice(reader.id)?.state).toBe("enabled");
  } finally { agent.stop(); cleanup(dir); }
});

test("F18: a read-scoped device can revoke itself", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const reader = seedDevice(store, ["read"], "reader");

    const response = await fetch(`${base}/devices/${reader.id}/revoke`, {
      method: "POST",
      headers: auth(reader.token),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: reader.id, revoked: true });
    expect(store.getDevice(reader.id)?.state).toBe("revoked");
    const after = await fetch(`${base}/status`, { headers: auth(reader.token) });
    expect(after.status).toBe(401);
    expect(((await after.json()) as Record<string, unknown>).error).toBe("unauthenticated");
  } finally { agent.stop(); cleanup(dir); }
});

test("F18: a control-scoped device can revoke another device", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const admin = seedDevice(store, ["control"], "admin");
    const target = seedDevice(store, ["read"], "target");

    const response = await fetch(`${base}/devices/${target.id}/revoke`, {
      method: "POST",
      headers: auth(admin.token),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: target.id, revoked: true });
    expect(store.getDevice(target.id)?.state).toBe("revoked");
    expect((await fetch(`${base}/status`, { headers: auth(target.token) })).status).toBe(401);
    expect((await fetch(`${base}/status`, { headers: auth(admin.token) })).status).toBe(200);
  } finally { agent.stop(); cleanup(dir); }
});
