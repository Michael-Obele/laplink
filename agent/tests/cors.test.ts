import { expect, test } from "bun:test";
import { auth, cleanup, makeConfig, seedDevice, start, tempDir } from "./helpers.ts";

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await Bun.sleep(10);
  }
  return predicate();
}

test("CORS: OPTIONS preflight from Capacitor localhost origins returns 204 with restricted allow headers", async () => {
  const dir = tempDir();
  const { agent, base } = start(makeConfig(dir));
  try {
    for (const origin of ["https://localhost", "http://localhost"]) {
      const response = await fetch(`${base}/status`, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "authorization,content-type",
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
      expect(response.headers.get("vary")).toBe("Origin");
      expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, OPTIONS");
      expect(response.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
      expect(Number(response.headers.get("access-control-max-age"))).toBeGreaterThan(0);
      expect(Number(response.headers.get("access-control-max-age"))).toBeLessThanOrEqual(86400);
    }
  } finally { agent.stop(); cleanup(dir); }
});

test("CORS: PUT preflight from https://localhost allows chunked upload method", async () => {
  const dir = tempDir();
  const { agent, base } = start(makeConfig(dir));
  try {
    const response = await fetch(`${base}/files/uploads/test-id/0`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://localhost",
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://localhost");
    expect(response.headers.get("access-control-allow-methods")).toContain("PUT");
    expect(response.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
    expect(response.headers.get("vary")).toBe("Origin");
  } finally { agent.stop(); cleanup(dir); }
});

test("CORS: GET from Capacitor localhost origins carries the allow header, including auth errors", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["read"], "phone");

    for (const origin of ["https://localhost", "http://localhost"]) {
      const ok = await fetch(`${base}/status`, { headers: { ...auth(device.token), Origin: origin } });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("access-control-allow-origin")).toBe(origin);
      expect(ok.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, OPTIONS");
      expect(ok.headers.get("vary")).toBe("Origin");

      const denied = await fetch(`${base}/status`, { headers: { Origin: origin } });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("access-control-allow-origin")).toBe(origin);
      expect(denied.headers.get("vary")).toBe("Origin");
    }

    const ios = await fetch(`${base}/devices`, { headers: { ...auth(device.token), Origin: "capacitor://localhost" } });
    expect(ios.status).toBe(200);
    expect(ios.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
  } finally { agent.stop(); cleanup(dir); }
});

test("CORS: unknown origin gets no allow header on normal responses or preflight", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"], "phone");

    const get = await fetch(`${base}/status`, { headers: { ...auth(device.token), Origin: "https://evil.example" } });
    expect(get.status).toBe(200);
    expect(get.headers.get("access-control-allow-origin")).toBeNull();

    const denied = await fetch(`${base}/status`, { headers: { Origin: "https://evil.example" } });
    expect(denied.status).toBe(401);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();

    const preflight = await fetch(`${base}/status`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.headers.get("access-control-allow-methods")).toBeNull();
  } finally { agent.stop(); cleanup(dir); }
});

test("CORS: request without Origin works normally", async () => {
  const dir = tempDir();
  const { agent, base, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["read"], "phone");
    const response = await fetch(`${base}/status`, { headers: auth(device.token) });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("vary")).toBe("Origin");
    expect(((await response.json()) as Record<string, unknown>).agent).toBeDefined();
  } finally { agent.stop(); cleanup(dir); }
});

test("CORS: WebSocket upgrades for /ws/metrics and /ws/terminal still work", async () => {
  const dir = tempDir();
  const { agent, store } = start(makeConfig(dir));
  try {
    const device = seedDevice(store, ["control"], "phone");
    const frames: Array<Record<string, unknown>> = [];
    const metrics = new WebSocket(`ws://127.0.0.1:${agent.server.port}/ws/metrics`);
    const opened = new Promise<void>((resolve, reject) => {
      metrics.onopen = () => resolve();
      metrics.onerror = () => reject(new Error("metrics websocket open failed"));
    });
    metrics.onmessage = (event) => {
      try { frames.push(JSON.parse(String(event.data)) as Record<string, unknown>); } catch { /* ignore */ }
    };
    await opened;
    metrics.send(JSON.stringify({ type: "auth", token: device.token }));
    expect(await waitFor(() => frames.some((f) => typeof f.seq === "number"), 3000)).toBe(true);
    metrics.close();

    const terminal = new WebSocket(`ws://127.0.0.1:${agent.server.port}/ws/terminal`);
    const termOpened = new Promise<void>((resolve, reject) => {
      terminal.onopen = () => resolve();
      terminal.onerror = () => reject(new Error("terminal websocket open failed"));
    });
    const termFrames: Array<Record<string, unknown>> = [];
    terminal.onmessage = (event) => {
      try { termFrames.push(JSON.parse(String(event.data)) as Record<string, unknown>); } catch { /* ignore */ }
    };
    await termOpened;
    terminal.send(JSON.stringify({ type: "auth", token: device.token }));
    terminal.send(JSON.stringify({ type: "open", cols: 80, rows: 24 }));
    expect(await waitFor(() => termFrames.some((f) => f.type === "opened"), 3000)).toBe(true);
    terminal.close();
  } finally { agent.stop(); cleanup(dir); }
});
