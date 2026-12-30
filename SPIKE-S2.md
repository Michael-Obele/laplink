---
title: "Laplink spike S2 — SFTP sidecar local evidence"
status: draft
owner: "@Michael-Obele"
tags: [spike, sftp, laplink]
estimated_time: "recorded 2026-12-12"
prototype: false
---

# SPIKE-S2 — SFTP sidecar local evidence

This note is local evidence only. It does not claim a sidecar trial. Readings below were taken on the build machine on 2026-12-12 as user `node` with no sudo, no download, no install, no bind and no phone. Nothing in this note was inferred from a trial that did not run.

## Environment readings

| Item | Command | Result |
| --- | --- | --- |
| OpenSSH internal-sftp binary | `ls -l /usr/lib/openssh/sftp-server` | Present: `-rwxr-xr-x 1 root root 88344 Oct 8 18:19 /usr/lib/openssh/sftp-server` |
| Binary type | `file /usr/lib/openssh/sftp-server` | `ELF 64-bit LSB pie executable, x86-64`, dynamically linked, stripped |
| Harmless presence probe | `timeout 5 /usr/lib/openssh/sftp-server -? </dev/null` | Printed usage (`sftp-server [-ehR] [-d start_directory] ...` and `sftp-server -Q protocol_feature`), exit 1 as a usage probe. No server started, no socket bound. |
| OpenSSH version | `ssh -V` | `OpenSSH_9.6p1 Ubuntu-3ubuntu13.20, OpenSSL 3.0.13 30 Jan 2024` |
| Package version | `dpkg-query -W ... openssh-sftp-server openssh-client` | `openssh-sftp-server 1:9.6p1-3ubuntu13.20`, `openssh-client 1:9.6p1-3ubuntu13.20` |
| SFTPGo | `command -v sftpgo`; also checked `/usr/bin/sftpgo`, `/usr/local/bin/sftpgo`, `/opt/sftpgo/sftpgo` | Absent from PATH and from those locations |
| Tailscale | `command -v tailscale` | Absent from PATH |
| ssh-keygen | `command -v ssh-keygen` | `/usr/bin/ssh-keygen` (used by the Task 5 CLI via argv spawn) |
| Bind-check tool | `command -v ss` | `/usr/bin/ss` (for the human bind check later) |

## Trials NOT run

None of the six OQ2 trial rows were run for either candidate: virtual-folder or chroot mapping of two root ids with one read-only; key-only auth with password refused; unprivileged run; tailnet bind on port 2222; 500 MiB transfer both directions with SHA-256 match. No sidecar binary was installed or started, no config was applied to a live sidecar, no port was bound, and no key was transferred to a phone. The agent-side seams built in Task 5 (generated config shape, drift state, key generation and rotation, null host hint when Tailscale is absent) are tested locally in `agent/tests/task5.test.ts`; they are not sidecar trials and do not substitute for these rows.

## OQ2 pick recorded

Default SFTPGo stands (OQ2 default). The OpenSSH branch is untested without sudo/tailnet. This is the plan's stated default, not a spike result. The Task 5 generated sidecar config is sidecar-agnostic in shape and records `sidecar` as a config string (`sftpgo` default, `openssh` alternative recorded but not exercised).

## Human steps that close S2

- [ ] Approve the sidecar install. Install SFTPGo (announce the download size before any download over 300 MB), or decide to trial the OpenSSH internal-sftp branch instead. Neither choice was made by the agent.
- [ ] Install and log in to Tailscale on the laptop and the phone; read the MagicDNS name from `tailscale status --json` (`Self.DNSName`). No hostname is invented by the agent.
- [ ] Start the chosen sidecar bound to the laptop tailnet address on port 2222 only, then verify with `ss -tlnp` that the bind is tailnet-address:2222 and nothing else.
- [ ] Run `laplink admin sftp key show` on the laptop and transfer the private key to the phone SFTP client yourself. Never paste it into chat or the app.
- [ ] Run `laplink admin sftp sync`; confirm the generated folders equal the root ids including the read-only flag, password auth is disabled and the web admin UI is disabled.
- [ ] From a tailnet phone client, connect with the key and list the roots; confirm password login is refused.
- [ ] Change a root in the Laplink config without syncing; confirm the settings data reports drift, then run sync and confirm it clears.
- [ ] Transfer a 500 MiB fixture up and down over mobile data on the tailnet; record elapsed seconds, SHA-256 match per direction and the path type, inside the S1 timebox.
- [ ] If both candidates pass all six rows, count generated-config lines for the root mapping and record the smaller pick. If neither passes, stop and revisit D8 before M4.

No step above was performed by the agent. M4 stays parked at the gate until these rows exist.