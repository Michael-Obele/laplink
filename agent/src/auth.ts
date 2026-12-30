import { AgentStore, parseScopes, type DeviceRow } from "./store.ts";

export interface AuthorizeResult {
  ok: boolean;
  reason?: string;
  status?: number;
  message?: string;
  device?: DeviceRow;
}

const RESPONSES: Record<string, { status: number; message: string }> = {
  unauthenticated: { status: 401, message: "Token missing, unknown, rotated away, or revoked." },
  device_pending: { status: 403, message: "Device is pending PC terminal confirm." },
  insufficient_scope: { status: 403, message: "Token lacks the required scope." },
};

function refusal(code: keyof typeof RESPONSES, override?: string): AuthorizeResult {
  return { ok: false, reason: code, status: RESPONSES[code].status, message: override ?? RESPONSES[code].message };
}

// Protocol scope table: write includes read, control includes write and read.
function hasScope(granted: string[], required: string): boolean {
  if (required === "read") return granted.some((s) => s === "read" || s === "write" || s === "control");
  if (required === "write") return granted.some((s) => s === "write" || s === "control");
  return granted.includes(required);
}

// One place for token hash lookup, device state and required scope.
export function authorizeToken(store: AgentStore | null, token: string | null | undefined, requiredScope?: string): AuthorizeResult {
  if (!store || !token) return refusal("unauthenticated");
  const device = store.findDeviceByToken(token);
  if (!device) return refusal("unauthenticated");
  if (device.state === "pending") return refusal("device_pending");
  if (device.state !== "enabled") return refusal("unauthenticated");
  if (requiredScope && !hasScope(parseScopes(device.scopes), requiredScope)) {
    return refusal("insufficient_scope", `Token lacks the ${requiredScope} scope.`);
  }
  store.touchDevice(device.id);
  return { ok: true, device };
}
