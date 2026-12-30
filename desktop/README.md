# Laplink Desktop

Linux desktop app for Laplink, built with Tauri v2, SvelteKit and shadcn-svelte. It talks to the local Laplink agent and exposes eight destinations in one window: dashboard with live metrics, devices, pair, files, power, speed test, terminal and settings.

The design contract and tokens live in `DESIGN.md` and `tokens.tokens.json`.

## Requirements

- Bun (installs frontend dependencies and runs the Vite dev server).
- Rust and Cargo, plus the Linux WebKitGTK and GTK development libraries required by Tauri v2 (`webkit2gtk-4.1`, `gtk+-3.0`, `libsoup-3.0`).
- A running Laplink agent on the laptop, published on your tailnet with Tailscale Serve. The normal base URL is the laptop's Tailscale HTTPS MagicDNS address (`https://<node>.<tailnet>.ts.net`), which works away from home on your tailnet; a private Serve URL may include an explicit port (the capability and CSP allow `:8443` in addition to default 443, so a public Funnel on 443 can serve another app). The default `http://127.0.0.1:4319` is local development only.

## Development

```sh
cd desktop
bun install
bunx @tauri-apps/cli dev
```

`bunx @tauri-apps/cli dev` runs `bun run dev` (Vite on `http://127.0.0.1:5174`) and opens the Tauri window against that URL. To run only the web frontend in a browser:

```sh
cd desktop
bun run dev
```

The desktop talks to the agent through the scoped `tauri-plugin-http` capability, so cross-origin requests from the Vite origin work inside the webview. The `http:default` capability allows `https://*.ts.net` and `https://*.ts.net:8443` for Tailscale HTTPS MagicDNS (the normal path, including multi-label names like `<node>.<tailnet>.ts.net`) plus `http://127.0.0.1:*` and `http://localhost:*` for local development. URL patterns and CSP source expressions with no port match only the scheme's default port, so `:8443` is listed explicitly. The `connect-src` CSP mirrors those origins with `https://*.ts.net wss://*.ts.net https://*.ts.net:8443 wss://*.ts.net:8443` and loopback http/ws; arbitrary public hosts are refused. Settings and Pair accept only default port 443 or private Serve port 8443 on the HTTPS MagicDNS base, matching the capability and CSP; the qr_payload `app_url` fills the Tailscale HTTPS base automatically.

In debug builds the app registers `tauri-plugin-mcp-bridge` (with `withGlobalTauri: true` and `mcp-bridge:default`), which listens on port 9223 for the `tauri-dev` MCP driver. Release builds do not include the bridge.

## Build and checks

```sh
cd desktop
bun run check
bun test
bun run lint
bun run build
cargo check --manifest-path src-tauri/Cargo.toml
bunx @tauri-apps/cli build
```

`bun run lint` runs ESLint with `@shadcn/lint` rules (`no-arbitrary-values`, `no-raw-colors`, `no-unknown-classes`). `bun run build` produces the static SPA in `build/` using `@sveltejs/adapter-static` with `ssr = false` and an `index.html` fallback. `bunx @tauri-apps/cli build` bundles the Linux desktop binary.

## Local state

The app keeps its connection settings in the webview `localStorage`, not in the agent database:

- `laplink_base`: agent base URL, normally the Tailscale HTTPS MagicDNS URL (`https://<node>.<tailnet>.ts.net`, optionally with an explicit port such as `:8443`) from pairing; defaults to `http://127.0.0.1:4319` for local development.
- `laplink_token`: device bearer token from pairing or rotate.
- `laplink_device_id` and `laplink_scopes`: paired device id and granted scopes.
- `laplink_roots`: root ids defined in `~/.config/laplink/config.json` on the laptop, used by the Files destination. The agent enforces the real paths.

Change the base URL and token on the Settings destination, or enroll with the Pair destination using the `qr_payload` printed by `laplink admin pair start`.

## Driving with tauri-dev MCP

Start `bunx @tauri-apps/cli dev` in the background, then call the MCP tools in this order:

1. `driver_session` with `action: "start"` (default port 9223), then `action: "status"`.
2. `ipc_get_backend_state` and `manage_window` with `action: "list"`.
3. `webview_dom_snapshot` with `type: "accessibility"`, `webview_screenshot`, `webview_interact`, `webview_keyboard` and `read_logs` with `source: "console"`.
4. `driver_session` with `action: "stop"` and stop the dev process when finished.

The console log should show only MCP bridge initialization and Vite HMR messages. No CSP or IPC errors are expected.
