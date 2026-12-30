# Laplink acceptance evidence (Task 9, M9 no-human-safe parts)

Scope: the scripted local equivalent of the M9 phone journey. A human
phone journey (pairing on mobile data, lid-close, real speedtest, sudo
typing, APK install on a phone) was deliberately not run; those steps
stay parked verbatim at the end of this file. Everything claimed as
verified below ran on the Linux build laptop on 2026-12-12 with Bun
1.4.5, against the real agent booted from source on an ephemeral
loopback port (`bun scripts/journey.ts`, temp config/DB/roots under
the OS temp dir, server killed in `finally`, exit non-zero on any
FAIL).

## Ask table: every promise scored against evidence

Scores: **Verified locally** = a journey step proved it on this
machine. **Verified by suite** = the agent/controller test suites
prove it; the journey did not re-assert it field by field.
**Partial** = the local seam is proved, the human/device half is not.
**Parked** = only a human with the device can prove it.

| # | Promise (plan README / root README) | Evidence | Score |
| --- | --- | --- | --- |
| 1 | Laptop battery percent and state are the headline reading | Journey `status-battery`: `GET /status` 200 in 2ms, `battery.percent=97 state=charging` on this machine | Verified locally (this machine) |
| 2 | Full metric set: CPU total/per-core, load, memory/swap, disk space and IO rates, network rates per interface, uptime, top processes, temperatures, agent liveness; null plus named reason where a reading does not exist | `/status` carries the full sample; reader and sample-shape coverage is in the agent suite (see the dated Task 9 snapshot under Commands and counts). The journey asserted only battery and the sftp block field by field | Verified by suite |
| 3 | Metrics stream over WebSocket at 1 second samples; charts draw immediately from the retained ring | Journey `metrics-ws`: 6 samples collected over ~5s, seq 1..6, zero gaps, loopback | Partial: API stream shape verified locally for 5s; chart rendering, the 300s zero-loss gate and any phone path are parked |
| 4 | The agent serves the controller app at `GET /` | Journey `status-battery` also fetched `GET /`: 200 `text/html` app shell from a source run. Task 6b additionally live-smoked the real build from the agent origin | Verified locally (source run). The compiled-binary install defect from Task 9 was fixed in Task 9b; see Defect below |
| 5 | Pairing: start at the PC, code on the phone, confirm at the PC sets scopes (default read); a pending token unlocks nothing | Journey `pair`: real CLI `pair start`, API submit minted a pending token, pending `/status` 403 `device_pending`, CLI `devices confirm --read --write --control` granted exactly those scopes, confirmed `/status` 200 | Verified locally (scripted client, not a physical phone) |
| 6 | Browse, upload and download files inside allowlisted folders, with hash integrity | Journey `files-upload-download`: 1 MiB chunked upload + complete + download, SHA-256 match. List/stat/range/thumbnail/preview/mkdir/rename coverage is in the agent suite | Verified locally (1 MiB over loopback; the 500 MiB phone fixture is parked) |
| 7 | Trash and restore return the original bytes | Journey `files-trash-restore`: trash removed `journey.bin`, restore returned it byte-identical (SHA-256 match) | Verified locally |
| 8 | A real terminal on the laptop; sudo asks its password in that terminal; audit keeps metadata only, never typed content | Journey `terminal`: echo marker round-tripped through the PTY; audit export contained `terminal_open`/`terminal_close` rows and not the marker. Genuine password typing is a human step | Partial: PTY echo + content-free audit verified locally; the human sudo trial is parked |
| 9 | Power buttons (sleep, lock, reboot, shutdown) behind a confirm naming the exact argv; typed confirm word for reboot/shutdown; dry run by default | Journey `power-dry-run`: `POST /power/lock` returned argv `["loginctl","lock-session"]` with `spawned=false`, `power_enabled` false. Confirm-word refusals are covered by the agent suite | Verified locally (dry run only; no real power command was spawned) |
| 10 | A button runs the installed `speedtest` program; result stored and streamed | Journey `speedtest-fake`: with a fake program configured, `POST /speedtest` produced a `speedtest_result` event matching the fake output exactly (download 94.5, upload 41.2, ping 12.3) and `GET /speedtest` read it back | Partial: the spawn/parse/store/broadcast seam is verified with a fake program; a real speedtest run is parked |
| 11 | SFTP over the same folders from any SFTP client; key-only; a named drift state when roots change without syncing | Journey `sftp-drift`: after setup sync `agent.sftp.state=synced`; adding a root in config and restarting reported `agent.sftp.state=drifted`; CLI `sftp sync` returned it to `synced`. Generated-config shape (folders, read-only flags, password auth disabled) is covered by the agent suite | Partial: agent-side sync and drift verified locally; a live sidecar bind and transfer are parked |
| 12 | A doctor health command for the laptop CLI | Journey `doctor`: exit 0, PASS=5 WARN=2 FAIL=0 (the warnings were the port already in use by the running agent and Tailscale absent on this machine) | Verified locally |
| 13 | Rotate and revoke a device in one step, effective at once | Journey `rotate` then `revoke`: self-rotate minted a new token (old token 401, new token 200); after revoke the next `/status` was 401 `unauthenticated` | Verified locally |
| 14 | Phone card in the wrapped app: the phone's own battery and model; a low-battery local notification attempt | Task 7 built the Capacitor APK (assembleDebug successful) but it was never installed on a phone; no journey step can reach a physical device | Parked (on-device APK trials) |
| 15 | Inhibitor on: lid closed, screen off, stream continues. Inhibitor off: lid closed suspends, app shows the offline snapshot with its age. Nothing wakes a sleeping laptop over Wi-Fi | No lid was closed and no machine was suspended during Task 9; the offline-snapshot UI path is covered by controller unit tests only | Parked (lid-close trials, both branches) |
| 16 | $0 setup transport: Tailscale Personal by default; Cloudflare only with an already-owned domain | Cost figures are the plan's verified research facts (decisions D9/OQ3). No Tailscale account or install was attempted in Task 9 (Tailscale is absent on this machine) | Parked (human install/login); $0 hosting bill on the tailnet path |
| 17 | Linux is the verified target; macOS/Windows return null plus reason, no invented numbers | Agent suite and journey ran on Linux only. The per-field null expectations for other systems are derived from reader code in `packaging/SUPPORT.md`, from no run on those systems | Linux-only statement; macOS/Windows not claimed |

