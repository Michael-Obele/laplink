---
title: "Laplink spike S4 — metric readers and fixture evidence"
status: draft
owner: "@Michael-Obele"
tags: [spike, metrics, laplink]
estimated_time: "recorded 2026-12-12"
prototype: false
---

# SPIKE-S4 — metric readers and fixture evidence

Readings below were taken on this build machine on 2026-12-12 during the Task 2 run. Values are copied from the commands shown; none are invented. Repeated reads differ because the machine kept running.

## Environment

| Item | Reading |
| --- | --- |
| Bun | 1.4.5 |
| Kernel sources | `/proc/stat`, `/proc/loadavg`, `/proc/meminfo`, `/proc/net/dev`, `/proc/net/route`, `/proc/diskstats`, `/proc/uptime`, `/sys/class/thermal` all readable |
| Tools present | `/usr/bin/upower`, `/usr/bin/ping`, `/usr/bin/speedtest`, `/usr/bin/systemd-inhibit` |
| Gateway from `ip route show default` | `default via 192.168.0.1 dev wlp0s20f3 proto dhcp src 192.168.0.125 metric 600` |

## Battery BAT0 (real sysfs and upower)

Command: `for f in /sys/class/power_supply/BAT*/capacity /sys/class/power_supply/BAT*/status /sys/class/power_supply/BAT*/power_now /sys/class/power_supply/BAT*/energy_now /sys/class/power_supply/BAT*/health /sys/class/power_supply/BAT0/cycle_count; do cat "$f"; done`, plus `upower -e` and `upower -i /org/freedesktop/UPower/devices/battery_BAT0`.

| Source file | Real reading at first read | Agent behaviour |
| --- | --- | --- |
| `BAT0/capacity` | `57` | `percent: 57`; live `/status` later read `55` |
| `BAT0/status` | `Discharging` | `state: "discharging"`, `plugged: false` |
| `BAT0/cycle_count` | `0` | `cycles: 0` |
| `BAT0/power_now` | file absent | estimate null, reason `estimate_unavailable` |
| `BAT0/energy_now` | file absent | estimate null, reason `estimate_unavailable` |
| `BAT0/health` | file absent | `health_percent: null`, reason `health_unreadable` |

`upower -e` listed: `/org/freedesktop/UPower/devices/battery_BAT0`, `line_power_AC`, `line_power_ucsi_source_psy_USBC000o001`, `line_power_ucsi_source_psy_USBC000o002`, `DisplayDevice`.

`upower -i .../battery_BAT0` fields observed: `percentage: 57%`, `capacity: 93.3463%`, `energy: 32.8928 Wh`, `energy-full: 58.216 Wh`, `energy-full-design: 62.3656 Wh`, `energy-rate: 12.54 W`, `voltage: 14.747 V`, `time to empty: 2.6 hours`, `charge-cycles: N/A`, `state: discharging`. The Task 2 reader does not spawn upower (not required by the brief); upower is recorded here because the spike design calls for its shape.

## Load, memory and uptime (real reads)

| Source | Raw line at first read | Live `/status` later |
| --- | --- | --- |
| `/proc/loadavg` | `1.34 1.19 1.10 2/4003 3470608` | one `0.69`, five `1.01`, fifteen `1.06`, running `3`, total `3735` |
| `/proc/meminfo` | `MemTotal: 32234284 kB`, `MemAvailable: 16676864 kB` | `total_bytes 33007906816`, `available_bytes 18035240960`, `used_percent 45.4`, `swap_total_bytes 51539603456`, `swap_free_bytes 37157859328` |
| `/proc/uptime` | `1061481.99 3687137.85` | `uptime_seconds 1061830.55` |

The totals changed between the two reads; both are real readings, not a discrepancy in the reader.

## One live `/status` capture (summarised)

Command: spawn `bun src/index.ts` on an ephemeral loopback port via argv array, wait for `/status`, wait 1.4 s for a second tick, fetch `/status`, print a summary, kill the child. No server was left running.

