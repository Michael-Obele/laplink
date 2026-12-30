# Laplink platform support

## Claimed support: Linux

Linux is the only verified target. The metric readers read Linux kernel
files (`/proc`, `/sys`) and the service hosting is a systemd user unit.
The agent test suite and a compiled-binary smoke run on Linux back this
claim. No macOS or Windows machine has produced fixture evidence, so no
support is claimed there.

## macOS and Windows: code-derived expectations, not support

The readers are written against Linux paths. On a system where those
paths are absent, each field comes back null with a named reason (or an
empty list) instead of an invented number. The table below is derived
from the reader code, not from runs on those systems.

| Sample group | Linux source | macOS / Windows (unverified) |
| --- | --- | --- |
| Battery (percent, state, plugged, estimates, health, cycles) | `/sys/class/power_supply/BAT*/...` | All null, reason `no_battery` |
| CPU percent and per-core | `/proc/stat` deltas | Null, reason `cpu_stat_unreadable` (after the shared first-tick `warming_up`) |
| Load | `/proc/loadavg` | Null, reason `loadavg_unreadable` |
| Memory and swap | `/proc/meminfo` | Null, reason `meminfo_unreadable` |
| Uptime | `/proc/uptime` | Null, reason `uptime_unreadable` |
| Disk space per mount | `statfs` on `/` | `statfs` is not tied to `/proc` or `/sys`, so values may appear; unvalidated, treat as unclaimed |
| Disk IO rates | `/proc/diskstats` | Empty list |
| Network rates and totals | `/proc/net/dev` | Empty list |
| Default route and gateway latency | `/proc/net/route`, then a `ping` probe | Route null; gateway null, reason `no_default_route` |
| Processes (top CPU/memory) | `/proc/[0-9]*/stat` | Empty lists (reason `warming_up` on the first scan only) |
| Temperatures | `/sys/class/thermal/thermal_zone*/...` | Empty list, reason `no_thermal_zones` |

Related Linux-only pieces, for the same reason:

- Terminal: the login shell is resolved from `$SHELL` or `/etc/passwd`
  and spawned as `[shell, "-l"]` in a pseudo-terminal. Unvalidated
  elsewhere.
- Power actions use `systemctl` / `loginctl` argv arrays. The lock
  action returns `power_lock_unavailable` when neither program exists.
- The sleep inhibitor spawns `systemd-inhibit`; where that spawn fails
  the agent reports the inhibitor inactive with reason
  `inhibitor_spawn_failed`.
- Service hosting in this folder is a systemd user unit (Linux). No
  launchd unit or Windows scheduled task exists yet.

## What would change this

A fixture row per system from a real machine: battery within 1 percent
of the system reading, and every other field either a validated value
or the null-plus-reason the code derives above. Until then the honest
support statement is Linux-only.