## Journey output (verbatim, second of two final runs)

Command: `bun scripts/journey.ts` from the repo root. Both final runs
passed 12/12 steps with exit 0; only the minted device id and the
charging battery percent can differ between runs.

```
PASS pair: CLI pair start + API submit minted pending token; CLI confirm granted read,write,control; pending /status 403 device_pending, confirmed /status 200 (device dev_779762961b4a7e961aef98a153caf6af)
PASS doctor: CLI doctor exit 0 (PASS=5 WARN=2 FAIL=0)
PASS status-battery: GET /status 200 in 2ms; battery.percent=97 state=charging; agent.sftp.state=synced; GET / 200 text/html app shell
PASS metrics-ws: collected 6 samples over ~5000ms, seq 1..6, zero gaps
PASS files-upload-download: 1MiB chunked upload (1 chunk) + complete + download; sha256 match 631b84027d6b9e52...
PASS files-trash-restore: trash removed journey.bin, restore returned it byte-identical (sha256 match)
PASS terminal: echo marker round-tripped in PTY; audit export has terminal_open/terminal_close and NOT the marker
PASS power-dry-run: POST /power/lock dry-run returned argv ["loginctl","lock-session"] spawned=false
PASS speedtest-fake: fake program event speedtest_result download=94.5 upload=41.2 ping=12.3 matches; GET /speedtest read-back matches
PASS sftp-drift: roots change + restart -> agent.sftp.state=drifted; CLI sftp sync -> synced
PASS rotate: self-rotate minted new token; old token 401, new token 200
PASS revoke: revoke ok; next /status with revoked token 401 (unauthenticated)
JOURNEY PASS: 0 failed step(s) in 6157ms
```

