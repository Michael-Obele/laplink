// Explicit Task 3 allowlist. Task 4 extends this to the full architecture table.
// Static shell/assets are served from agent/static under GET / (see src/index.ts serveStatic);
// they are not separate API endpoints, so they have no rows here.
export const TASK3_ROUTES = [
  "GET /",
  "GET /status",
  "WS /ws/metrics",
  "GET /files",
  "GET /files/stat",
  "GET /files/download",
  "GET /files/thumbnail",
  "GET /files/preview",
  "POST /files/uploads",
  "PUT /files/uploads/:id/chunks/:index",
  "GET /files/uploads/:id",
  "POST /files/uploads/:id/complete",
  "POST /files/mkdir",
  "POST /files/rename",
  "POST /files/trash",
  "POST /files/restore",
  "POST /devices/pair/start",
  "POST /devices/pair/submit",
  "GET /devices/pair/:session",
  "GET /devices",
  "POST /devices/:id/rotate",
  "POST /devices/:id/revoke",
  "GET /audit/export",
] as const;

export const TASK4_ROUTES = [
  "WS /ws/terminal",
  "POST /power/sleep",
  "POST /power/lock",
  "POST /power/reboot",
  "POST /power/shutdown",
  "POST /speedtest",
  "GET /speedtest",
] as const;

export const ARCHITECTURE_ROUTES = [...TASK3_ROUTES, ...TASK4_ROUTES] as const;
