# Laplink agent

The laptop side of Laplink. A Bun service bound to `127.0.0.1:4319` that serves the app shell, the metric stream, terminal sessions, power actions, speed tests, the paired-device file API and the audit log. All state lives in a local SQLite file.

## Run it

From this directory:

```
bun src/index.ts          # start the service on loopback:4319
bun run dev               # same, with --watch
bun test                  # run the test suite
bun run check             # TypeScript, no emit
```

`LAPLINK_PORT` overrides the port. `LAPLINK_CONFIG` points at a different config file. The default config is `./laplink.json` and the default database is `./laplink.db`.

## Static app files

The agent serves the controller build. It resolves the static folder in
this order, and the first directory containing `index.html` wins:

1. An explicit `staticDir` start option (tests and embedded use).
2. The `LAPLINK_STATIC_DIR` environment variable.
3. `static/` beside the executable, then `static/` beside the
   executable's directory. For the documented install
   (`~/.local/bin/laplink`), that second path is `~/.local/static`,
   where `packaging/install.sh` copies the controller build.
4. The checkout layout relative to `src/index.ts`, i.e.
   `agent/static`.

In a source run `process.execPath` is the `bun` binary, so steps 3
normally have no `index.html` and fall through to step 4. If no
candidate contains `index.html`, `GET /` and the SPA fallback return
`503 shell_missing`; the API routes, including `/status`, are
unaffected.

The HTTP surface is the full Laplink architecture table. Everything except the static app files and the pairing endpoints needs a bearer token from a confirmed device. Read routes need the `read` scope. File writes, uploads and trash need `write`. The terminal WebSocket, power endpoints and speed-test trigger need `control`. Metrics events such as `speedtest_result` are broadcast to `/ws/metrics` clients.

## Config

`laplink.json` is hand edited or written by the CLI. A token request never writes it. Example:

```json
{
  "roots": [{ "id": "docs", "path": "/home/me/Documents" }],
  "write_roots": [{ "id": "drop", "path": "/home/me/Dropbox" }],
  "scopes_at_confirm": ["read"],
  "db_path": "./laplink.db",
  "pairing_ttl_seconds": 300,
  "metrics_tick_seconds": 1,
  "metrics_ring_samples": 3600,
  "inhibit_sleep": false,
  "terminal_max_sessions": 3,
  "terminal_idle_seconds": 1800,
  "power_enabled": false,
  "speedtest_program": ""
}
```

Root ids are stable. Do not rename one after devices have paired. Canonical roots may not overlap or nest; the agent refuses to start with `config_overlapping_roots`, and so does `roots add`. With no roots, file routes return `no_roots_configured`, but `/status` still works.

Device tokens are 32 random bytes encoded base64url with an `llp_` prefix. Only a SHA-256 hash is stored at rest. A token minted by pairing stays `pending` and unlocks nothing until a human confirms it at the PC terminal.

## PC CLI

No network calls. It reads and writes the config file and the database directly.

```
bun src/cli.ts admin roots add <id> <path> [--write]
bun src/cli.ts admin roots list
bun src/cli.ts admin roots remove <id>
bun src/cli.ts admin pair start
bun src/cli.ts admin devices list
bun src/cli.ts admin devices confirm <id> [--read] [--write] [--control]
bun src/cli.ts admin devices revoke <id>
bun src/cli.ts admin devices rotate <id>
bun src/cli.ts admin trash list
bun src/cli.ts admin trash purge
bun src/cli.ts admin sftp sync
bun src/cli.ts admin sftp key show
bun src/cli.ts admin sftp key rotate
bun src/cli.ts admin doctor
```

`sftp sync` generates the sidecar config from the current roots (one folder per root id, read-only roots read-only, key-only auth, password auth and web admin UI disabled) and records the roots fingerprint; it is idempotent, and hand edits to the generated file are overwritten. The sidecar binary itself is not bundled or installed by the CLI: installing it, binding it to the tailnet address on port 2222, and transferring the key printed once by `sftp key show` to the phone client are human steps (see ACCEPTANCE.md in the repo root). Until a sync runs, `/status` reports `agent.sftp.state` as `not_configured`; after a roots change without syncing it reports `drifted`.

`pair start` prints a QR payload as text, a six digit code and the pairing secret. The QR text carries the session id, secret, address `127.0.0.1` and port `4319`. There is no QR image dependency.

`devices confirm` is the only way to enable a device or grant scopes. With no scope flags it grants `read`. A wrong code attempt one through four is counted; the fifth kills the session. Sessions expire after `pairing_ttl_seconds` (default 300 seconds).

`power enable` flips `power_enabled` to true so power endpoints actually spawn. The default, `power disable`, is dry run: the endpoint answers 200 with the exact argv and spawns nothing. `power status` prints the current value. Reboot and shutdown also need `{"confirm":"confirm"}` in the POST body.

## What is where

- `src/index.ts` starts the service and routes HTTP and WebSockets.
- `src/config.ts` loads and validates config and canonical roots.
- `src/store.ts` owns the SQLite schema and all reads and writes.
- `src/auth.ts` resolves a bearer token to a device, state and scope.
- `src/index.ts` also holds the pairing handshake and device endpoints.
- `src/pathjail.ts` resolves wire paths inside a canonical root.
- `src/files.ts` implements the file API.
- `src/routes.ts` holds the explicit full architecture route allowlist for the route test.
- `src/terminal.ts` owns terminal sessions: PTYs, the in-memory output ring, reattach, caps, idle and revocation.
- `src/power.ts` resolves the exact power argv arrays and the lock fallback.
- `src/speedtest.ts` runs one speed test at a time, parses JSON or text output and broadcasts the result event.
- `src/programs.ts` resolves commands and the login shell without a shell.
- `src/cli.ts` is the PC admin CLI.
- `tests/` runs everything against ephemeral ports and temporary directories.

## Safety notes

The agent binds loopback only. Exposure to the phone is decided outside this process. Every mutation writes its audit row first in the same transaction; if the audit insert fails the mutation is refused with `audit_unavailable`. Paths with `..`, absolute paths, backslashes, reserved names and symlinks out of a root are refused with `path_outside_root` and audit-logged.

Terminal frame content, input or output, is never written to disk or logs. The output ring is memory only, and the audit row records only the session id, device id, times, close reason and byte counts. Sudo prompts are ordinary terminal text; the agent has no password field and no special password handling. Child shells lose `LAPLINK_*` variables and any variable containing TOKEN, SECRET or PASSWORD. Power endpoints are dry run until the owner runs `laplink admin power enable` on the laptop. All spawns use argv arrays; no shell is used to build a command.