## Defect found by Task 9 (recorded, not fixed here)

**Compiled binary returns `503 shell_missing` at `GET /`.** Evidence
(2026-12-12): `bun build --compile agent/src/index.ts --outfile
/tmp/opencode/laplink-bin-smoke` produced a 109,320,368-byte binary
(same size as the Task 8 smoke); run with a temp config it answered
`GET /status` correctly (401 `unauthenticated` without a token) but
`GET /` returned 503. Cause, from the code: the agent resolves its
static directory relative to the server entry (`../static` beside
`agent/src/index.ts`, i.e. `agent/static` in a checkout), while
`packaging/install.sh` copies only the binary and the unit file, so a
service-installed binary has no `static/` folder beside it
(`~/.local/static` for the documented install destination). The 503
is a named, designed error, not a crash, and the journey (which boots
from source) does not hit it, so per the Task 9 constraints no agent
behaviour was changed. The fix belongs to a fix dispatch: copy the
controller build into the static folder the installed binary expects
(install.sh and/or the packaging docs), then re-smoke `GET /` from
the installed binary. At Task 9 the root README stated this gap where the
binary install is described. The source-run path (`bun
agent/src/index.ts` from a checkout) serves the app correctly, as
the journey's `status-battery` step proves.

**Resolved in Task 9b.** The defect above is fixed; the history
text is unchanged. `agent/src/index.ts` now resolves the static
folder in this order, first directory containing `index.html` wins:
an explicit `StartOptions.staticDir`, then `LAPLINK_STATIC_DIR`,
then `static/` beside the executable and beside its directory (for
the documented `~/.local/bin/laplink` install that second path is
`~/.local/static`), then the checkout `agent/static` layout. If
no candidate contains `index.html`, serving keeps the visible
`503 shell_missing` and `/status` still answers.
`packaging/install.sh` now also copies the controller build from
`agent/static` to `~/.local/static` (fresh copy; it aborts before
installing if `agent/static/index.html` is missing, telling the
user to run `bun run build:agent` in `controller/` first, and
verifies the copied `index.html`), and `packaging/uninstall.sh`
removes `~/.local/static` always. Neither script was executed for
Task 9b. Evidence (2026-12-12): the new compiled-binary test
(`agent/tests/compiled-binary.test.ts`) compiles
`agent/src/index.ts` with `bun build --compile` (109,320,368-byte
binary, same size as the Task 8 smoke), boots it with a fixture
`static/` beside the binary and gets `GET /` 200 plus a 200 asset,
then removes `static/`, reboots, and gets `GET /` 503
`shell_missing` while `/status` answers 401 `unauthenticated`.
Full verification: `bun test` in `agent/` 109 pass, 0 fail
(108 baseline plus the new test); `bun run check` in `agent/`
exit 0; `bun scripts/journey.ts` twice, 12/12 PASS, exit 0 both
times, no temp dirs left; `bash -n` clean on both packaging
scripts; no `sudo` string under `packaging/`.

## Unverified list (explicit)

Nothing below was run during Task 9; each item needs the human steps
after it, or a longer measurement than the local journey:

- [ ] 300 second local metrics stream with zero dropped sequences (journey ran 5 seconds).
- [ ] Agent CPU median over 5 minutes under 1 percent of one core (the M1 gate measurement).
- [ ] Lid-close, inhibitor on: stream continues with gap under 5 seconds.
- [ ] Lid-close, inhibitor off: offline snapshot with age appears, recovery on open.
- [ ] Phone pairing, dashboard streaming, terminal echo and file transfer on mobile data over the tailnet (direct vs relay path types unrecorded).
- [ ] Real speedtest program run from the app button (bandwidth numbers unrecorded).
- [ ] Human sudo trial in the phone terminal (`sudo true`, `sudo whoami`), password typed only at sudo's prompt.
- [ ] On-device APK trials: install, pair, stream, phone-card battery/model accuracy, low-battery notification per app state.
- [ ] Live SFTP sidecar: tailnet-only bind on port 2222, key login accepted, password login refused, 500 MiB fixture up and down with SHA-256 match and elapsed seconds per direction.
- [ ] 500 MiB fixture through the app chunked upload path on a phone (journey used 1 MiB on loopback).
- [ ] Systemd user service install/uninstall proof on a clean folder (Task 8 smoked the compiled binary directly; `packaging/install.sh` was not executed in Task 9, and see the Defect above for `GET /` from the installed binary).
- [ ] macOS and Windows reader fixtures (no support claimed there).
- [ ] Wake-from-sleep over Wi-Fi: excluded by design (D11), nothing to verify.

