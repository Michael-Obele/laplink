import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as QRCode from "qrcode";
import { resolveProgram } from "../src/programs.ts";
import { HostHintResolver } from "../src/sftp.ts";
import { cleanup, makeConfig, runCli, tempDir } from "./helpers.ts";

// Injectable program seam: the fake prints tailscale status --json output on stdout.
function tailscaleStub(dir: string, script: string, name = "tailscale-stub"): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
}

function parsePairOutput(out: string) {
  const payloadLine = out.match(/^qr_payload: (.+)$/m)?.[1]!;
  return {
    sessionId: out.match(/^session_id: (\S+)$/m)?.[1]!,
    secret: out.match(/^secret: (\S+)$/m)?.[1]!,
    code: out.match(/^code: (\d{6})$/m)?.[1]!,
    appUrlLine: out.match(/^app_url: (\S+)$/m)?.[1],
    payloadLine,
    payload: JSON.parse(payloadLine) as Record<string, unknown>,
  };
}

test("HostHintResolver strips the trailing dot from Self.DNSName", () => {
  const dir = tempDir();
  try {
    const program = tailscaleStub(dir, `printf '%s' '{"Self":{"DNSName":"laptop.tailnet.ts.net."}}'`);
    expect(new HostHintResolver(program).resolve()).toEqual({ host: "laptop.tailnet.ts.net" });
  } finally { cleanup(dir); }
});

test("pair start derives the https MagicDNS app_url and encodes it in qr_payload and the terminal QR", async () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const program = tailscaleStub(dir, `printf '%s' '{"Self":{"DNSName":"laptop.tailnet.ts.net."}}'`);
    const result = runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program });
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    const parsed = parsePairOutput(out);

    expect(parsed.appUrlLine).toBe("https://laptop.tailnet.ts.net");
    expect(parsed.payload).toEqual({
      session_id: parsed.sessionId,
      secret: parsed.secret,
      address: "127.0.0.1",
      port: 4319,
      app_url: "https://laptop.tailnet.ts.net",
    });
    expect(result.stderr.toString()).not.toContain("Tailscale Serve");
    expect(out.split("secret: ").length).toBe(2);

    // The terminal QR is rendered from the exact qr_payload string, including app_url.
    const expectedQr = await QRCode.toString(parsed.payloadLine, { type: "terminal", small: true, margin: 1 });
    expect(out).toContain(expectedQr);
  } finally { cleanup(dir); }
});

test("pair start omits app_url and hints at Tailscale Serve when tailscale is absent or fails", () => {
  const dir = tempDir();
  makeConfig(dir);
  // A PATH with only the tools bun's launcher needs, and no tailscale binary.
  const emptyBin = join(dir, "empty-bin");
  mkdirSync(emptyBin, { recursive: true });
  for (const tool of ["sed", "dirname", "uname"]) {
    const real = resolveProgram(tool);
    if (real) symlinkSync(real, join(emptyBin, tool));
  }
  try {
    const cases: Array<[string, Record<string, string>]> = [
      ["no tailscale on PATH", { PATH: `${emptyBin}:${dirname(process.execPath)}` }],
      ["empty program seam", { LAPLINK_TAILSCALE_PROGRAM: "" }],
      ["missing program", { LAPLINK_TAILSCALE_PROGRAM: join(dir, "nonexistent-tailscale") }],
      ["status exits nonzero", { LAPLINK_TAILSCALE_PROGRAM: tailscaleStub(dir, "exit 1", "fail-stub") }],
      ["status prints invalid JSON", { LAPLINK_TAILSCALE_PROGRAM: tailscaleStub(dir, `printf '%s' 'not-json'`, "bad-json-stub") }],
      ["status has no DNSName", { LAPLINK_TAILSCALE_PROGRAM: tailscaleStub(dir, `printf '%s' '{"Self":{}}'`, "no-dns-stub") }],
    ];
    for (const [label, env] of cases) {
      const result = runCli(dir, ["pair", "start"], env);
      expect(result.exitCode).toBe(0);
      const out = result.stdout.toString();
      const parsed = parsePairOutput(out);
      expect(parsed.appUrlLine, label).toBeUndefined();
      expect("app_url" in parsed.payload, label).toBe(false);
      expect(parsed.payload, label).toEqual({
        session_id: parsed.sessionId,
        secret: parsed.secret,
        address: "127.0.0.1",
        port: 4319,
      });
      expect(result.stderr.toString(), label).toContain("Tailscale Serve");
      expect(result.stderr.toString(), label).not.toContain(parsed.secret);
    }
  } finally { cleanup(dir); }
});
