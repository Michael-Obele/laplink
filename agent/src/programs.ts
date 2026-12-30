import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

// Resolve a command by name without invoking a shell.
export function resolveProgram(name: string): string | null {
  if (name.includes("/")) return existsSync(name) ? name : null;
  for (const dir of (process.env.PATH ?? "/usr/bin:/bin").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* try next */ }
  }
  return null;
}

export interface ShellInfo { shell: string; home: string }

export interface ShellLookupOptions {
  env?: Record<string, string | undefined>;
  passwdPath?: string;
}

// $SHELL wins when set. The passwd record supplies a shell only when it is empty.
export function resolveLoginShell(options: ShellLookupOptions = {}): ShellInfo {
  const env = options.env ?? process.env;
  const fromEnv = env.SHELL;
  let shell: string | null = fromEnv && fromEnv.length > 0 ? fromEnv : null;
  let home = env.HOME ?? "/";
  try {
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    const user = env.USER ?? env.LOGNAME ?? "";
    for (const line of readFileSync(options.passwdPath ?? "/etc/passwd", "utf8").split("\n")) {
      const fields = line.split(":");
      if (fields.length < 7) continue;
      const byUid = uid !== undefined && fields[2] === String(uid);
      const byName = user.length > 0 && fields[0] === user;
      if (!byUid && !byName) continue;
      if (!shell && fields[6]) shell = fields[6];
      if (fields[5]) home = fields[5];
      break;
    }
  } catch { /* keep the env values */ }
  if (!shell) shell = "/bin/bash";
  if (!existsSync(shell)) shell = resolveProgram("bash") ?? "/bin/sh";
  return { shell, home };
}