## Parked human checklist (exact steps)

Copy of the human-only steps from the milestone plan, kept verbatim in
intent and command. Check each box only when the named human did it.

### Transport, phone pairing and the mobile-data journey

- [ ] Human: install Tailscale on the laptop and the phone and log both into the same tailnet. Tailscale is absent on the build laptop today (`tailscale_absent` in doctor output).
- [ ] Human: on the laptop run `tailscale serve --bg --https=8443 http://127.0.0.1:4319` to serve Laplink privately while the unrelated public Funnel keeps port 443. Port 443 is available only if that Funnel is turned off first, in which case run `tailscale serve --bg --https=443 http://127.0.0.1:4319` instead (Branch A). Read the MagicDNS name from `tailscale status --json`; no hostname is invented by the agent.
- [ ] Human: with the phone on mobile data (Wi-Fi off), pair a fresh device in the app using the code from `bun agent/src/cli.ts admin pair start --config ~/.config/laplink/config.json`, then confirm it on the laptop with `bun agent/src/cli.ts admin devices confirm <id> --read --write --control --config ~/.config/laplink/config.json`.
- [ ] Human: watch the dashboard stream on mobile data; record path type (direct or relay), and compare the battery card with `cat /sys/class/power_supply/BAT0/capacity` on the laptop.
- [ ] Human: in the app, browse a root and upload then download a file; record sizes, elapsed seconds and SHA-256 match per direction.
- [ ] Human: tap the lock power button in the app, confirm the dialog names the exact argv, and unlock at the laptop. (Real spawn; the journey only proved the dry-run argv.)
- [ ] Human: revoke the test device (`bun agent/src/cli.ts admin devices revoke <id> --config ...` or in the app) and confirm the phone loses access on the next request.

### Android APK on the household phone

- [ ] Human: confirm the phone model and OS (Android only; no iOS build exists).
- [ ] Human: in `controller/`, run `bun run build`, then `bunx cap sync`, then `cd android && ./gradlew assembleDebug` (Android Studio Otter 2025.2.1 or newer is required to open the project in an IDE; the Gradle command does not need the IDE).
- [ ] Human: install `android/app/build/outputs/apk/debug/app-debug.apk` on the phone (personal signing, no store account), set the agent base to the HTTPS Tailscale Serve address in Pair or Settings, pair, and stream over mobile data.
- [ ] Human: compare the phone card battery percent with the phone's own settings display (must be equal) and check the model string.
- [ ] Human: run the low-battery notification trial (laptop battery crossing 20 percent while discharging) once per app state: foreground, backgrounded under 5 minutes, swiped away. Record fired yes/no per state; a no is the known limit, not a retry loop.

### SFTP sidecar live proof