| Field | Real captured value |
| --- | --- |
| `v`, `seq`, `boot` | `1`, `2`, `edc0f6da-6c61-4b69-b7ba-f4b04094a530` |
| CPU present? | Yes. `cpu.percent 5.3`, `cpu.reasons {}`, 8 per-core entries |
| Network interfaces | `lo`, `enp0s31f6`, `wlp0s20f3`, `docker0`, `br-fe5e961c2ed3` |
| `default_route` | `wlp0s20f3` |
| `gateway_ms` / reason | `1.93` / `null` |
| Thermal zones | 7 zones: `TCPU 48.1`, `INT3400 Thermal 20`, `iwlwifi_1 48`, `TSKN 43.1`, `TMEM 40.1`, `x86_pkg_temp 51`, `NGFF 44.1` |
| Disks | One mount `/`: `total_bytes 502395633664`, `free_bytes 92952535092`, `used_percent 81.5` |
| Disk IO | 2 whole-disk entries |
| Processes | First scan: `top_cpu` entries present with `percent: null` (warming_up on scan one) |
| `agent` | `version "0.1.0"`, `uptime_seconds 1.047`, `inhibitor {enabled:false, active:false, reason:"disabled_by_config"}` |
| Serialized size | 2834 bytes, under the 8 KiB sample budget |

## Fixture versus expectations

| Fixture written by the tests | Expected parse | Test |
| --- | --- | --- |
| `BAT0` with capacity `57`, status `Discharging`, `power_now 12540000`, `energy_now 32892800`, `energy_full 58216000`, `cycle_count 0` | percent `57`, state discharging, plugged false, seconds_to_empty `(32892800/12540000*3600)` rounded to 1 decimal, health reason set | readers.test.ts battery fixture |
| Empty power_supply dir | percent null, `reasons.no_battery = "no_battery"` | readers.test.ts no-battery |
| Two `/proc/stat` snapshots (totals 1000/2000, busy 140/280; core 100/200, busy 14/28) | total 14%, per-core 14%, user 11%, system 3% | readers.test.ts CPU delta |
| Two `/proc/net/dev` snapshots (rx 1000 to 3000, tx 500 to 1500 over 2 s) | down 1000 B/s, up 500 B/s, totals cumulative | readers.test.ts network rate |
| Route line `wlp0s20f3 00000000 0100A8C0 0003` | iface `wlp0s20f3`, gateway `192.168.0.1` | readers.test.ts default route |
| `diskstats` with `nvme0n1`, `nvme0n1p1`, `loop0` | only `nvme0n1`; 100 sectors in 2 s gives 25600 B/s | readers.test.ts disk IO |
| Thermal zones `40500/TCPU`, `20000/TMEM` | `40.5 C`, `20 C`; no zones gives reason `no_thermal_zones` | readers.test.ts temperatures |
| Missing loadavg, meminfo, uptime files | null fields plus named reasons; `readUptime` null | readers.test.ts unreadable sources |

## OQ4 gateway probe

Manual baseline: `ping -c 1 -W 1 192.168.0.1` printed `rtt min/avg/max/mdev = 1.479/1.479/1.479/0.000 ms`. The live agent reported `gateway_ms 1.93` from the same gateway. The parser accepts both a `time=... ms` line and the `rtt .../avg/...` summary line.

The five-minute two-probe comparison required by milestone M0 was not run in this task; only the real ping readings above exist. OQ4 therefore keeps its stated default, Branch A (system ping by argv), with partial evidence and is not marked fully settled here.

## Not measured in this task

- The 60 s independent CPU sampler delta and `ss` network-total comparison from the M0 gate were not run.
- The 300 s zero-loss WebSocket run, five-minute agent CPU median and lid-close inhibitor proof belong to the M1 gate, not this implementation task.
- Health percent and time estimates are null on this machine because the sysfs files are absent; upower has the values but is not a Task 2 reader.