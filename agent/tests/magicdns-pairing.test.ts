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

const MAGICDNS_STATUS = JSON.stringify({ Self: { DNSName: "node.tail7ca934.ts.net." } });

function serveStatusStub(dir: string, serve: unknown, name = "serve-stub"): string {
  return tailscaleStub(dir, [
    'case "$1" in',
    `  serve) printf '%s' '${JSON.stringify(serve)}' ;;`,
    `  status) printf '%s' '${MAGICDNS_STATUS}' ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join("\n"), name);
}

function serveFor(hostPort: string, proxy = "http://127.0.0.1:4319", allowFunnel: Record<string, boolean> = {}) {
  return { Web: { [hostPort]: { Handlers: { "/": { Proxy: proxy } } } }, AllowFunnel: allowFunnel };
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

function expectOmitted(result: ReturnType<typeof runCli>, label: string): ReturnType<typeof parsePairOutput> {
  expect(result.exitCode, label).toBe(0);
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
  expect(out.split("secret: ").length, label).toBe(2);
  expect(result.stderr.toString(), label).toContain("Tailscale Serve");
  expect(result.stderr.toString(), label).not.toContain(parsed.secret);
  return parsed;
}

test("HostHintResolver strips the trailing dot from Self.DNSName", () => {
  const dir = tempDir();
  try {
    const program = tailscaleStub(dir, `printf '%s' '{"Self":{"DNSName":"laptop.tailnet.ts.net."}}'`);
    expect(new HostHintResolver(program).resolve()).toEqual({ host: "laptop.tailnet.ts.net" });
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
      expectOmitted(runCli(dir, ["pair", "start"], env), label);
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

test("private Serve on 443 and valid port boundaries resolve for .ts.net hosts", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const cases: Array<[string, unknown, string]> = [
      ["bare host key with localhost proxy", serveFor("node.tail7ca934.ts.net", "http://localhost:4319"), "https://node.tail7ca934.ts.net"],
      ["explicit :443 key with 127.0.0.1 proxy", serveFor("node.tail7ca934.ts.net:443", "http://127.0.0.1:4319", { "node.tail7ca934.ts.net:443": false }), "https://node.tail7ca934.ts.net:443"],
      ["minimum port 1", serveFor("node.tail7ca934.ts.net:1"), "https://node.tail7ca934.ts.net:1"],
      ["maximum port 65535", serveFor("node.tail7ca934.ts.net:65535"), "https://node.tail7ca934.ts.net:65535"],
    ];
    for (const [label, serve, expected] of cases) {
      const program = serveStatusStub(dir, serve, "serve-ok-stub");
      const result = runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program });
      expect(result.exitCode, label).toBe(0);
      const parsed = parsePairOutput(result.stdout.toString());
      expect(parsed.appUrlLine, label).toBe(expected);
      expect(parsed.payload.app_url, label).toBe(expected);
      expect(result.stderr.toString(), label).not.toContain("Tailscale Serve");
    }
  } finally { cleanup(dir); }
});

test("Funnel-enabled or other-app Serve on 443 omits app_url without a MagicDNS fallback", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const cases: Array<[string, unknown]> = [
      ["Funnel on 443 for another app", { Web: { "node.tail7ca934.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:18923" } } } }, AllowFunnel: { "node.tail7ca934.ts.net:443": true } }],
      ["Funnel on :8443 pointing at the agent", serveFor("node.tail7ca934.ts.net:8443", "http://127.0.0.1:4319", { "node.tail7ca934.ts.net:8443": true })],
    ];
    for (const [label, serve] of cases) {
      const program = serveStatusStub(dir, serve, "funnel-stub");
      expectOmitted(runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program }), label);
    }
  } finally { cleanup(dir); }
});

test("no private Serve entry omits app_url even when status --json has a MagicDNS name", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const cases: Array<[string, string]> = [
      ["serve status exits nonzero", 'case "$1" in serve) exit 1 ;; status) printf \'%s\' \'{"Self":{"DNSName":"node.tail7ca934.ts.net."}}\' ;; *) exit 1 ;; esac'],
    ];
    for (const [label, script] of cases) {
      const program = tailscaleStub(dir, script, "no-serve-stub");
      expectOmitted(runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program }), label);
    }
    const serveCases: Array<[string, unknown]> = [
      ["serve status has no Web", {}],
      ["serve status has unrelated proxy", serveFor("node.tail7ca934.ts.net:8443", "http://127.0.0.1:18923")],
    ];
    for (const [label, serve] of serveCases) {
      const program = serveStatusStub(dir, serve, "empty-serve-stub");
      expectOmitted(runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program }), label);
    }
  } finally { cleanup(dir); }
});

test("non-.ts.net Serve hosts and invalid ports are rejected", () => {
  const dir = tempDir();
  makeConfig(dir);
  try {
    const invalid: Array<[string, string]> = [
      ["foreign host", "evil.example.com:8443"],
      ["ts.net as a suffix only", "node.tail7ca934.ts.net.evil.com:8443"],
      ["uppercase host", "NODE.TAIL7CA934.TS.NET:8443"],
      ["userinfo in host", "user@node.tail7ca934.ts.net:8443"],
      ["port 99999", "node.tail7ca934.ts.net:99999"],
      ["port 65536", "node.tail7ca934.ts.net:65536"],
      ["port 0", "node.tail7ca934.ts.net:0"],
    ];
    for (const [label, hostPort] of invalid) {
      const program = serveStatusStub(dir, serveFor(hostPort), "invalid-serve-stub");
      expectOmitted(runCli(dir, ["pair", "start"], { LAPLINK_TAILSCALE_PROGRAM: program }), label);
    }
  } finally { cleanup(dir); }
});
