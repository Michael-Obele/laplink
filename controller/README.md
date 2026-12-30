# Laplink controller

The phone/browser app for the Laplink agent. SvelteKit + Svelte 5 (runes only),
Tailwind CSS, Valibot at the wire boundaries, IndexedDB through svelte-idb.
It is a static SPA (`ssr = false`, adapter-static with an `index.html` fallback),
built to be served by the agent at `GET /`.

## Commands

```
bun install
bun run dev        # vite dev server (API base below)
bun run check      # svelte-check, must pass
bun test           # unit tests for pure logic (frames, sample cache, confirm)
bun run build      # static build into build/
bun run build:agent  # build + copy build/ into ../agent/static/
bun run preview    # serve build/ locally for a smoke check
```

## API base

In production the agent serves this app, so the base is same-origin. For dev or
testing against an agent on another origin, resolution order is:

1. `localStorage.laplink_base` (set in Settings, labelled local only)
2. `?base=` URL parameter (persisted to localStorage on first use)
3. Same-origin (`window.location.origin`)

## Android app (Capacitor)

The same `build/` output wraps into an Android app (Android only). The WebView
loads the bundled assets; there is no dev server URL in the config.

```
bun run build
bunx cap sync
cd android && ./gradlew assembleDebug   # APK at android/app/build/outputs/apk/debug/
```

In the wrapped app the agent base must be set in Pair or Settings (stored as
`laplink_base`). With nothing saved, the base falls back to the bundled app
origin, which cannot reach the agent. Because mixed content is off
(`allowMixedContent: false` in `capacitor.config.ts`), the saved base must be
HTTPS, for example the Tailscale Serve address. The phone card then reads the
real phone battery and model through the Device plugin, and a laptop battery
at 20% or below while discharging raises a local notification when permission
is granted. Opening the Android project in an IDE needs Android Studio Otter
2025.2.1 or newer; the Gradle command above does not.

## Surfaces

Dashboard (battery first, live charts, offline snapshot from the 300-sample
IndexedDB cache), Pair, Terminal (no password field anywhere), Files
(OPFS-staged 4 MiB chunked uploads, preview refusals for SVG/HTML, trash/restore),
Power (dialogs name the exact argv; reboot/shutdown need the typed word confirm),
Speed test, Devices, Settings (read-only agent data plus local-only fields).

Root ids are not published by the agent over HTTP, so the Files surface reads
them from the local Settings fields (read ids and write ids, stored in
localStorage as `laplink_roots`). The agent config is never changed from here.

## Served by the agent

`bun run build:agent` copies `build/` into `../agent/static/`, and the
agent serves the shell plus the `/_app/immutable/...` assets, manifest
and service worker from there at `GET /` (covered by the agent
static-serving tests). Same-origin API calls then need no base URL.
Use `bun run preview` only for app-only development without the agent.