- [ ] Human: approve the sidecar install and any download it needs; announce the download size first if it is over 300 MB. Install SFTPGo (the OQ2 default), or decide to trial the system OpenSSH internal-sftp branch instead. Neither binary is bundled in this repo.
- [ ] Human: run `bun agent/src/cli.ts admin sftp sync --config ~/.config/laplink/config.json`; confirm the generated folders equal the root ids including the read-only flag, password auth is disabled and the web admin UI is disabled.
- [ ] Human: run `bun agent/src/cli.ts admin sftp key show --config ~/.config/laplink/config.json` on the laptop and transfer the private key to the phone SFTP client yourself. Never paste it into chat or the app.
- [ ] Human: start the chosen sidecar bound to the laptop tailnet address on port 2222 only; verify with `ss -tlnp` that the only bind is that tailnet address and port.
- [ ] Human: from a tailnet phone client, connect with the key, list the roots, and confirm password login is refused.
- [ ] Human: transfer a 500 MiB fixture up and down over mobile data on the tailnet; run `sha256sum` on both ends and record elapsed seconds, SHA-256 match per direction and the path type, inside the S1 timebox.
- [ ] Human: change a root in the Laplink config without syncing; confirm settings report the drift state, then run `sftp sync` and confirm it clears. (The agent-side half of this row is journey-verified; the live sidecar serving the old mapping until sync is the human half.)

### Human sudo trial

- [ ] Human: open a terminal from the phone on the home network (or tailnet), run `sudo true` with the correct password, then `sudo true` with a wrong password, then `sudo whoami`. Type the password only into the terminal at sudo's own prompt; no script, log or chat message ever carries it.
- [ ] Human: confirm `whoami` printed `root`, and confirm echo was off during password entry on screen.
- [ ] Human: export the audit log from the laptop (`GET /audit/export` with a device token, e.g. `curl -H "Authorization: Bearer <token>" http://127.0.0.1:4319/audit/export`) and grep it for the password and for typed command content; both must return zero content rows. The journey equivalent (marker absent, metadata present) already passes locally.

### Real speedtest

- [ ] Human: with the real `speedtest` program installed on the laptop, tap the app's speed test button and record the result row; compare with `speedtest` run manually in a laptop terminal at the same time. With `speedtest_program` blanked in a test config, confirm the unavailable state shows instead.

### Lid-close and sleep trials

- [ ] Human: approve putting the laptop to sleep during the trial and wake it afterwards.
- [ ] Human, branch (a): set `inhibit_sleep` true, restart the agent, close the lid, and confirm from the phone that the stream continues (gap under 5 seconds across the close); open the lid and confirm the screen-off session kept running.
- [ ] Human, branch (b): set `inhibit_sleep` false, restart the agent, close the lid, and confirm the app shows offline with the snapshot age within one tick plus reconnect delay; open the lid and confirm recovery.

### Gate measurements and service proof

- [ ] Human/agent with the human present: run a 300 second local `/ws/metrics` stream and record dropped sequences (gate: zero); measure agent CPU median over 5 minutes (gate: under 1 percent of one core) and sample payload size (gate: under the 8 KiB fixture ceiling).
- [ ] Human: run or approve every sudo step for service registration. (The shipped `packaging/install.sh` needs no elevation: it installs a systemd user service as the logged-in user and aborts when no user session exists.)
- [ ] Human: after `packaging/install.sh`, confirm `systemctl --user status laplink.service` is active and `curl -H "Authorization: Bearer <token>" http://127.0.0.1:4319/status` answers on loopback; also confirm `GET /` serves the app from the installed binary.
- [ ] Human: run `packaging/uninstall.sh` on a test folder and confirm nothing listens on 4319 or 2222 afterwards (`ss -tlnp`); config and database removal is the explicit `--purge-data` choice.
- [ ] Human: for any future macOS/Windows support claim, produce one fixture row per system from a real machine (battery within 1 percent of the system reading; every other field a validated value or the null-plus-reason in `packaging/SUPPORT.md`). Until then the support statement stays Linux-only.

## Snapshot: commands and counts (Task 9 verification, taken 2026-12-12)

Snapshot of the 2026-12-12 build. Test, expect and byte counts below are historical measurements from that date, not current claims; rerun the commands to check the present tree.

