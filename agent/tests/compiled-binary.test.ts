import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, makeConfig, tempDir, writeFile } from "./helpers.ts";

const AGENT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(AGENT_ROOT, "..");
const FIXTURE_HTML = "<!doctype html><html><body>compiled-fixture-shell</body></html>";

function freePort(): number {
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {}, open() {}, close() {} },
  });
  const port = probe.port;
  probe.stop();
  return port;
}

async function stopProc(proc: ReturnType<typeof Bun.spawn> | null): Promise<void> {
  if (!proc) return;
  try { proc.kill("SIGTERM"); } catch { /* already gone */ }
  const exited = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(5000).then(() => false),
  ]);
  if (!exited) {
    try { proc.kill("SIGKILL"); } catch { /* already gone */ }
    await Promise.race([proc.exited.catch(() => undefined), Bun.sleep(3000)]);
  }
}

async function waitForStatus(base: string, proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error("compiled agent exited early with code " + proc.exitCode);
    try {
      const res = await fetch(base + "/status");
      await res.text();
      return;
    } catch { /* not listening yet */ }
    await Bun.sleep(100);
  }
  throw new Error("compiled agent did not answer on " + base + " within 15s");
}

function bootBinary(binary: string, configPath: string, port: number): ReturnType<typeof Bun.spawn> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.LAPLINK_STATIC_DIR;
  env.LAPLINK_CONFIG = configPath;
  env.LAPLINK_PORT = String(port);
  return Bun.spawn([binary], { cwd: REPO_ROOT, env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

test("compiled binary serves static beside the binary and 503s without it", async () => {
  const root = tempDir("laplink-compiled-");
  // Binary in its own subdir so both execPath candidates stay inside the
  // test-controlled temp root: beside-binary = <root>/bin/static,
  // parent = <root>/static. Neither can leak to the shared $TMPDIR/static.
  const binary = join(root, "bin", "laplink");
  const staticDir = join(root, "bin", "static");
  const parentStaticDir = join(root, "static");
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  try {
    mkdirSync(dirname(binary), { recursive: true });
    const compiled = Bun.spawn([
      "bun", "build", "--compile", "agent/src/index.ts", "--outfile", binary,
    ], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
    const compileExit = await compiled.exited;
    expect(compileExit).toBe(0);
    expect(existsSync(binary)).toBe(true);

    const config = makeConfig(root);
    const configPath = join(root, "laplink.json");
    expect(config.db_path).toBe(join(root, "agent.db"));

    // Fixture static/ beside the compiled binary.
    writeFile(join(staticDir, "index.html"), FIXTURE_HTML);
    writeFile(join(staticDir, "app.js"), "console.log('compiled fixture');\n");

    const port1 = freePort();
    const base1 = "http://127.0.0.1:" + port1;
    proc = bootBinary(binary, configPath, port1);
    await waitForStatus(base1, proc);

    const home = await fetch(base1 + "/");
    expect(home.status).toBe(200);
    expect(await home.text()).toBe(FIXTURE_HTML);

    const asset = await fetch(base1 + "/app.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("compiled fixture");

    await stopProc(proc);
    proc = null;

    // Without the static dir: GET / is the visible 503, /status still answers.
    // The parent candidate (<root>/static) is never created by this test;
    // assert its absence so no candidate outside the temp root can be picked up.
    rmSync(staticDir, { recursive: true, force: true });
    expect(existsSync(parentStaticDir)).toBe(false);
    const port2 = freePort();
    const base2 = "http://127.0.0.1:" + port2;
    proc = bootBinary(binary, configPath, port2);
    await waitForStatus(base2, proc);

    const missing = await fetch(base2 + "/");
    expect(missing.status).toBe(503);
    expect(((await missing.json()) as { error?: string }).error).toBe("shell_missing");

    const statusRes = await fetch(base2 + "/status");
    expect(statusRes.status).toBe(401);
    expect(((await statusRes.json()) as { error?: string }).error).toBe("unauthenticated");
  } finally {
    await stopProc(proc);
    cleanup(root);
  }
}, 120_000);
