import { resolveProgram } from "./programs.ts";

export type PowerAction = "sleep" | "lock" | "reboot" | "shutdown";
export const POWER_ACTIONS: PowerAction[] = ["sleep", "lock", "reboot", "shutdown"];

const ARGV: Record<Exclude<PowerAction, "lock">, string[]> = {
  sleep: ["systemctl", "suspend"],
  reboot: ["systemctl", "reboot"],
  shutdown: ["systemctl", "poweroff"],
};

export interface PowerCommand { command: string[]; unavailable?: string }

export function resolvePowerCommand(action: PowerAction, lockSession?: boolean): PowerCommand {
  if (action !== "lock") return { command: [...ARGV[action]] };
  const hasSession = lockSession ?? !!(process.env.XDG_SESSION_ID || process.env.XDG_RUNTIME_DIR);
  if (hasSession && resolveProgram("loginctl")) return { command: ["loginctl", "lock-session"] };
  if (resolveProgram("xdg-screensaver")) return { command: ["xdg-screensaver", "lock"] };
  return { command: [], unavailable: "power_lock_unavailable" };
}

export function needsConfirm(action: PowerAction): boolean {
  return action === "reboot" || action === "shutdown";
}
