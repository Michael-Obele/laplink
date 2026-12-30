# Laplink

Your laptop reports to your phone while you are away from it: live battery,
CPU, memory, disk and network numbers streamed every second, files in
folders you allow (in the app, and over SFTP), and a real terminal on the
laptop you can type commands into, including `sudo`. Look at the laptop's
state from the phone, move files, and drive the machine without walking
back to it.

Laplink is a small Bun service (the agent) on the laptop plus two clients:
the phone app (the controller) and a Linux desktop app. The agent binds
to loopback only and serves the phone app itself; exposure to the phone
is decided outside the agent (Tailscale Serve by default, costing $0
setup; see Safety). The phone app is one static SvelteKit build: a web
app in any browser, wrapped with Capacitor as the Android app (Android
only, no iOS build exists). The desktop app is a Tauri v2 shell for
Linux. SFTP is served by
a separate sidecar on the tailnet port 2222, never through the app path.

- `agent/` the laptop service: metrics stream, file API, terminal, power,
  speed test, pairing, audit log. See `agent/README.md`.
- `controller/` the phone/browser app, built with Material 3 Expressive and wrapped with Capacitor for Android. See `controller/README.md` and `controller/DESIGN.md`.
- `desktop/` the Linux desktop app: Tauri v2 shell with shadcn-svelte components, talking to the same agent on loopback. See `desktop/README.md` and `desktop/DESIGN.md`.
- `packaging/` Linux systemd user service: install, uninstall, support.
- `scripts/journey.ts` scripted local acceptance journey (see
  ACCEPTANCE.md). `ACCEPTANCE.md` scores every promise below against
  evidence and lists what only a human can still verify.
- `LICENCES.md` dependency licences, generated from package metadata.

## Quickstart (local, on the laptop)

You need Bun. From a checkout of this repo:

1. Create the config once at `~/.config/laplink/config.json` (example
   below; replace the paths, create the folders first). Root ids are
   stable: do not rename one after devices have paired.
2. Build the app the agent serves:

   ```
   cd controller && bun run build:agent && cd ..
   ```

3. Run the agent (loopback port 4319; `LAPLINK_PORT` overrides):

   ```
   cd agent && LAPLINK_CONFIG=$HOME/.config/laplink/config.json bun src/index.ts
   ```

   Or build the compiled server binary and install it as a user service
   (`packaging/README.md` has the full steps): `bun build --compile
   agent/src/index.ts --outfile packaging/dist/laplink`, then
   `packaging/install.sh packaging/dist/laplink`. The compiled binary is
   the server only; every admin command below runs from the checkout
   with Bun as `bun agent/src/cli.ts admin ...` from the repo root, and
   needs no network. `install.sh` copies the binary, the unit, and
   the controller build to `~/.local/static` (beside the binary's
   `bin` directory; the build comes from `agent/static`, produced
   by `bun run build:agent` in `controller/`, and `install.sh`
   aborts if that build is missing). The binary resolves its static
   folder in this order, first directory containing `index.html`
   wins: `LAPLINK_STATIC_DIR`, then `static/` beside the binary
   (and beside its directory, which is `~/.local/static` for the
   documented `~/.local/bin/laplink` install), then the checkout
   `agent/static` layout. If none has `index.html`, `GET /`
   returns `503 shell_missing` while the API and `/status` still
   answer. Running from the checkout as in step 3 serves the app
   today.

4. Health check (prints one PASS/WARN/FAIL line per check, exits 0
   unless a check fails, never prints secrets):

   ```
   bun agent/src/cli.ts admin doctor --config ~/.config/laplink/config.json
   ```

5. Reach the app from the phone. Publish loopback 4319 on your tailnet
   with Tailscale Serve (tailnet only, never Funnel):

   ```
   tailscale serve --bg --https=443 http://127.0.0.1:4319
   ```

   Read the MagicDNS name from `tailscale status --json` (`Self.DNSName`)
   and log both laptop and phone into the same tailnet. Install the
   unsigned Android debug APK from the releases page, or build it with
   `cd controller && bun run build && bunx cap sync`, then
   `cd android && ./gradlew assembleDebug` (the APK lands in
   `android/app/build/outputs/apk/debug/`). Android only, no iOS build.
   For USB trials without Tailscale, `adb reverse tcp:4319 tcp:4319`
   and open `http://127.0.0.1:4319/` on the phone instead.

6. Pair the phone. In the app's Pair screen, set Agent base URL to your
   `https://<magicdns>` address (or `http://127.0.0.1:4319` over USB),
   then on the laptop run:

   ```
   bun agent/src/cli.ts admin pair start --config ~/.config/laplink/config.json
   ```

   In the app, tap Scan QR and point the camera at the QR printed by
   the CLI, or paste the whole `qr_payload` line. Tap Start pairing,
   enter the six-digit code and tap Submit code. On the laptop
   confirm scopes (the confirm step is the only place scopes are
   granted; no flags means read-only):

   ```
   bun agent/src/cli.ts admin devices confirm <device-id> --read --write --control --config ~/.config/laplink/config.json
   ```

   Scopes: `read` (status, metrics, file reads), `write` (uploads,
   mkdir, rename, trash), `control` (terminal, power, speed test).
   Grant `control` only to your own phone. The app does not publish root
   ids over HTTP, so type your root id in Settings under Read root ids
   and Write root ids before using Files. List devices with
   `bun agent/src/cli.ts admin devices list --config ...`. Revoke or
   rotate any time with `bun agent/src/cli.ts admin devices
   revoke|rotate <device-id> --config ...`.

