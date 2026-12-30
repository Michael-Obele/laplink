# Laplink packaging (Linux, systemd user service)

Linux is the verified target. See [SUPPORT.md](./SUPPORT.md) for what is
and is not claimed on macOS and Windows. Everything here runs as the
logged-in user; no step in this folder needs elevation.

## 1. Build the agent binary

From the repository root:

    bun build --compile agent/src/index.ts --outfile packaging/dist/laplink

That produces one binary for the machine you build on. There is no
cross-compiled artifact in this folder.

Build the app the agent serves before installing, so `agent/static`
exists for the install copy:

    cd controller && bun run build:agent

## 2. Create the config

The service reads `%h/.config/laplink/config.json`. Create it before the
first start:

    mkdir -p ~/.config/laplink

Minimal shape (replace the paths):

    {
      "roots": [{ "id": "docs", "path": "/home/you/Documents" }],
      "write_roots": [],
      "scopes_at_confirm": ["read"],
      "db_path": "/home/you/.config/laplink/laplink.db",
      "pairing_ttl_seconds": 300,
      "metrics_tick_seconds": 1,
      "metrics_ring_samples": 3600,
      "inhibit_sleep": false,
      "terminal_max_sessions": 3,
      "terminal_idle_seconds": 1800,
      "power_enabled": false,
      "speedtest_program": ""
    }

Notes:

- `power_enabled` stays `false` (dry run) until you deliberately run
  `bun agent/src/cli.ts admin power enable --config ~/.config/laplink/config.json`.
- `db_path` is used exactly as written. Relative paths resolve against
  the service working directory, so an absolute path is safer.
- Add roots later with the admin CLI (section 4), not by editing tokens.

## 3. Install as a user service

    packaging/install.sh packaging/dist/laplink

The script copies the binary to `~/.local/bin/laplink`, the unit to
`~/.config/systemd/user/laplink.service`, and the controller build
from `agent/static` to `~/.local/static` (fresh copy; it aborts if
`agent/static/index.html` is missing). It reloads the user manager and
enables the service now. It aborts if there is no systemd user session
on this machine. The unit's `ExecStart=%h/.local/bin/laplink` matches
that destination; change both together if you move the binary.

Check it:

    systemctl --user status laplink.service
    journalctl --user -u laplink.service

## 4. Admin CLI (runs from a checkout)

The compiled binary is the agent server entry only. Admin commands run
from a Laplink checkout with Bun; they read and write the same config
and database files directly, with no network calls:

    bun agent/src/cli.ts admin roots list --config ~/.config/laplink/config.json
    bun agent/src/cli.ts admin pair start --config ~/.config/laplink/config.json
    bun agent/src/cli.ts admin devices confirm <id> --read --config ~/.config/laplink/config.json
    bun agent/src/cli.ts admin doctor --config ~/.config/laplink/config.json

`doctor` prints one `PASS`/`WARN`/`FAIL` line per check (config, database,
loopback port, roots, speed test program, SFTP sync state, Tailscale) and
exits 0 unless a check fails. It never prints tokens or keys.

## 5. Verify

After pairing and confirming a device, its token answers on loopback:

    curl -H "Authorization: Bearer <device-token>" http://127.0.0.1:4319/status

The agent binds `127.0.0.1` only. Exposure to a phone is decided outside
the agent (Tailscale Serve or an Access-gated tunnel); nothing in this
folder opens a port to a network.

## 6. Uninstall

    packaging/uninstall.sh

This disables the unit and removes the unit file, the binary, and
`~/.local/static`. Your
config and database in `~/.config/laplink` stay where they are. To remove
those too, run the same script with the flag:

    packaging/uninstall.sh --purge-data