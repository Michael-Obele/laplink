import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as QRCode from "qrcode";
import { resolveProgram } from "../src/programs.ts";
import { HostHintResolver } from "../src/sftp.ts";
import { cleanup, makeConfig, runCli, tempDir } from "./helpers.ts";

// Injectable program seam: the fake dispatches on the tailscale subcommand.
function tailscaleStub(dir: string, script: string, name = "tailscale-stub"): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
}

const MAGICDNS = { Self: { DNSName: "node.tail7ca934.ts.net." } };

function serveStatusStub(dir: string, serve: unknown, status: unknown = MAGICDNS, name = "serve-stub"): string {
  return tailscaleStub(dir, [
    'case "$1" in',
    `  serve) printf '%s' '${JSON.stringify(serve)}' ;;`,
    `  status) printf '%s' '${JSON.stringify(status)}' ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join("\n"), name);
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

test("private Serve on :8443 wins over Funnel 443 and is encoded in qr_payload and QR", async () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const serve = {
      Web: {
        "node.tail7ca934.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:18923" } } },
        "node.tail7ca934.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4319" } } },
      },
      AllowFunnel: { "node.tail7ca934.ts.net:443": true },
    };
    const program = serveStatusStub(dir, serve);
    const result = runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program });
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    const parsed = parsePairOutput(out);
    expect(parsed.appUrlLine).toBe("https://node.tail7ca934.ts.net:8443");
    expect(parsed.payload).toEqual({
      session_id: parsed.sessionId,
      secret: parsed.secret,
      address: "127.0.0.1",
      port: 4319,
      app_url: "https://node.tail7ca934.ts.net:8443",
    });
    expect(result.stderr.toString()).not.toContain("Tailscale Serve");
    expect(out.split("secret: ").length).toBe(2);
    const expectedQr = await QRCode.toString(parsed.payloadLine, { type: "terminal", small: true, margin: 1 });
    expect(out).toContain(expectedQr);
  } finally { cleanup(dir); }
});

test("private Serve on 443 and localhost proxy targets resolve without an explicit port", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const cases: Array<[string, unknown, string]> = [
      [
        "bare host key with localhost proxy",
        { Web: { "node.tail7ca934.ts.net": { Handlers: { "/": { Proxy: "http://localhost:4319" } } } }, AllowFunnel: {} },
        "https://node.tail7ca934.ts.net",
      ],
      [
        "explicit :443 key with 127.0.0.1 proxy",
        { Web: { "node.tail7ca934.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4319" } } } }, AllowFunnel: { "node.tail7ca934.ts.net:443": false } },
        "https://node.tail7ca934.ts.net:443",
      ],
    ];
    for (const [label, serve, expected] of cases) {
      const program = serveStatusStub(dir, serve, MAGICDNS, "serve-443-stub");
      const result = runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program });
      expect(result.exitCode).toBe(0);
      const parsed = parsePairOutput(result.stdout.toString());
      expect(parsed.appUrlLine, label).toBe(expected);
      expect(parsed.payload.app_url, label).toBe(expected);
    }
  } finally { cleanup(dir); }
});

test("Funnel-enabled Serve target is skipped in favour of the MagicDNS fallback", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const serve = {
      Web: { "node.tail7ca934.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4319" } } } },
      AllowFunnel: { "node.tail7ca934.ts.net:8443": true },
    };
    const program = serveStatusStub(dir, serve);
    const result = runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program });
    expect(result.exitCode).toBe(0);
    const parsed = parsePairOutput(result.stdout.toString());
    expect(parsed.appUrlLine).toBe("https://node.tail7ca934.ts.net");
    expect(parsed.payload.app_url).toBe("https://node.tail7ca934.ts.net");
  } finally { cleanup(dir); }
});

test("no private Serve falls back to MagicDNS https without a port", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const cases: Array<[string, Record<string, string>]> = [
      ["serve status exits nonzero", { LAPLINK_TAILSCALE_PROGRAM: tailscaleStub(dir, 'case "$1" in serve) exit 1 ;; status) printf \'%s\' \'{"Self":{"DNSName":"node.tail7ca934.ts.net."}}\' ;; *) exit 1 ;; esac', "no-serve-stub") }],
      ["serve status has no Web", { LAPLINK_TAILSCALE_PROGRAM: serveStatusStub(dir, {}, MAGICDNS, "empty-serve-stub") }],
      ["serve status has unrelated proxy", { LAPLINK_TAILSCALE_PROGRAM: serveStatusStub(dir, { Web: { "node.tail7ca934.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:18923" } } } } }, MAGICDNS, "unrelated-serve-stub") }],
    ];
    for (const [label, env] of cases) {
      const result = runCli(dir, ["pair", "start"], env);
      expect(result.exitCode).toBe(0);
      const parsed = parsePairOutput(result.stdout.toString());
      expect(parsed.appUrlLine, label).toBe("https://node.tail7ca934.ts.net");
      expect(parsed.payload.app_url, label).toBe("https://node.tail7ca934.ts.net");
      expect(result.stderr.toString(), label).not.toContain("Tailscale Serve");
    }
  } finally { cleanup(dir); }
});