### Config example

```json
{
  "roots": [{ "id": "docs", "path": "/home/you/Documents" }],
  "write_roots": [{ "id": "drop", "path": "/home/you/Dropbox" }],
  "scopes_at_confirm": ["read"],
  "db_path": "/home/you/.config/laplink/laplink.db",
  "pairing_ttl_seconds": 300,
  "metrics_tick_seconds": 1,
  "metrics_ring_samples": 3600,
  "inhibit_sleep": false,
  "terminal_max_sessions": 3,
  "terminal_idle_seconds": 1800,
  "power_enabled": false,
  "speedtest_program": "",
  "sftp_enabled": false,
  "sftp_port": 2222,
  "sftp_user": "laplink",
  "sftp_sidecar": "sftpgo",
  "sftp_config_path": "/home/you/.config/laplink/sftpgo.json",
  "sftp_key_dir": "/home/you/.config/laplink/sftp-keys"
}
```

Notes: `db_path` is used exactly as written, so an absolute path is
safer under a service. `power_enabled` stays `false` (dry run) until
you deliberately run `bun agent/src/cli.ts admin power enable
--config ...`. `speedtest_program` blank or absent means find
`speedtest` on PATH; if no program is found, the app shows the
unavailable state. `inhibit_sleep` true makes the agent hold a systemd
sleep inhibitor so closing the lid darkens the screen without
suspending. Add roots with
`bun agent/src/cli.ts admin roots add <id> <path> [--write] --config
...`, not by editing tokens. Canonical roots may not overlap or nest.

## Safety rules

- The agent binds `127.0.0.1` only. Nothing here opens a port to a
  network; exposure is Tailscale Serve or an Access-gated tunnel, one
  path at a time. No port forwarding, no Funnel. SFTP never touches
  the public internet: tailnet devices only, port 2222.
- A terminal reached from the phone is the laptop user account.
  `control` is a separate scope granted only at the PC terminal,
  revocable in one step; every session is audit logged by time and
  device, never by what you typed.
- Sudo: passwords belong only at a sudo prompt; the agent stores and
  logs none. Type the password into the terminal's own sudo prompt
  exactly as at the laptop keyboard (sudo disables echo there). The
  app has no password field and never asks for one.
- Power buttons are dry run by default: with `power_enabled` false the
  endpoint returns the exact argv and spawns nothing. Reboot and
  shutdown also need the typed word `confirm`. Enable real spawns
  only deliberately, on the laptop, with `admin power enable`.
- File access is jailed to the allowlisted roots above. Paths that
  escape a root (including symlinks out) are refused and audit logged;
  every mutation writes its audit row first and is refused if that
  fails. Device tokens are stored only as hashes; rotating a token
  kills the old one at once, revoking kills it on the next request.
- SFTP is key-only (password login disabled, web admin UI disabled in
  the generated config). `admin sftp key show` prints the private key
  once, on the laptop screen: transfer it to your phone SFTP client
  yourself and never paste it into chat or the app.

## SFTP setup (parked human steps, summary)

The sidecar binary is not bundled and nothing here installs it. The
human steps are: approve installing the sidecar (SFTPGo is the default
pick; the system OpenSSH internal-sftp is the alternative candidate,
see ACCEPTANCE.md), run `bun agent/src/cli.ts admin sftp sync --config
...` to generate its config from the roots, run `admin sftp key show`
and transfer the key yourself, start the sidecar bound to the laptop
tailnet address on port 2222 only (verify with `ss -tlnp`), and prove
key login works and password login is refused. Until a sync has run,
settings report `not_configured`; change a root without syncing and
they report the named drift state instead of silently serving the old
mapping. Exact checklist: ACCEPTANCE.md.

## Downloads

The source is at `https://github.com/Michael-Obele/laplink`. Unsigned
builds are on the releases page at
`https://github.com/Michael-Obele/laplink/releases`: the compiled Linux
agent binary, the static app bundle it serves, and the Android debug APK
(Android only, no iOS build). Build from source for daily use; unsigned
artifacts are for local trials.

## Support statement

Linux is the verified target: the metric readers use Linux kernel
files (`/proc`, `/sys`), hosting is a systemd user unit, and the test
suites plus a compiled-binary smoke run on Linux back that claim. No
macOS or Windows machine has produced evidence, so no support is
claimed there: on those systems the readers are expected to return
null plus a named reason (for example battery `no_battery`, CPU
`cpu_stat_unreadable`) rather than invented numbers. The per-field
table is in `packaging/SUPPORT.md`.

## Uninstall

`packaging/uninstall.sh` disables the user service and removes the
unit, the binary, and the installed static app in `~/.local/static`;
your config and database in `~/.config/laplink` stay unless you pass
`--purge-data`. See `packaging/README.md` section 6.