| Command | Result |
| --- | --- |
| `bun scripts/journey.ts` (repo root) | PASS 12/12 steps, exit 0, twice in a row on the final script (idempotent temp dirs, server killed in `finally`; `JOURNEY PASS: 0 failed step(s) in 6157ms` on the quoted run) |
| `bun test` in `agent/` | 113 pass, 0 fail, 1106 expect() calls (updated after Task 9b + final audit fix; was 108 at first journey) |
| `bun test` in `controller/` | 38 pass, 0 fail, 114 expect() calls |
| `bun scripts/licences.ts` (repo root) | Output pasted into LICENCES.md; table bytes diff-verified against a fresh script run |
| `bun build --compile agent/src/index.ts --outfile /tmp/opencode/laplink-bin-smoke` | Built 109,320,368 bytes; temp-config smoke answered `/status` 401 unauthenticated and `GET /` 503 `shell_missing` (Defect above). Smoke binary removed after the check; nothing was installed |
| `bun scripts/planctl.ts check` (AI-Plans root, read-only) | Exit 0: 65 plans, 0 errors, no Laplink findings (53 warnings belong to other plans) |

## Snapshot: whole-product and real device verification (taken 2026-12-30)

Snapshot of the 2026-12-30 build. Test, expect and byte counts below are historical measurements from that date, not current claims; rerun the commands to check the present tree.

| Command / check | Result |
| --- | --- |
| `bun test` in `agent/` | 122 pass, 0 fail, 1165 expect() calls (added revoke authorization, CLI QR, Capacitor HTTPS CORS) |
| `bun test` in `controller/` | 38 pass, 0 fail, 114 expect() calls; `svelte-check` 0 errors, 0 warnings |
| `bun test` in `desktop/` | 6 pass, 0 fail, 25 expect() calls; `bun run lint` 0 errors; `svelte-check` 0 errors; `cargo check` clean |
| `bun scripts/journey.ts` | PASS 12/12 steps, 0 failed |
| `bun build --compile agent/src/index.ts --outfile packaging/dist/laplink` | 161,258,000 bytes |
| `packaging/install.sh packaging/dist/laplink` | exit 0; systemd user service `GET /` 200 `text/html`, `GET /status` 401, `admin doctor` exit 0 |
| CORS preflight (`Origin: https://localhost`) | 204 with `Access-Control-Allow-Origin: https://localhost`; unknown origins get no allow header |
| Android device `redmi-note-10s` via `adb` MCP | Installed unsigned debug APK (5,170,001 bytes); confirmed outline vs filled bottom nav icons, Scan QR camera dialog with permission granted and unreadable-QR recovery, pairing flow (`idle → started → pending → enabled`), live laptop battery and telemetry, Files root listing and mkdir/rename, terminal `echo` round-trip, power dry-run argv, settings and SFTP host hint, overflow nav active fill; no app crashes in logcat. Test devices revoked and `adb reverse` removed |
| `tauri-dev` MCP on `com.laplink.desktop` | Connected on 9223 with plugin 0.13.3; drove pairing, streaming, files, power dry run, terminal echo, self-rotate persistence, self-revoke clearing pairing, WS reconnect backoff, Tailscale HTTPS base validation; 0 app console errors |
| Tailscale HTTPS normal path | `admin pair start` derives `app_url` only from a verified private Serve handler to `127.0.0.1:4319` (`.ts.net` host, port 1..65535, excluding Funnel hosts), otherwise omits `app_url` with a Serve hint; QR and `qr_payload` carry it. Phone accepts `https://*.ts.net` with optional port; desktop accepts ports `443` and `8443` to match its CSP and capability (loopback is local dev only). On this laptop port 443 keeps its unrelated public Funnel and Laplink is served privately on `https://node.tail7ca934.ts.net:8443` (`GET /` 200 `text/html`, `AllowFunnel` still only 443) |

Unverified on hardware: physical camera scan of a printed/laptop-display QR code (camera stream and `jsQR` decode were proved with a generated QR stream in browser and camera permission/path on the phone), APK pairing over the private Tailscale Serve URL `https://node.tail7ca934.ts.net:8443` on mobile data (phone disconnected at owner request), 500 MiB file transfer, 300 second stream, lid-close trials, human sudo, SFTP sidecar bind, and uninstall on a clean folder.